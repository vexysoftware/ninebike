// Ninguém da loja apaga, corrige ou desfaz o que a Karen registrou, nem a venda que veio dela.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser, token: string, productId: string, previousOwner: string | null;
const e164 = (mobile: string) => `+55${mobile.replace(/\D/g, '')}`;
beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  [{ previousOwner }] = await admin`select default_lead_owner_id as "previousOwner" from crm.settings`;
  await admin`update crm.settings set default_lead_owner_id = ${seller.id}`;
  token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen', scopes: ['leads.write'] } })).body.data.token;
  productId = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Farol', type: 'ACCESSORY', initial_quantity: 200, sale_price_cents: '1000' } })).body.data.id;
});
afterAll(() => admin`update crm.settings set default_lead_owner_id = ${previousOwner}`);

const talk = async (mobile: string) => {
  expect((await call('POST', '/agent/v1/lead-signals', { token, body: { event_id: crypto.randomUUID(), mobile_phone: mobile, kind: 'PURCHASE_INTENT',
    name: 'Cliente', occurred_at: new Date(Date.now() - 5000).toISOString(), note: 'Vai comprar.' } })).status).toBe(201);
  const [c] = await admin`select id from crm.contacts where mobile_e164 = ${e164(mobile)}`;
  return c.id as string;
};
const register = async (mobile: string, name = 'Cadastro da loja') => (await call('POST', '/api/v1/contacts', { user: seller, body: { name, mobile_phone: mobile } })).body.data.id as string;
const sell = async (contact_id: string, product_id = productId) => (await call('POST', '/api/v1/quick-sales', { user: seller,
  body: { contact_id, items: [{ product_id, quantity: 1 }], payments: [{ method: 'PIX', amount_cents: '1000' }] } })).body.data.id as string;
const counted = async (order_id: string) => ((await call('GET', '/api/v1/reports/whatsapp', { user: owner })).body.data.orders as Array<{ order_id: string }>)
  .filter((o) => o.order_id === order_id).length;
