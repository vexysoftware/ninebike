// Visitas com horário confirmado pela Karen: compromisso na agenda e na ficha, sem duplicar, só com cliente único.
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, seller: TestUser, token: string;
beforeAll(async () => {
  owner = await makeUser('OWNER'); seller = await makeUser('SELLER');
  token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen', scopes: ['leads.write'] } })).body.data.token;
});
const e164 = (m: string) => `+55${m.replace(/\D/g, '')}`;
const inHours = (h: number) => new Date(Date.now() + h * 3600e3).toISOString();
const signal = (mobile_phone: string, extra: Record<string, unknown> = {}) => ({
  event_id: crypto.randomUUID(), mobile_phone, occurred_at: new Date(Date.now() - 5000).toISOString(),
  kind: 'VISIT_INTENT', name: 'Apelido', note: 'Vem testar a aro 29', ...extra,
});
const send = (body: unknown) => call('POST', '/agent/v1/lead-signals', { token, body });
async function customer(mobile: string, user = seller) {
  const r = await call('POST', '/api/v1/contacts', { user, body: { name: 'Cliente Karen', mobile_phone: mobile } });
  expect(r.status).toBe(201);
  return r.body.data.id as string;
}
const visitsOf = async (contact: string) => (await call('GET', `/api/v1/contacts/${contact}/whatsapp`, { user: owner })).body.data;

describe('visitas confirmadas pela Karen', () => {
  it('horário confirmado vira compromisso na agenda e na ficha; reenvio não duplica', async () => {
    const m = randomMobile(); const id = await customer(m);
    const at = inHours(26); const ev = signal(m, { scheduled_at: at });
    expect((await send(ev)).status).toBe(201);
    expect((await send(ev)).status).toBe(200); // mesmo evento de novo
    // Outro evento com o mesmo horário (Karen reconfirmou): continua um compromisso só.
    expect((await send({ ...ev, event_id: crypto.randomUUID() })).status).toBe(201);
    const w = await visitsOf(id);
    expect(w.visits).toHaveLength(1);
    expect(w.visits[0]).toMatchObject({ state: 'SCHEDULED', source: 'whatsapp_ai', from_karen: true, scheduled_at: expect.any(String) });
    expect(Date.parse(w.visits[0].scheduled_at)).toBe(Date.parse(at));
    const agenda = (await call('GET', `/api/v1/visits?from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10)}`, { user: seller })).body.data;
    expect(agenda.filter((v: any) => v.contact_id === id)).toHaveLength(1);
    expect(w.history).toHaveLength(2); // o reenvio do mesmo evento não gera outro registro
  });

  it('intenção sem horário fica só no histórico', async () => {
    const m = randomMobile(); const id = await customer(m);
    await send(signal(m));
    await send(signal(m, { kind: 'PURCHASE_INTENT' }));
    const w = await visitsOf(id);
    expect(w.visits).toHaveLength(0);
    expect(w.history.map((h: any) => h.kind).sort()).toEqual(['PURCHASE_INTENT', 'VISIT_INTENT']);
  });

  it('número compartilhado não vincula; cliente cadastrado depois recebe o compromisso', async () => {
    const shared = randomMobile();
    const a = await customer(shared); await customer(shared, owner);
    await send(signal(shared, { scheduled_at: inHours(30) }));
    const wa = await visitsOf(a);
    expect(wa.shared_number).toBe(true);
    expect(wa.visits).toHaveLength(0);
    const [{ n }] = await admin`select count(*)::int n from crm.visits v join crm.contacts c on c.id = v.contact_id where c.mobile_e164 = ${e164(shared)}`;
    expect(n).toBe(0);

    const later = randomMobile();
    await send(signal(later, { scheduled_at: inHours(50) }));
    const id = await customer(later);
    expect((await visitsOf(id)).visits).toHaveLength(1);
  });

  it('proprietário remarca o sinal: compromisso acompanha; troca para compra cancela', async () => {
    const m = randomMobile(); const id = await customer(m);
    await send(signal(m, { scheduled_at: inHours(40) }));
    const [s] = await admin`select id, version from integrations.whatsapp_lead_signals where mobile_e164 = ${e164(m)}`;
    const newAt = inHours(44);
    await admin`update integrations.whatsapp_lead_signals set scheduled_at = ${newAt} where id = ${s.id}`;
    let w = await visitsOf(id);
    expect(Date.parse(w.visits[0].scheduled_at)).toBe(Date.parse(newAt));
    await admin`update integrations.whatsapp_lead_signals set kind = 'PURCHASE_INTENT', scheduled_at = null where id = ${s.id}`;
    w = await visitsOf(id);
    expect(w.visits[0].state).toBe('CANCELLED');
  });

  it('vendedor abre o contato da loja, com histórico da Karen restrito', async () => {
    const m = randomMobile(); const id = await customer(m, owner);
    const other = await makeUser('SELLER');
    expect((await call('GET', `/api/v1/contacts/${id}`, { user: other })).status).toBe(200);
    expect((await call('GET', `/api/v1/contacts/${id}/whatsapp`, { user: other })).status).toBe(403);
  });
});
