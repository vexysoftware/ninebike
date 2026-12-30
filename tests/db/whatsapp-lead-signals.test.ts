import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser, token: string, productId: string;

beforeAll(async () => {
  owner = await makeUser('OWNER');
  seller = await makeUser('SELLER');
  // Sem responsável pelos leads, o sinal só fica registrado. A criação da negociação é coberta em karen-leads.test.ts.
  await admin`update crm.settings set default_lead_owner_id = null`;
  token = (await call('POST', '/api/v1/admin/agent-clients', {
    user: owner, body: { name: 'WhatsApp', scopes: ['leads.write'] },
  })).body.data.token;
  const [{ n }] = await admin`select count(*)::int n from identity.commercial_policies`;
  if (n === 0) await call('POST', '/api/v1/admin/policy-versions', {
    user: owner, body: { expected_revision: 0, reservation_minutes: 120, quote_validity_minutes: 2880, seller_max_discount_bps: 500 },
  });
  productId = (await call('POST', '/api/v1/catalog/products', {
    user: owner, body: { name: 'Câmara de ar', type: 'ACCESSORY', initial_quantity: 10, sale_price_cents: '1000' },
  })).body.data.id;
});

const payload = (mobile_phone: string, occurred_at = new Date(Date.now() - 5000).toISOString()) => ({
  mobile_phone, occurred_at, event_id: crypto.randomUUID(), kind: 'PURCHASE_INTENT',
  name: 'Apelido no WhatsApp', note: 'Confirmou que pretende comprar', product_interest: 'Bike aro 29',
  budget_cents: '500000',
});
const send = (body: unknown) => call('POST', '/agent/v1/lead-signals', { token, body });
const report = async () => (await call('GET', '/api/v1/reports/whatsapp', { user: owner })).body.data;
async function register(mobile_phone: string, name = 'Nome no cadastro', user = seller) {
  const res = await call('POST', '/api/v1/contacts', { user, body: { mobile_phone, name } });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function sell(contact_id: string) {
  const res = await call('POST', '/api/v1/quick-sales', {
    user: seller, body: { contact_id, items: [{ product_id: productId, quantity: 1 }], payments: [{ method: 'PIX', amount_cents: '1000' }] },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body.data.order_id ?? res.body.data.id) as string;
}

describe('intenção de compra e visita no WhatsApp', () => {
  it('mantém oficina fora das visitas e da atribuição, e aceita venda avulsa de peça', async () => {
    const mobile = randomMobile();
    const contact_id = await register(mobile);
    const service = await send({ ...payload(mobile), kind: 'VISIT_INTENT',
      scheduled_at: new Date(Date.now() + 3600000).toISOString(),
      note: 'Confirmou que vai levar a bike para troca de pastilhas pela equipe da oficina.' });
    expect(service.status).toBe(422);
    expect(service.body.details.reason).toBe('workshop_not_commercial');
    expect((await admin`select 1 from crm.visits where contact_id = ${contact_id}`)).toHaveLength(0);
    const order_id = await sell(contact_id);
    expect((await report()).orders).not.toContainEqual(expect.objectContaining({ order_id }));
    const commissionReport = async () => (await call('GET', '/api/v1/reports/ai', { user: owner })).body.data;
    const before = await commissionReport();
    expect(before.orders).not.toContainEqual(expect.objectContaining({ order_id }));

    const retail = await send({ ...payload(randomMobile()), note: 'Confirmou que comprará pastilhas no balcão.', product_interest: 'Pastilhas de freio mecânico' });
    expect(retail.status).toBe(201);

    const visit = payload(mobile);
    expect((await send({ ...visit, kind: 'VISIT_INTENT', scheduled_at: new Date(Date.now() + 3600000).toISOString() })).status).toBe(201);
    const [signal] = await admin`select id, version from integrations.whatsapp_lead_signals where event_id = ${visit.event_id}`;
    const correction = await call('PATCH', '/api/v1/whatsapp-signals/' + signal.id, { user: owner, body: {
      expected_version: signal.version, kind: 'WORKSHOP', name: null, product_interest: null, budget_cents: null,
      expected_purchase_date: null, scheduled_at: null, reason: 'Visita para oficina',
    } });
    expect(correction.status).toBe(200);
    expect(await admin`select state from crm.visits where signal_id = ${signal.id}`).toEqual([{ state: 'CANCELLED' }]);
    expect((await report()).contacts).not.toContainEqual(expect.objectContaining({ contact_id }));
    expect((await commissionReport()).visits).toEqual(before.visits);
  });

  it('WhatsApp primeiro → reaproveita o cadastro manual pelo número e conta a venda confirmada uma vez', async () => {
    const mobile = randomMobile();
    const signal = payload(`55${mobile.replace(/\D/g, '')}@s.whatsapp.net`);
    const first = await send(signal);
    expect(first.status).toBe(201);
    expect(first.body.data).toEqual({ event_id: signal.event_id, replayed: false });
    expect((await send({ ...signal, mobile_phone: mobile })).status).toBe(200);
    expect((await send({ ...signal, note: 'Texto divergente' })).status).toBe(409);
    const [early] = await admin`select count(*)::int n from crm.contacts where mobile_e164 = ${`+55${mobile.replace(/\D/g, '')}`}`;
    expect(early.n).toBe(0);

    const contact_id = await register(mobile);
    expect((await report()).contacts).toContainEqual(expect.objectContaining({ contact_id, customer_name: 'Nome no cadastro' }));
    expect((await report()).orders).not.toContainEqual(expect.objectContaining({ contact_id }));
    const order_id = await sell(contact_id);
    const repeat = await sell(contact_id);
    const result = await report();
    expect(result.orders).toContainEqual(expect.objectContaining({ order_id, contact_id, kind: 'PURCHASE_INTENT' }));
    expect(result.orders).not.toContainEqual(expect.objectContaining({ order_id: repeat }));
  });

  it('loja primeiro → consegue ver o interesse de visita sem horário e ignora celular compartilhado', async () => {
    const mobile = randomMobile();
    const contact_id = await register(mobile);
    expect((await send({ ...payload(mobile), name: undefined, kind: 'VISIT_INTENT' })).status).toBe(201);
    expect((await report()).contacts).toContainEqual(expect.objectContaining({ contact_id, kind: 'VISIT_INTENT', scheduled_at: null }));

    const other = await register(mobile, 'Outra pessoa', owner);
    const order_id = await sell(contact_id);
    const result = await report();
    expect(result.contacts).not.toContainEqual(expect.objectContaining({ contact_id }));
    expect(result.contacts).not.toContainEqual(expect.objectContaining({ contact_id: other }));
    expect(result.orders).not.toContainEqual(expect.objectContaining({ order_id }));
  });

  it('exclui pedido anterior ao sinal e restringe o relatório e a entrada', async () => {
    const mobile = randomMobile();
    const contact_id = await register(mobile);
    const order_id = await sell(contact_id);
    expect((await send(payload(mobile, new Date().toISOString()))).status).toBe(201);
    expect((await report()).orders).not.toContainEqual(expect.objectContaining({ order_id }));
    expect((await call('GET', '/api/v1/reports/whatsapp', { user: seller })).status).toBe(403);
    expect((await call('POST', '/agent/v1/lead-signals', { user: seller, body: payload(mobile) })).status).toBe(401);
    expect((await send(payload('5511999998888@lid'))).status).toBe(422);
    expect((await send({ ...payload(mobile), paid: true })).status).toBe(422);
  });
});
