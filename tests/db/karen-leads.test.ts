// Intenção registrada pela Karen vira negociação para o vendedor; a venda só conta depois do pedido confirmado.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser, token: string, productId: string, previousOwner: string | null;
const e164 = (mobile: string) => `+55${mobile.replace(/\D/g, '')}`;
const setLeadOwner = (id: string | null) => admin`update crm.settings set default_lead_owner_id = ${id}`;

beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  [{ previousOwner }] = await admin`select default_lead_owner_id as "previousOwner" from crm.settings`;
  await setLeadOwner(seller.id);
  token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen', scopes: ['leads.write'] } })).body.data.token;
  productId = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Câmara Karen', type: 'ACCESSORY', initial_quantity: 20, sale_price_cents: '1000' } })).body.data.id;
});
afterAll(() => setLeadOwner(previousOwner));

const send = async (mobile: string, body: Record<string, unknown> = {}) => {
  const r = await call('POST', '/agent/v1/lead-signals', { token, body: { event_id: crypto.randomUUID(), mobile_phone: mobile, kind: 'PURCHASE_INTENT',
    occurred_at: new Date(Date.now() - 5000).toISOString(), note: 'Quer a X12 e vai pagar no Pix.', product_interest: 'X12', budget_cents: '950000', ...body } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};
const contacts = (mobile: string) => admin`select id, name, owner_id from crm.contacts where mobile_e164 = ${e164(mobile)}`;
const cards = (contactId: string) => admin`select o.id, o.title, o.source, o.expected_value_cents::text as value, o.owner_id, s.position as stage, s.kind
  from crm.opportunities o join crm.pipeline_stages s on s.id = o.stage_id where o.contact_id = ${contactId} order by o.created_at`;
const sell = async (contact_id: string) => (await call('POST', '/api/v1/quick-sales', { user: seller,
  body: { contact_id, items: [{ product_id: productId, quantity: 1 }], payments: [{ method: 'PIX', amount_cents: '1000' }] } })).body.data.id as string;

describe('Karen → Negociações', () => {
  it('cria o cliente e um cartão na primeira etapa, com resumo e tarefa visíveis ao vendedor', async () => {
    const mobile = randomMobile();
    await send(mobile, { name: 'Marcos' });
    const [c] = await contacts(mobile);
    expect(c).toMatchObject({ name: 'Marcos', owner_id: seller.id });
    const list = await cards(c.id);
    expect(list).toMatchObject([{ title: 'X12', source: 'whatsapp_ai', value: '950000', owner_id: seller.id, kind: 'OPEN' }]);
    const detail = await call('GET', `/api/v1/opportunities/${list[0].id}`, { user: seller });
    const bodies = JSON.stringify(detail.body.data);
    expect(bodies).toContain('Quer a X12 e vai pagar no Pix.');
    expect(bodies).toContain('Chamar cliente atendido pela Karen');
    const [signal] = await admin`select opportunity_id from integrations.whatsapp_lead_signals where mobile_e164 = ${e164(mobile)}`;
    expect(signal.opportunity_id).toBe(list[0].id);
  });

  it('outra intenção do mesmo cliente atualiza o cartão aberto; sem nome, usa o final do celular', async () => {
    const mobile = randomMobile();
    await send(mobile, { product_interest: undefined, budget_cents: undefined });
    await send(mobile, { kind: 'VISIT_INTENT', note: 'Vai passar na loja.' });
    const [c, ...others] = await contacts(mobile);
    expect(others).toEqual([]);
    expect(c.name).toBe(`Cliente WhatsApp ${mobile.slice(-4)}`);
    expect(await cards(c.id)).toMatchObject([{ value: '950000' }]);
    const notes = await admin`select body from crm.activities where contact_id = ${c.id} and kind = 'NOTE'`;
    expect(notes).toHaveLength(2);
  });

  it('e-mail contado depois completa o cadastro do cliente, sem trocar o que já existe', async () => {
    const mobile = randomMobile(), email = `ana-${mobile.slice(-6)}@exemplo.com`;
    const read = async () => (await admin`select id, email from crm.contacts where mobile_e164 = ${e164(mobile)}`);
    await send(mobile, { name: 'Ana' });
    expect(await read()).toMatchObject([{ email: null }]);
    await send(mobile, { email });
    expect(await read()).toMatchObject([{ email }]);
    await send(mobile, { email: 'outro@exemplo.com' });
    const [c, ...others] = await read();
    expect(others).toEqual([]);
    expect(c.email).toBe(email);
    expect(await cards(c.id)).toHaveLength(1);
  });

  it('celular em dois cadastros ou cliente inativo ainda gera um cartão só; loja sem responsável não gera', async () => {
    const shared = randomMobile();
    for (const name of ['Ana', 'Bia']) await call('POST', '/api/v1/contacts', { user: owner, body: { name, mobile_phone: shared } });
    await send(shared);
    await send(shared);
    const perContact = await Promise.all((await contacts(shared)).map(async (c) => (await cards(c.id)).length));
    expect(perContact.sort()).toEqual([0, 1]);

    const inactive = randomMobile();
    const id = (await call('POST', '/api/v1/contacts', { user: owner, body: { name: 'Inativo', mobile_phone: inactive } })).body.data.id;
    await admin`update crm.contacts set directory_status = 'inactive' where id = ${id}`;
    await send(inactive);
    expect(await cards(id)).toHaveLength(1);

    await setLeadOwner(null);
    const orphan = randomMobile();
    await send(orphan);
    expect(await contacts(orphan)).toHaveLength(0);
    await setLeadOwner(seller.id);
  });

  it('cadastro manual completa o cliente criado pela Karen, sem duplicar, e a venda leva a origem', async () => {
    const mobile = randomMobile();
    await send(mobile);
    const [created] = await contacts(mobile);
    const manual = await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Marcos da Silva', mobile_phone: mobile } });
    expect(manual.status).toBe(201);
    expect(manual.body.data.id).toBe(created.id);
    expect(await contacts(mobile)).toMatchObject([{ name: 'Marcos da Silva' }]);

    const first = await sell(created.id);
    const second = await sell(created.id);
    const origin = async (order: string) => (await call('GET', `/api/v1/orders/${order}`, { user: seller })).body.data.from_karen;
    expect([await origin(first), await origin(second)]).toEqual([true, true]);
    const report = (await call('GET', '/api/v1/reports/whatsapp', { user: owner })).body.data.orders.map((o: { order_id: string }) => o.order_id);
    expect([report.includes(first), report.includes(second)]).toEqual([true, true]);

    // Quem já comprou não é sobrescrito por um cadastro novo com o mesmo celular.
    const other = await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Outra pessoa', mobile_phone: mobile } });
    expect(other.body.data.id).not.toBe(created.id);
  });

  it('o painel mostra resultado da Karen só ao proprietário, com vendas de 12 meses somando o histórico', async () => {
    await admin`insert into integrations.olist_order_history (external_id, order_number, ordered_on, status, customer_name, total_cents, items, source)
      values (${String(Date.now())}, ${String(Date.now()).slice(-7)}, finance.today_sp(), 'Em aberto', 'Consumidor Final', 12345, '[]', '[]')`;
    const mobile = randomMobile();
    await send(mobile);
    await sell((await contacts(mobile))[0].id);
    const mine = (await call('GET', '/api/v1/dashboard', { user: owner })).body.data;
    expect(mine.karen).toMatchObject({ signals: expect.any(Number), open_leads: expect.any(Number), orders: expect.any(Number), total_cents: expect.any(String) });
    expect(mine.karen.signals).toBeGreaterThan(0);
    expect(mine.karen.orders).toBeGreaterThan(0);
    expect(mine.months).toHaveLength(12);
    expect(Number(mine.months[11].total_cents)).toBeGreaterThanOrEqual(12345 + 1000);
    // As mais recentes dos dois sistemas, na mesma ordem. A venda deste teste é a última.
    expect(mine.recent_sales[0]).toMatchObject({ origin: 'NINEBIKE', from_karen: true, total_cents: '1000' });
    const dates = mine.recent_sales.map((s: { at: string }) => Date.parse(s.at));
    expect(dates).toEqual([...dates].sort((a: number, b: number) => b - a));
    expect(dates.length).toBeLessThanOrEqual(6);
    const theirs = (await call('GET', '/api/v1/dashboard', { user: seller })).body.data;
    expect([theirs.karen, theirs.months]).toEqual([null, null]);
  });
});
