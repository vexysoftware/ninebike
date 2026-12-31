// Tudo que veio do Olist: saldo igual ao de lá, registros para consulta e venda da Karen lançada no Olist.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser, token: string, previousOwner: string | null;
const n = () => String(Math.floor(1e9 + Math.random() * 8e9));
const e164 = (mobile: string) => `+55${mobile.replace(/\D/g, '')}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  [{ previousOwner }] = await admin`select default_lead_owner_id as "previousOwner" from crm.settings`;
  await admin`update crm.settings set default_lead_owner_id = ${seller.id}`;
  token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen', scopes: ['leads.write', 'catalog.read'] } })).body.data.token;
});
afterAll(() => admin`update crm.settings set default_lead_owner_id = ${previousOwner}`);

const contact = async (mobile = randomMobile()) =>
  (await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Cliente Olist', mobile_phone: mobile } })).body.data.id as string;
const fromOlist = async (name: string, on_hand: number) => {
  const [p] = await admin`insert into inventory.products (name, sku, tracking, active, inventory_opening_state, sale_price_cents)
    values (${name}, ${'OLIST-' + n()}, 'QUANTITY', true, 'CONFIRMED', 1000) returning id`;
  await admin`insert into inventory.quantity_balances (product_id, on_hand, allow_negative) values (${p.id}, ${on_hand}, true)`;
  return p.id as string;
};
const sell = async (product_id: string, quantity: number, contact_id?: string) => call('POST', '/api/v1/quick-sales', { user: seller, body: {
  contact_id: contact_id ?? await contact(), items: [{ product_id, quantity }], payments: [{ method: 'PIX', amount_cents: String(quantity * 1000) }] } });
const product = async (id: string) => (await call('GET', `/api/v1/catalog/products/${id}`, { user: owner })).body.data;

describe('estoque como no Olist', () => {
  it('mostra o saldo negativo e continua vendendo', async () => {
    const id = await fromOlist(`Câmara ${n()}`, -15);
    expect((await product(id)).counts).toMatchObject({ known: true, allow_negative: true, physical_on_hand: -15, available: -15 });
    expect((await sell(id, 2)).status).toBe(201);
    expect((await product(id)).counts).toMatchObject({ physical_on_hand: -15, committed: 2, available: -17 });
  });

  it('entrada soma ao saldo negativo; recontagem o corrige', async () => {
    const id = await fromOlist(`Pneu ${n()}`, -4);
    let p = await product(id);
    expect((await call('POST', '/api/v1/inventory/receipts', { user: owner, body: { product_id: id, expected_inventory_version: p.inventory_version, quantity: 10, reason: 'Compra' } })).status).toBe(201);
    p = await product(id);
    expect(p.counts.available).toBe(6);
    expect((await call('POST', '/api/v1/inventory/recounts', { user: owner, body: { product_id: id, expected_inventory_version: p.inventory_version, counted_quantity: 8, reason: 'Inventário' } })).status).toBe(201);
    expect((await product(id)).counts.available).toBe(8);
  });

  it('produto cadastrado no Ninebike segue sem vender além do saldo', async () => {
    const id = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: `Selim ${n()}`, type: 'ACCESSORY', initial_quantity: 1, sale_price_cents: '1000' } })).body.data.id;
    expect((await sell(id, 2)).body.details.reason).toBe('insufficient_quantity');
    await expect(admin`update inventory.quantity_balances set on_hand = -1 where product_id = ${id}`).rejects.toThrow(/check/);
  });

  it('bicicleta por quantidade aparece como bike e saldo negativo não vira alerta de reposição', async () => {
    const tag = n(); const id = await fromOlist(`BICICLETA TESTE ${tag}`, -3);
    expect((await product(id)).is_bike).toBe(true);
    const list = (type: string) => call('GET', `/api/v1/catalog/products?q=${tag}&type=${type}`, { user: owner });
    expect((await list('BIKE')).body.data).toHaveLength(1);
    expect((await list('ACCESSORY')).body.data).toHaveLength(0);
    const low = (await call('GET', '/api/v1/dashboard', { user: owner })).body.data.low_stock as Array<{ id: string }>;
    expect(low.some((x) => x.id === id)).toBe(false);
  });
});

describe('catálogo da Karen', () => {
  it('saldo negativo vira estoque não confirmado; positivo segue disponível', async () => {
    const tag = n(); await fromOlist(`BICICLETA A ${tag}`, -5); await fromOlist(`BICICLETA B ${tag}`, 3);
    const r = await call('GET', `/agent/v1/products?q=${tag}&type=BIKE`, { token });
    expect(r.body.data.map((p: { type: string; stock: unknown }) => [p.type, p.stock])).toEqual([
      ['BIKE', { known: false, available: null, in_stock: null }], ['BIKE', { known: true, available: 3, in_stock: true }]]);
    const only = await call('GET', `/agent/v1/products?q=${tag}&only_available=true`, { token });
    expect(only.body.data).toHaveLength(1);
  });
});

describe('registros do Olist', () => {
  it('lista, soma, busca e pagina por área', async () => {
    const tag = `Cliente ${n()}`;
    for (let i = 0; i < 3; i++) await admin`insert into integrations.olist_records (kind, external_id, number, happened_on, party_name, status, amount_cents, source)
      values ('RECEIVABLE', ${n()}, ${String(i)}, ${i === 0 ? null : `2026-12-0${i}`}, ${tag}, 'Em aberto', 100, '{}')`;
    const get = (extra = '') => call('GET', `/api/v1/history-records?kind=RECEIVABLE&q=${encodeURIComponent(tag)}&limit=2${extra}`, { user: seller });
    const first = await get();
    expect(first.body).toMatchObject({ count: 3, total_cents: '300' });
    expect(first.body.data.map((r: { number: string }) => r.number)).toEqual(['2', '1']);
    const second = await get(`&cursor=${encodeURIComponent(first.body.page.next_cursor)}`);
    expect(second.body.data.map((r: { number: string }) => r.number)).toEqual(['0']);
    expect(second.body.page.next_cursor).toBeNull();
  });

  it('comissões só para o proprietário e área desconhecida é recusada', async () => {
    expect((await call('GET', '/api/v1/history-records?kind=COMMISSION', { user: owner })).status).toBe(200);
    expect((await call('GET', '/api/v1/history-records?kind=COMMISSION', { user: seller })).status).toBe(403);
    expect((await call('GET', '/api/v1/history-records?kind=OUTRA', { user: owner })).status).toBe(422);
  });
});

describe('venda da Karen lançada no Olist', () => {
  const report = async () => (await call('GET', '/api/v1/reports/whatsapp', { user: owner })).body.data.orders as Array<{ origin: string; number: string; contact_id: string; total_cents: string }>;
  const olistOrder = async (external_contact_id: string, status = 'Em aberto') => {
    const number = n();
    await admin`insert into integrations.olist_order_history (external_id, order_number, ordered_on, status, external_contact_id, customer_name, total_cents, items, source)
      values (${n()}, ${number}, ${today()}, ${status}, ${external_contact_id}, 'Cliente Olist', 200000, '[]', '[]')`;
    return number;
  };
  const talked = (mobile: string) => call('POST', '/agent/v1/lead-signals', { token, body: { event_id: crypto.randomUUID(), mobile_phone: mobile,
    kind: 'VISIT_INTENT', occurred_at: new Date(Date.now() - 5000).toISOString(), note: 'Vai à loja comprar.' } });
  const linked = async (mobile: string) => {
    const id = await contact(mobile); const external = n();
    await admin`insert into integrations.olist_contact_import (external_id, contact_id, source) values (${external}, ${id}, '{}')`;
    return { id, external };
  };

  it('conta quando o celular do cliente é o da conversa, uma vez só', async () => {
    const mobile = randomMobile(); const c = await linked(mobile);
    expect((await talked(mobile)).status).toBe(201);
    await olistOrder(c.external, 'Cancelado');
    const number = await olistOrder(c.external);
    expect((await report()).filter((o) => o.contact_id === c.id)).toMatchObject([{ origin: 'OLIST', number: `Pedido ${number}`, total_cents: '200000' }]);
  });

  const invoice = (mobile: string, status = 'Pendente', day = today()) => { const id = n();
    return admin`insert into integrations.olist_records (kind, external_id, number, happened_on, party_name, description, status, amount_cents, source)
      values ('INVOICE', ${'NFE-' + id}, ${id}, ${day}, 'Comprador da nota', 'NF-e · Venda de mercadorias', ${status}, 850000, ${admin.json({ celular: e164(mobile) })})`.then(() => id); };

  it('pedido em nome de Consumidor Final conta pelo celular da nota', async () => {
    const mobile = randomMobile();
    await talked(mobile);
    await invoice(mobile, 'Cancelada');
    const id = await invoice(mobile);
    const [c] = await admin`select id from crm.contacts where mobile_e164 = ${e164(mobile)}`;
    expect((await report()).filter((o) => o.contact_id === c.id)).toMatchObject([{ origin: 'OLIST', number: `NF-e ${id}`, total_cents: '850000' }]);
  });

  it('nota e pedido da mesma compra contam uma vez; nota anterior à conversa não conta', async () => {
    const mobile = randomMobile(); const c = await linked(mobile);
    await talked(mobile);
    await invoice(mobile, 'Emitida', '2026-01-05');
    await olistOrder(c.external); await invoice(mobile);
    expect((await report()).filter((o) => o.contact_id === c.id)).toHaveLength(1);
  });

  it('não conta cliente que não falou com a Karen', async () => {
    const c = await linked(randomMobile());
    await olistOrder(c.external);
    expect((await report()).filter((o) => o.contact_id === c.id)).toHaveLength(0);
  });

  it('conta a venda do Ninebike quando a vendedora cadastra o mesmo celular', async () => {
    const mobile = randomMobile();
    await talked(mobile);
    const id = await contact(mobile);
    const sale = await sell(await fromOlist(`Farol ${n()}`, 0), 1, id);
    expect(sale.status).toBe(201);
    expect((await report()).filter((o) => o.contact_id === id)).toMatchObject([{ origin: 'NINEBIKE' }]);
  });
});
