// T04/T05: proposta → reserva → pedido atômico com obrigações e comissão; concorrência com sessões reais.
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser;
const today = new Date().toISOString().slice(0, 10);

async function contact(u: TestUser) {
  return (await call('POST', '/api/v1/contacts', { user: u, body: { name: `Cliente ${Math.random()}`, mobile_phone: randomMobile() } })).body.data.id as string;
}
async function bike(qty: number, price = '800000', cost: string | null = '500000') {
  const r = await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: `Bike ${Math.random()}`, initial_quantity: qty, sale_price_cents: price, ...(cost ? { acquisition_cost_cents: cost } : {}) } });
  return r.body.data.id as string;
}
async function quote(u: TestUser, items: object[], contactId?: string) {
  const r = await call('POST', '/api/v1/quotes', { user: u, body: { contact_id: contactId ?? (await contact(u)), items } });
  return r;
}

beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  const [{ n }] = await admin`select count(*)::int n from identity.commercial_policies`;
  if (n === 1) expect((await call('POST', '/api/v1/admin/policy-versions', { user: owner, body: { expected_revision: 1, reservation_minutes: 120, quote_validity_minutes: 2880, seller_max_discount_bps: 500 } })).status).toBe(201);
});

describe('proposta', () => {
  it('preço vem do catálogo, não do cliente; sem preço não entra', async () => {
    const p = await bike(1, '1290000');
    const r = await quote(seller, [{ product_id: p, quantity: 1 }]);
    expect(r.status).toBe(201);
    const g = await call('GET', `/api/v1/quotes/${r.body.data.id}`, { user: seller });
    expect(g.body.data.total_cents).toBe('1290000');
    const noPrice = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Sem preço', initial_quantity: 1 } })).body.data.id;
    expect((await quote(seller, [{ product_id: noPrice, quantity: 1 }])).status).toBe(422);
    expect((await quote(seller, [{ product_id: p, quantity: 1, unit_price_cents: '1' }])).status).toBe(422);
  });
  it('desconto acima da alçada da vendedora exige aprovação; dentro da alçada passa; OWNER pode', async () => {
    const p = await bike(1, '1000000');
    expect((await quote(seller, [{ product_id: p, quantity: 1, discount_cents: '60000' }])).body.code).toBe('APPROVAL_REQUIRED');
    expect((await quote(seller, [{ product_id: p, quantity: 1, discount_cents: '50000' }])).status).toBe(201);
    expect((await quote(owner, [{ product_id: p, quantity: 1, discount_cents: '60000' }])).status).toBe(201);
  });
  it('revisão cria nova versão e preserva a anterior', async () => {
    const p = await bike(1);
    const c = await contact(seller);
    const q1 = (await quote(seller, [{ product_id: p, quantity: 1 }], c)).body.data.id;
    const r = await call('PATCH', `/api/v1/quotes/${q1}`, { user: seller, body: { expected_version: 1, contact_id: c, items: [{ product_id: p, quantity: 1, discount_cents: '10000' }] } });
    expect(r.status).toBe(200);
    const g = await call('GET', `/api/v1/quotes/${r.body.data.id}`, { user: seller });
    expect(g.body.data.revisions.map((x: any) => [x.revision, x.state])).toEqual([[1, 'SUPERSEDED'], [2, 'DRAFT']]);
  });
});

it('consulta o histórico importado por número e paginação, com acesso da operação e sem misturar vendas novas', async () => {
  await admin`insert into integrations.olist_order_history
    (external_id, order_number, ordered_on, status, customer_name, total_cents, items, source)
    values ('1201','2447','2026-12-01','Em aberto','Cliente histórico',178000,
      '[{"description":"Bike","quantity":"1","unit_price_cents":"178000"}]', '{"private": true}'),
      ('1202','2448','2026-12-01','Cancelado','Cliente histórico',1000,'[]','{}')`;
  const base = '/api/v1/order-history?q=Cliente%20hist%C3%B3rico&limit=1';
  const first = await call('GET', base, { user: seller });
  expect(first.status).toBe(200);
  expect(first.body.data[0]).toMatchObject({ order_number: '2448', total_cents: '1000' });
  expect(first.body.data[0]).not.toHaveProperty('source');
  expect(first.body.page.has_more).toBe(true);
  const second = await call('GET', base + '&cursor=' + encodeURIComponent(first.body.page.next_cursor), { user: owner });
  expect(second.body.data[0]).toMatchObject({ order_number: '2447', total_cents: '178000', contact_id: null });
  expect(second.body.page.has_more).toBe(false);
  expect((await call('GET', '/api/v1/order-history?q=2448', { user: owner })).body.data).toHaveLength(1);
  expect((await call('GET', '/api/v1/order-history')).status).toBe(401);
  expect((await call('GET', '/api/v1/orders', { user: owner })).body.data.every((o: { external_id?: string }) => !o.external_id)).toBe(true);
});

