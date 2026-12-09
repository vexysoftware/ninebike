import { beforeAll, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, partner: TestUser, manager: TestUser, seller: TestUser;
beforeAll(async () => {
  owner = await makeUser('OWNER');
  partner = await makeUser('OWNER');
  manager = await makeUser('MANAGER');
  seller = await makeUser('SELLER');
});

it('gerente atende a loja inteira e opera o financeiro sem acesso a ações sensíveis', async () => {
  const mobile_phone = randomMobile();
  const created = await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Cliente da operação', mobile_phone } });
  expect(created.status).toBe(201);
  const id = created.body.data.id;
  expect((await call('GET', '/api/v1/session', { user: manager })).body.data).toMatchObject({ profile: 'MANAGER', scope: 'STORE' });
  expect((await call('GET', `/api/v1/contacts/${id}`, { user: manager })).status).toBe(200);
  expect((await call('PATCH', `/api/v1/contacts/${id}`, { user: manager, body: { expected_version: 1, notes: 'Retorno marcado' } })).status).toBe(200);
  expect((await call('GET', '/api/v1/expenses', { user: manager })).status).toBe(200);
  const categories = await call('GET', '/api/v1/expense-categories', { user: manager });
  const expense = await call('POST', '/api/v1/expenses', { user: manager, body: { description: 'Despesa da gerência',
    category_id: categories.body.data[0].id, amount_cents: '2000', competence_month: '2026-12-01', due_date: '2026-12-20' } });
  expect(expense.status).toBe(201);
  const expensePath = `/api/v1/expenses/${expense.body.data.ids[0]}`;
  expect((await call('POST', `${expensePath}/cancellations`, { user: manager, body: { expected_version: 1, reason: 'Negado' } })).status).toBe(403);
  const payment = await call('POST', `${expensePath}/payments`, { user: manager, body: { expected_version: 1,
    amount_cents: '2000', paid_on: '2026-12-04', method: 'PIX' } });
  expect(payment.status).toBe(201);
  expect((await call('POST', `/api/v1/expense-payments/${payment.body.data.payment_id}/reversals`, { user: manager, body: { reason: 'Negado' } })).status).toBe(403);
  expect((await call('GET', '/api/v1/admin/users', { user: manager })).status).toBe(403);
  expect((await call('GET', '/api/v1/admin/agent-clients', { user: manager })).status).toBe(403);
  expect((await call('GET', '/api/v1/reports/whatsapp', { user: manager })).status).toBe(403);
  expect((await call('GET', '/api/v1/expenses', { user: seller })).status).toBe(403);
  expect((await call('PATCH', `/api/v1/admin/users/${seller.id}/access`, { user: owner, body: { expected_version: 1, profile: 'MANAGER' } })).status).toBe(200);
  expect((await call('GET', '/api/v1/session', { user: seller })).body.data.profile).toBe('MANAGER');
});

it('produtos importados aparecem no catálogo e só ficam ativos após abertura contada', async () => {
  const [item] = await admin`insert into inventory.products (name, sku, active, migration_pending) values ('Bicicleta exibida', 'OLIST-OPERACAO-1', false, true) returning id`;
  const [archived] = await admin`insert into inventory.products (name, sku, active, migration_pending) values ('Item a arquivar', 'OLIST-OPERACAO-2', false, true) returning id`;
  const path = (id: string) => `/api/v1/catalog/products/${id}`;
  const browse = async (status: string) => (await call('GET', `/api/v1/catalog/products?q=OLIST-OPERACAO&catalog_status=${status}`, { user: manager })).body.data;
  expect(await browse('ALL')).toHaveLength(2);
  expect(await browse('ACTIVE')).toHaveLength(0);
  expect((await call('GET', '/api/v1/catalog/products?q=OLIST-OPERACAO', { user: manager })).body.data).toHaveLength(0);
  expect((await call('PATCH', path(item.id), { user: manager, body: { expected_version: 1, sale_price_cents: '95000' } })).status).toBe(200);
  const open = () => call('POST', `${path(item.id)}/opening`, { user: manager, body: { expected_version: 2,
    expected_inventory_version: 1, type: 'BIKE', counted_quantity: 2, reason: 'Abertura física conferida' } });
  const attempts = await Promise.all([open(), open()]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect((await browse('ACTIVE'))[0]).toMatchObject({ id: item.id, counts: { known: true, available: 2 } });
  expect((await call('POST', `${path(archived.id)}/archive`, { user: manager, body: { expected_version: 1, reason: 'Descontinuado' } })).status).toBe(200);
  expect(await browse('PENDING')).toHaveLength(0);
  expect((await browse('ARCHIVED'))[0].id).toBe(archived.id);
  const [moves] = await admin`select count(*)::int n from inventory.inventory_movements where product_id = ${item.id}`;
  expect(moves.n).toBe(2);
});

it('cada proprietário responde por suas correções e a gerência não pode editar o registro do WhatsApp', async () => {
  const token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen teste', scopes: ['leads.write'] } })).body.data.token;
  const note = 'Quer testar uma bicicleta aro 29. Informou a faixa de preço e pretende ir à loja com a família. '.repeat(13).trim();
  const event = { event_id: crypto.randomUUID(), mobile_phone: randomMobile(), kind: 'PURCHASE_INTENT', occurred_at: new Date().toISOString(), note };
  expect((await call('POST', '/agent/v1/lead-signals', { token, body: event })).status).toBe(201);
  expect((await call('GET', '/api/v1/whatsapp-signals', { user: manager })).status).toBe(403);
  const [signal] = await admin`select id from integrations.whatsapp_lead_signals where event_id = ${event.event_id}`;
  const path = `/api/v1/whatsapp-signals/${signal.id}`;
  const body = { expected_version: 1, kind: 'VISIT_INTENT', reason: 'Conversa conferida', name: null,
    product_interest: null, budget_cents: null, expected_purchase_date: null, scheduled_at: null };
  expect((await call('PATCH', path, { user: manager, body })).status).toBe(403);
  expect((await call('PATCH', path, { user: owner, body })).status).toBe(200);
  expect((await call('PATCH', path, { user: partner, body })).status).toBe(409);
  expect((await call('PATCH', path, { user: partner, body: { ...body, expected_version: 2, note: 'Texto substituto' } })).status).toBe(422);
  expect((await call('PATCH', path, { user: partner, body: { ...body, expected_version: 2, product_interest: 'Bicicleta aro 29' } })).status).toBe(200);
  expect((await call('DELETE', path, { user: owner })).status).toBe(400);
  expect((await call('POST', '/agent/v1/lead-signals', { token, body: event })).status).toBe(200);
  const events = await call('GET', `/api/v1/admin/audit-events?resource_type=whatsapp_signal&resource_id=${signal.id}`, { user: owner });
  expect(events.body.data).toHaveLength(2);
  expect(events.body.data[1]).toMatchObject({ actor_id: owner.id, occurred_at: expect.any(String), before_after: { before: { note }, after: { note, kind: 'VISIT_INTENT' } } });
  expect(events.body.data[0]).toMatchObject({ actor_id: partner.id, occurred_at: expect.any(String), before_after: { before: { note }, after: { note, product_interest: 'Bicicleta aro 29' } } });
});
