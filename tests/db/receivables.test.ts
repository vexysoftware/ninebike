import { expect, it } from 'vitest';
import { healthReport } from '../../src/health';
import { ADMIN_URL } from '../support/env';
import { admin, call, makeApp, makeUser, randomMobile } from '../support/harness';

const base = '/api/v1/receivables';
const schedule = { issued_on: '2026-12-01', due_on: '2027-01-31', installments: 3, frequency: 'MONTHLY', method: 'PIX' };

it('registra parcelas avulsas, baixa parcial, estorno e cancelamento com separação de papéis', async () => {
  const manager = await makeUser('MANAGER');
  const owner = await makeUser('OWNER');
  const seller = await makeUser('SELLER');
  const { body: { data: contact } } = await call('POST', '/api/v1/contacts', { user: manager,
    body: { name: 'Cliente Recebíveis QA', mobile_phone: randomMobile() } });
  const input = { ...schedule, description: 'Cobrança QA', document_number: 'REC-QA-01', contact_id: contact.id, amount_cents: '10001' };
  const key = crypto.randomUUID();
  expect((await call('GET', base, { user: seller })).status).toBe(403);
  expect((await call('POST', base, { user: seller, body: input })).status).toBe(403);
  const created = await call('POST', base, { user: manager, body: input, key });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect((await call('POST', base, { user: manager, body: input, key })).body.data.batch_id).toBe(created.body.data.batch_id);

  const filter = `${base}?q=REC-QA-01&method=PIX&limit=2`;
  const listing = await call('GET', filter, { user: manager });
  expect(listing.status, JSON.stringify(listing.body)).toBe(200);
  expect(listing.body.data).toMatchObject([
    { due_on: '2027-01-31', amount_cents: '3335', position: 1, installments: 3 },
    { due_on: '2027-02-28', amount_cents: '3333', position: 2, installments: 3 },
  ]);
  const [first, second] = listing.body.data;
  const last = await call('GET', `${filter}&cursor=${encodeURIComponent(listing.body.page.next_cursor)}`, { user: manager });
  expect(last.body.data).toMatchObject([{ due_on: '2027-03-31', amount_cents: '3333', position: 3 }]);
  const payment = { expected_version: 1, amount_cents: '2000', received_on: '2026-12-04', method: 'PIX' };
  const pay = () => call('POST', `${base}/${first.id}/payments`, { user: manager, body: payment });
  const parallel = await Promise.all([pay(), pay()]);
  expect(parallel.map((r) => r.status).sort()).toEqual([201, 409]);
  const entry = parallel.find((r) => r.status === 201)!.body.data.entry_id;
  const tooMuch = await call('POST', `${base}/${first.id}/payments`, { user: manager,
    body: { ...payment, expected_version: 2, amount_cents: '2000' } });
  expect(tooMuch.status).toBe(422);
  expect((await call('GET', filter, { user: manager })).body.data[0]).toMatchObject({ received_cents: '2000', open_cents: '1335' });
  expect(await admin`select 1 from finance.cash_entries where id = ${entry} and session_id is null`).toHaveLength(1);
  const reverse = (user: typeof owner) => call('POST', `/api/v1/cash/entries/${entry}/reversal`, { user, body: { reason: 'Corrigido pela loja' } });
  expect((await reverse(manager)).status).toBe(403);
  expect((await reverse(owner)).status).toBe(200);
  expect((await call('GET', filter, { user: manager })).body.data[0])
    .toMatchObject({ received_cents: '0', open_cents: '3335', version: 3, payments: [{ reversed_at: expect.any(String) }] });
  expect((await call('POST', `${base}/${second.id}/cancellations`, { user: owner, body: { reason: 'Lançamento duplicado', expected_version: 1 } })).status).toBe(200);
  expect((await call('GET', `${base}?q=REC-QA-01&state=CANCELLED`, { user: manager })).body.data)
    .toMatchObject([{ id: second.id, open_cents: '0' }]);
});

it('agendamento de pedido usa o total da venda e cada baixa atualiza o pedido uma única vez', async () => {
  const owner = await makeUser('OWNER');
  const manager = await makeUser('MANAGER');
  const { body: { data: c } } = await call('POST', '/api/v1/contacts', { user: manager,
    body: { name: 'Cliente Pedido QA', mobile_phone: randomMobile() } });
  const policy = await call('GET', '/api/v1/commercial-policy', { user: owner });
  if (!policy.body.data) {
    expect((await call('POST', '/api/v1/admin/policy-versions', { user: owner, body: {
      expected_revision: 0, reservation_minutes: 120, quote_validity_minutes: 2880, seller_max_discount_bps: 500,
    } })).status).toBe(201);
  }
  const item = await call('POST', '/api/v1/catalog/products', { user: owner, body: {
    name: 'Produto parcelado QA', initial_quantity: 1, sale_price_cents: '12000',
  } });
  expect(item.status).toBe(201);
  const sale = await call('POST', '/api/v1/quick-sales', { user: manager, body: {
    contact_id: c.id, items: [{ product_id: item.body.data.id, quantity: 1 }],
    payments: [{ method: 'CREDIT', amount_cents: '12000', installments: 2, received: false }],
  } });
  expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  const order = sale.body.data.id;
  const body = { ...schedule, order_id: order, installments: 2 };
  const created = await call('POST', base, { user: manager, body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.data.amount_cents).toBe('12000');
  expect((await call('POST', base, { user: manager, body })).status).toBe(422);
  const receipts = `/api/v1/orders/${order}/receipts`;
  expect((await call('POST', receipts, { user: manager, body: { amount_cents: '6000', method: 'PIX',
    received_outside_cash: true, received_on: '2026-12-04' } })).body.details.reason).toBe('receive_by_installment');
  const listing = await call('GET', `${base}?order_id=${order}`, { user: manager });
  expect(listing.body.data).toMatchObject([{ amount_cents: '6000' }, { amount_cents: '6000' }]);
  for (const row of listing.body.data) {
    expect((await call('POST', `${base}/${row.id}/payments`, { user: manager, body: { expected_version: row.version,
      received_on: '2026-12-04', amount_cents: '6000', method: 'PIX' } })).status).toBe(201);
  }
  const received = (await call('GET', receipts, { user: manager })).body.data;
  expect(received).toMatchObject({ scheduled: true, received_cents: '12000' });
  expect(received.entries).toHaveLength(2);
  expect(await admin`select 1 from finance.cash_entries where order_id = ${order} and session_id is not null`).toHaveLength(0);
});

it('diagnóstico público só retorna estado, versão e migrações', async () => {
  const config = { VERCEL_GIT_COMMIT_SHA: '123456789', VERCEL_GIT_COMMIT_REF: 'main', SUPABASE_SERVICE_ROLE_KEY: 'demo-secret' };
  const healthy = await healthReport(config, ADMIN_URL, 'vercel');
  expect(healthy.status).toBe(200);
  expect(await healthy.json()).toEqual({ platform: 'vercel', environment: null, commit: '1234567', branch: 'main', db: 'ok',
    app: { migrations: expect.any(Number), last_migration: expect.any(String) } });
  const unavailable = await healthReport(config, undefined, 'vercel');
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ platform: 'vercel', environment: null, commit: '1234567', branch: 'main', db: 'unavailable' });
});

it('o limite JSON é aplicado em bytes em texto com acentos', async () => {
  const request = new Request('http://localhost/api/v1/receivables', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ description: 'á'.repeat(128 * 1024) }),
  });
  const result = await makeApp()(request);
  expect(result.status).toBe(422);
  expect(await result.json()).toMatchObject({ details: { reason: 'payload_too_large' } });
});