const setMobile = async (id: string, mobile: string) => {
  const { version } = (await call('GET', `/api/v1/contacts/${id}`, { user: owner })).body.data;
  const r = await call('PATCH', `/api/v1/contacts/${id}`, { user: owner, body: { expected_version: version, mobile_phone: mobile } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

const raw = async (c: { name: string; mobile_e164?: string; email?: string; cpf?: string }) => {
  const [x] = await admin`insert into crm.contacts (name, mobile_e164, email, cpf, owner_id)
    values (${c.name}, ${c.mobile_e164 ?? null}, ${c.email ?? null}, ${c.cpf ?? null}, ${seller.id}) returning id`;
  await admin`insert into crm.contact_roles (contact_id, role) values (${x.id}, 'CUSTOMER')`;
  return x.id as string;
};
const mail = () => `cliente${crypto.randomUUID().slice(0, 8)}@teste.com.br`;
const signal = (body: Record<string, unknown>) => call('POST', '/agent/v1/lead-signals', { token, body: { event_id: crypto.randomUUID(), kind: 'PURCHASE_INTENT',
  occurred_at: new Date(Date.now() - 5000).toISOString(), note: 'Vai comprar.', ...body } });
const stageOf = async (contact_id: string) => (await admin`select s.name from crm.opportunities o join crm.pipeline_stages s on s.id = o.stage_id where o.contact_id = ${contact_id} order by o.created_at`).map((r) => r.name);
const suspects = async (order: string) => ((await call('GET', '/api/v1/reports/whatsapp/suspects', { user: owner })).body.data as Array<{ order_id: string; reason: string }>).filter((s) => s.order_id === order).map((s) => s.reason);

describe('venda bate por celular ou e-mail', () => {
  it('só o e-mail igual já conta, e só o celular também', async () => {
    const email = mail(), mobile = randomMobile();
    expect((await signal({ mobile_phone: mobile, email })).status).toBe(201);
    expect(await counted(await sell(await raw({ name: 'Comprou com e-mail', mobile_e164: e164(randomMobile()), email })))).toBe(1);
    expect(await counted(await sell(await raw({ name: 'Comprou com celular', mobile_e164: e164(mobile), email: mail() })))).toBe(1);
  });
  it('conversa só com e-mail abre cartão e conta a venda; sem nenhum dos dois é recusada', async () => {
    const email = mail();
    expect((await signal({ email: email.toUpperCase(), name: 'Pelo Instagram' })).status).toBe(201);
    const [c] = await admin`select id, name from crm.contacts where email = ${email}`;
    expect(c.name).toBe('Pelo Instagram');
    expect(await counted(await sell(c.id))).toBe(1);
    expect((await signal({})).status).toBe(422);
  });
  it('telefone fixo do cadastro e pessoa vinculada também servem; e-mail genérico repetido não liga estranhos', async () => {
    const mobile = randomMobile(); await signal({ mobile_phone: mobile });
    const company = await raw({ name: 'Empresa', mobile_e164: e164(randomMobile()) });
    await admin`insert into crm.contact_associates (contact_id, name, phone) values (${company}, 'Marido', ${mobile})`;
    expect(await counted(await sell(company))).toBe(1);
    const generic = mail(); const mobile2 = randomMobile();
    await signal({ mobile_phone: mobile2 });
    await admin`update crm.contacts set email = ${generic} where mobile_e164 = ${e164(mobile2)}`;
    let last = ''; for (let i = 0; i < 4; i++) last = await raw({ name: `Sem e-mail ${i}`, mobile_e164: e164(randomMobile()), email: generic });
    expect(await counted(await sell(last))).toBe(0);
  });
  it('mesmo CPF com outro celular é a mesma pessoa', async () => {
    const mobile = randomMobile(); await signal({ mobile_phone: mobile });
    await admin`update crm.contacts set cpf = '52998224725' where mobile_e164 = ${e164(mobile)}`;
    expect(await counted(await sell(await raw({ name: 'Trocou o número', mobile_e164: e164(randomMobile()), cpf: '52998224725' })))).toBe(1);
  });
});

describe('a Karen move o cartão', () => {
  it('quer comprar → vai à loja → comprou, e a venda cancelada devolve', async () => {
    const mobile = randomMobile(); const id = await talk(mobile);
    expect(await stageOf(id)).toEqual(['Quer comprar']);
    await signal({ mobile_phone: mobile, kind: 'VISIT_INTENT' });
    expect(await stageOf(id)).toEqual(['Vai à loja']);
    await signal({ mobile_phone: mobile });
    expect(await stageOf(id)).toEqual(['Vai à loja']);
    const order = await sell(id);
    expect(await stageOf(id)).toEqual(['Comprou']);
    await admin`update sales.orders set commercial_state = 'CANCELLED' where id = ${order}`;
    expect(await stageOf(id)).toEqual(['Vai à loja']);
    const bad = await admin`select stage_id from crm.opportunities group by stage_id having min(position) <> 0 or max(position) <> count(*) - 1 or count(distinct position) <> count(*)`;
    expect(bad).toEqual([]);
  });
  it('ninguém da loja move o cartão da Karen, nem o proprietário', async () => {
    const id = await talk(randomMobile()); const [o] = await admin`select id, version, stage_id from crm.opportunities where contact_id = ${id}`;
    const stages = await admin`select id, version, cards_version::text cv, kind from crm.pipeline_stages where active`;
    const src = stages.find((s) => s.id === o.stage_id)!, lost = stages.find((s) => s.kind === 'LOST')!;
    for (const user of [seller, owner]) {
      const r = await call('POST', `/api/v1/opportunities/${o.id}/moves`, { user, body: { expected_version: o.version, stage_id: lost.id, expected_stage_version: lost.version,
        expected_source_cards_version: Number(src.cv), expected_target_cards_version: Number(lost.cv), loss_reason: 'Desistiu' } });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.details.reason).toBe('card_moved_by_karen');
    }
    expect(await stageOf(id)).toEqual(['Quer comprar']);
  });
  it('cartão parado há 30 dias sai do quadro e volta quando a pessoa fala de novo', async () => {
    const mobile = randomMobile();
    await signal({ mobile_phone: mobile, occurred_at: new Date(Date.now() - 40 * 86400000).toISOString() });
    const [c] = await admin`select id from crm.contacts where mobile_e164 = ${e164(mobile)}`;
    await admin`update crm.opportunities set created_at = now() - interval '40 days' where contact_id = ${c.id}`;
    await talk(randomMobile());
    expect(await stageOf(c.id)).toEqual(['Não comprou']);
    await signal({ mobile_phone: mobile });
    expect(await stageOf(c.id)).toEqual(['Quer comprar']);
  });
});

describe('desvios', () => {
  const big = (contact_id: string) => call('POST', '/api/v1/quick-sales', { user: seller, body: { contact_id, items: [{ product_id: productId, quantity: 50 }], payments: [{ method: 'PIX', amount_cents: '50000' }] } });
  it('venda de R$ 500 ou mais sem celular nem e-mail é recusada; número inventado também', async () => {
    for (const contact of [await raw({ name: 'Consumidor Final' }), await raw({ name: 'Inventado', mobile_e164: '+5522999999999' })]) {
      const r = await big(contact);
      expect(r.status).toBe(422);
      expect(r.body.details.reason).toBe('buyer_identification_required');
    }
    expect((await sell(await raw({ name: 'Consumidor Final' })))).toBeTruthy();
  });
  it('avisa o proprietário: número quase igual, mesmo nome e pedido cancelado e refeito', async () => {
    const mobile = randomMobile(); await signal({ mobile_phone: mobile, name: 'Roberta Azevedo Lins' });
    const digits = mobile.replace(/\D/g, ''); const wrong = digits.slice(0, 10) + String((Number(digits[10]) + 1) % 10);
    const lamp = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Lanterna', type: 'ACCESSORY', initial_quantity: 5, sale_price_cents: '1000' } })).body.data.id;
    expect(await suspects(await sell(await raw({ name: 'Fulana', mobile_e164: `+55${wrong}` }), lamp))).toEqual(['SIMILAR_PHONE']);
    expect(await suspects(await sell(await raw({ name: 'ROBERTA AZEVEDO LINS', mobile_e164: e164(randomMobile()) }), lamp))).toEqual(['SAME_NAME']);
    const bike = (await call('POST', '/api/v1/catalog/products', { user: owner, body: { name: 'Scooter X', type: 'ACCESSORY', initial_quantity: 5, sale_price_cents: '1000' } })).body.data.id;
    const id = await talk(randomMobile()); const order = await sell(id, bike);
    await admin`update sales.orders set commercial_state = 'CANCELLED' where id = ${order}`;
    expect(await suspects(await sell(await raw({ name: 'Outro nome', mobile_e164: e164(randomMobile()) }), bike))).toEqual(['CANCELLED_AND_REDONE']);
    expect((await call('GET', '/api/v1/reports/whatsapp/suspects', { user: seller })).status).toBe(403);
  });
});

describe('registros da Karen travados', () => {
  it('o banco recusa mudar ou apagar conversa, atribuição e venda reconhecida', async () => {
    const mobile = randomMobile(); const order = await sell(await talk(mobile));
    const refused = (q: Promise<unknown>) => expect(q).rejects.toThrow();
    await refused(admin`update integrations.whatsapp_lead_signals set kind = 'WORKSHOP' where mobile_e164 = ${e164(mobile)}`.execute());
    await refused(admin`update integrations.whatsapp_lead_signals set opportunity_id = null where mobile_e164 = ${e164(mobile)}`.execute());
    await refused(admin`delete from integrations.whatsapp_lead_signals where mobile_e164 = ${e164(mobile)}`.execute());
    await refused(admin`delete from integrations.karen_sales where sale_id = ${order}`.execute());
    await refused(admin`update integrations.karen_sales set total_cents = 0 where sale_id = ${order}`.execute());
    expect(await counted(order)).toBe(1);
  });

  it('trocar o celular do cliente depois da venda não tira a venda', async () => {
    const id = await talk(randomMobile()); const order = await sell(id);
    await setMobile(id, randomMobile());
    expect(await counted(order)).toBe(1);
  });

  it('trocar o celular antes da venda também não: o cartão é do cliente', async () => {
    const id = await talk(randomMobile());
    await setMobile(id, randomMobile());
    expect(await counted(await sell(id))).toBe(1);
  });

  it('vender em outro cadastro com o mesmo celular conta', async () => {
    const mobile = randomMobile(); await talk(mobile);
    const other = await raw({ name: 'Cadastro repetido', mobile_e164: e164(mobile) });
    expect(await counted(await sell(other))).toBe(1);
  });

  it('uma venda pequena antes não queima a conversa: a grande também conta', async () => {
    const id = await talk(randomMobile());
    const small = await sell(id); const big = await sell(id);
    expect([await counted(small), await counted(big)]).toEqual([1, 1]);
  });

  it('venda cancelada não conta, e cliente sem conversa também não', async () => {
    const order = await sell(await talk(randomMobile()));
    await admin`update sales.orders set commercial_state = 'CANCELLED' where id = ${order}`;
    expect(await counted(order)).toBe(0);
    expect(await counted(await sell(await register(randomMobile())))).toBe(0);
  });
});