describe('reserva e pedido', () => {
  it('disputa pela última bike: duas reservas simultâneas, só uma fica ativa', async () => {
    const p = await bike(1);
    const [a, b] = await Promise.all([quote(seller, [{ product_id: p, quantity: 1 }]), quote(owner, [{ product_id: p, quantity: 1 }])]);
    const [ra, rb] = await Promise.all([
      call('POST', '/api/v1/reservations', { user: seller, body: { quote_id: a.body.data.id, quote_version: 1 } }),
      call('POST', '/api/v1/reservations', { user: owner, body: { quote_id: b.body.data.id, quote_version: 1 } }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    const [{ n }] = await admin`select count(*)::int n from inventory.stock_reservations s join inventory.inventory_units u on u.id = s.unit_id where u.product_id = ${p} and s.state = 'ACTIVE'`;
    expect(n).toBe(1);
  });

  it('confirmação atômica: pedido, compromisso das unidades, obrigações e comissão 1,5% que fecha o alvo', async () => {
    const p = await bike(2, '800000');
    const q = (await quote(seller, [{ product_id: p, quantity: 2 }])).body.data.id; // total 1.600.000
    await call('POST', '/api/v1/reservations', { user: seller, body: { quote_id: q, quote_version: 1 } });
    const bad = await call('POST', '/api/v1/orders', { user: seller, body: { quote_id: q, quote_version: 1, allocations: [{ mode: 'PIX', principal_cents: '1000000', due_date: today }] } });
    expect(bad.status).toBe(422);
    const r = await call('POST', '/api/v1/orders', { user: seller, body: { quote_id: q, quote_version: 1, allocations: [
      { mode: 'PIX', principal_cents: '400033', due_date: today }, { mode: 'CARD', principal_cents: '1199967', due_date: today, installment_count: 3 }] } });
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    const [o] = await admin`select commission_target_cents, coverage_state from sales.orders where id = ${id}`;
    expect(o).toMatchObject({ commission_target_cents: '24000', coverage_state: 'NONE' });
    const [{ s }] = await admin`select sum(c.original_commission_cents)::text s from finance.commission_allocations c join finance.payment_allocations a on a.id = c.payment_allocation_id where a.order_id = ${id}`;
    expect(s).toBe('24000');
    const units = await admin`select state from inventory.inventory_units where product_id = ${p}`;
    expect(units.map((u) => u.state)).toEqual(['COMMITTED', 'COMMITTED']);
    const items = await admin`select cost_snapshot_cents::text c from sales.order_items where order_id = ${id}`;
    expect(items.map((i) => i.c)).toEqual(['500000', '500000']);
  });

  it('duas confirmações da mesma proposta com chaves diferentes: um pedido só', async () => {
    const p = await bike(1);
    const q = (await quote(seller, [{ product_id: p, quantity: 1 }])).body.data.id;
    await call('POST', '/api/v1/reservations', { user: seller, body: { quote_id: q, quote_version: 1 } });
    const body = { quote_id: q, quote_version: 1, allocations: [{ mode: 'PIX', principal_cents: '800000', due_date: today }] };
    const rs = await Promise.all([call('POST', '/api/v1/orders', { user: seller, body }), call('POST', '/api/v1/orders', { user: seller, body })]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    const [{ n }] = await admin`select count(*)::int n from sales.orders where quote_id = ${q}`;
    expect(n).toBe(1);
  });

  it('sem reserva ativa não confirma; custo desconhecido fica null', async () => {
    const p = await bike(1, '800000', null);
    const q = (await quote(seller, [{ product_id: p, quantity: 1 }])).body.data.id;
    const body = { quote_id: q, quote_version: 1, allocations: [{ mode: 'PIX', principal_cents: '800000', due_date: today }] };
    expect((await call('POST', '/api/v1/orders', { user: seller, body })).status).toBe(409);
    await call('POST', '/api/v1/reservations', { user: seller, body: { quote_id: q, quote_version: 1 } });
    const r = await call('POST', '/api/v1/orders', { user: seller, body });
    const [i] = await admin`select cost_snapshot_cents from sales.order_items where order_id = ${r.body.data.id}`;
    expect(i.cost_snapshot_cents).toBeNull();
  });

  it('registra devolução parcial de forma idempotente e sem movimentar estoque ou caixa', async () => {
    const product = await bike(2, '800000');
    const q = (await quote(owner, [{ product_id: product, quantity: 2 }])).body.data.id;
    await call('POST', '/api/v1/reservations', { user: owner, body: { quote_id: q, quote_version: 1 } });
    const sale = await call('POST', '/api/v1/orders', { user: owner, body: {
      quote_id: q, quote_version: 1, allocations: [{ mode: 'PIX', principal_cents: '1600000', due_date: today }],
    } });
    const path = `/api/v1/orders/${sale.body.data.id}/returns`;
    const position = sale.body.data.items?.[0]?.position ?? 0;
    const key = crypto.randomUUID();
    const body = { reason: 'Cliente solicitou troca no balcão', items: [{ position, quantity: 1 }] };
    const create = (opts = {}) => call('POST', path, { user: seller, body, ...opts });
    const [first, second] = await Promise.all([create(), create()]);
    expect([first.status, second.status].sort()).toEqual([201, 422]);
    const id = (first.status === 201 ? first : second).body.data.id;
    const list = await call('GET', path, { user: seller });
    expect(list.body.data).toMatchObject([{ id, items: [{ position, quantity: 1 }] }]);
    expect((await call('POST', `/api/v1/orders/${sale.body.data.id}/cancellations`, { user: seller, body: {
      expected_version: 1, reason: 'Teste',
    } })).body.details.reason).toBe('order_has_return_request');
    expect((await call('POST', `${path}/${id}/cancellations`, { user: seller, body: { reason: 'Cliente ficou com o item' } })).status).toBe(200);
    const reopened = await create({ key });
    expect(reopened.status).toBe(201);
    expect((await create({ key })).body.data).toEqual(reopened.body.data);
    expect(await admin`select state from inventory.inventory_units where product_id = ${product}`).toEqual([
      expect.objectContaining({ state: 'COMMITTED' }), expect.objectContaining({ state: 'COMMITTED' }),
    ]);
    expect(await admin`select 1 from finance.cash_entries where order_id = ${sale.body.data.id}`).toHaveLength(0);
  });

  it('confere as devoluções, preserva a série e registra reembolsos parciais sem duplicar saldo', async () => {
    const p = (await call('POST', '/api/v1/catalog/products', { user: owner, body: {
      name: 'Pneu para devolução', type: 'ACCESSORY', initial_quantity: 5, sale_price_cents: '1000',
    } })).body.data.id;
    const b = await bike(1, '10000');
    const buyer = await contact(seller);
    const sale = await call('POST', '/api/v1/quick-sales', { user: owner, body: {
      contact_id: buyer, items: [{ product_id: p, quantity: 3, discount_cents: '100' }, { product_id: b, quantity: 1 }],
      payments: [{ method: 'PIX', amount_cents: '12900', received: false }],
    } });
    expect(sale.status).toBe(201);
    const id = sale.body.data.id;
    const path = `/api/v1/orders/${id}/returns`;
    const { body: { data: order } } = await call('GET', `/api/v1/orders/${id}`, { user: seller });
    const part = order.items.find((item: { product_id: string }) => item.product_id === p).position;
    const bikePosition = order.items.find((item: { product_id: string }) => item.product_id === b).position;
    const request = async (items: Array<{ position: number; quantity: number }>) => {
      const res = await call('POST', path, { user: seller, body: { reason: 'Devolvido em loja', items } });
      expect(res.status).toBe(201);
      return path + '/' + res.body.data.id;
    };
    const first = await request([{ position: part, quantity: 1 }, { position: bikePosition, quantity: 1 }]);
    const chosen = { items: [{ position: part, disposition: 'AVAILABLE' }, { position: bikePosition, disposition: 'INSPECTION' }] };
    const receiveKey = crypto.randomUUID();
    const receive = () => call('POST', first + '/receipt', { user: seller, body: chosen, key: receiveKey });
    expect((await receive()).status).toBe(200);
    expect((await receive()).status).toBe(200);
    expect((await call('POST', first + '/cancellations', { user: seller, body: { reason: 'Já conferida' } })).status).toBe(404);
    const second = await request([{ position: part, quantity: 2 }]);
    expect((await call('POST', second + '/receipt', { user: seller, body: { items: [{ position: part, disposition: 'AVAILABLE' }] } })).status).toBe(200);
    const [{ committed, on_hand }] = await admin`select committed, on_hand from inventory.quantity_balances where product_id = ${p}`;
    expect({ committed, on_hand }).toEqual({ committed: 0, on_hand: 5 });
    expect((await admin`select state from inventory.inventory_units where product_id = ${b}`)[0].state).toBe('INSPECTION');
    expect(await admin`select id from inventory.inventory_movements where kind='SALE_RETURN' and product_id in (${p}, ${b})`).toHaveLength(3);
    const refund = { method: 'PIX', from_cash: false, reference: 'Reembolso de teste' };
    expect((await call('POST', first + '/refund', { user: seller, body: refund })).body.details.reason).toBe('return_requires_paid_order');
    const [{ day }] = await admin`select finance.today_sp()::text as day`;
    const received = await call('POST', `/api/v1/orders/${id}/receipts`, { user: seller, body: {
      method: 'PIX', amount_cents: '12900', received_outside_cash: true, received_on: day,
    } });
    expect(received.status).toBe(201);
    expect((await call('POST', first + '/refund', { user: seller, body: refund })).body.data.amount_cents).toBe('10967');
    expect((await call('POST', first + '/refund', { user: seller, body: refund })).body.details.reason).toBe('return_already_refunded');
    expect((await call('POST', second + '/refund', { user: seller, body: refund })).body.data.amount_cents).toBe('1933');
    expect((await call('POST', `/api/v1/cash/entries/${received.body.data.entry_id}/reversal`, { user: seller, body: { reason: 'Já reembolsado' } })).body.details.reason).toBe('entry_has_return_refund');
  });

  it('Registro de vendas: vendedora vê a loja e cancela pedido sem recebimento e o estoque volta', async () => {
    const p = await bike(1);
    const buyer = await contact(owner);
    const q = (await quote(owner, [{ product_id: p, quantity: 1 }], buyer)).body.data.id;
    const [buyerContact] = await admin`select name from crm.contacts where id = ${buyer}`;
    const buyerFilter = (user: TestUser) => call('GET', '/api/v1/contacts?buyers=true&q=' + encodeURIComponent(buyerContact.name), { user });
    expect((await buyerFilter(owner)).body.data).toEqual([]);
    await call('POST', '/api/v1/reservations', { user: owner, body: { quote_id: q, quote_version: 1 } });
    const o = (await call('POST', '/api/v1/orders', { user: owner, body: { quote_id: q, quote_version: 1, allocations: [{ mode: 'BOLETO', principal_cents: '800000', due_date: today }] } })).body.data.id;
    expect((await buyerFilter(owner)).body.data.map((row: { id: string }) => row.id)).toEqual([buyer]);
    expect((await buyerFilter(seller)).body.data.map((row: { id: string }) => row.id)).toEqual([buyer]);
    expect((await call('GET', `/api/v1/orders/${o}`, { user: seller })).status).toBe(200);
    const mine = await call('GET', '/api/v1/orders?limit=100', { user: seller });
    expect(mine.body.data).toContainEqual(expect.objectContaining({id:o}));
    expect(JSON.stringify(mine.body)).not.toContain('cost_snapshot');
    const det = await call('GET', `/api/v1/orders/${o}`, { user: owner });
    expect(det.body.data.items[0].cost_snapshot_cents).toBe('500000');
    expect((await call('POST', '/api/v1/orders/' + o + '/deliveries', { user: owner, body: {} })).status).toBe(503);
    expect((await call('POST', `/api/v1/orders/${o}/cancellations`, { user: seller, body: { expected_version: 1, reason: 'Cliente desistiu' } })).status).toBe(200);
    expect((await buyerFilter(owner)).body.data).toEqual([]);
    const [u] = await admin`select state from inventory.inventory_units where product_id = ${p}`;
    expect(u.state).toBe('IN_STOCK');
  });
});
