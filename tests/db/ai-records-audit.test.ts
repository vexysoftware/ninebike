// Trilha dos registros da IA: autor, data/hora, antes/depois e campos alterados; permissões por perfil.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile, type TestUser } from '../support/harness';

let owner: TestUser, manager: TestUser, seller: TestUser;
beforeAll(async () => {
  owner = await makeUser('OWNER'); manager = await makeUser('MANAGER'); seller = await makeUser('SELLER');
  await admin`update crm.settings set default_lead_owner_id = ${seller.id}`;
});
afterAll(async () => { await admin`update crm.settings set default_lead_owner_id = null`; });
const lastAudit = async (type: string, id: string) =>
  (await admin`select actor_id, occurred_at, before_after from audit.audit_events where resource_type = ${type} and resource_id = ${id} order by occurred_at desc limit 1`)[0];

describe('acessos aos registros da IA', () => {
  it('gerência consulta e opera o financeiro, mas não administra integrações nem registros da IA', async () => {
    expect((await call('GET', '/api/v1/expenses', { user: manager })).status).toBe(200);
    expect((await call('POST', '/api/v1/admin/agent-clients', { user: manager, body: { name: 'x', scopes: ['leads.write'] } })).status).toBe(403);
    expect((await call('GET', '/api/v1/admin/webhooks', { user: manager })).status).toBe(403);
    expect((await call('GET', '/api/v1/admin/audit-events?resource_type=whatsapp_signal', { user: manager })).status).toBe(403);
    expect((await call('GET', '/api/v1/expenses', { user: seller })).status).toBe(200);
    for (const route of ['/api/v1/ai-charges', '/api/v1/reports/ai', '/api/v1/whatsapp-signals', '/api/v1/admin/webhooks', '/api/v1/admin/agent-clients']) {
      expect((await call('GET', route, { user: seller })).status).toBe(403);
    }
  });
});

describe('trilha de alterações', () => {
  it('conferência de cobrança da IA guarda antes, depois e campos alterados', async () => {
    const token = (await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Karen', scopes: ['payments.write'] } })).body.data.token;
    const ch = await call('POST', '/agent/v1/charges', { token, key: null, body: { event_id: crypto.randomUUID(), mobile_phone: randomMobile(), name: 'Teste', kind: 'PIX', provider: 'teste', amount_cents: '1000', description: 'Sinal' } });
    expect(ch.status).toBe(201);
    await call('POST', '/agent/v1/charges/status', { token, key: null, body: { id: ch.body.data.id, state: 'PAID_REPORTED' } });
    expect((await call('POST', `/api/v1/ai-charges/${ch.body.data.id}/review`, { user: manager, body: { expected_version: 2, confirmation: 'CONFIRMED' } })).status).toBe(403);
    expect((await call('POST', `/api/v1/ai-charges/${ch.body.data.id}/review`, { user: owner, body: { expected_version: 2, confirmation: 'REJECTED', note: 'não caiu' } })).status).toBe(200);
    const a = await lastAudit('ai_charge', ch.body.data.id);
    expect(a.actor_id).toBe(owner.id);
    expect(a.occurred_at).toBeTruthy();
    expect(a.before_after).toMatchObject({ before: { confirmation: 'PENDING' }, after: { confirmation: 'REJECTED', confirmation_note: 'não caiu' } });
    expect(a.before_after.changed).toEqual(['confirmation', 'confirmation_note']);
  });

  it('webhook desligado e chave revogada guardam o estado anterior', async () => {
    const w = await call('POST', '/api/v1/admin/webhooks', { user: owner, body: { name: 'n8n', url: 'https://n8n.exemplo.com/h', events: ['order.confirmed'] } });
    await call('POST', `/api/v1/admin/webhooks/${w.body.data.id}/active`, { user: owner, body: { active: false } });
    const aw = await lastAudit('webhook', w.body.data.id);
    expect(aw.before_after).toMatchObject({ before: { active: true }, after: { active: false }, changed: ['active'] });
    const k = await call('POST', '/api/v1/admin/agent-clients', { user: owner, body: { name: 'Antiga', scopes: ['leads.write'] } });
    await call('POST', `/api/v1/admin/agent-clients/${k.body.data.id}/revoke`, { user: owner });
    await call('POST', `/api/v1/admin/agent-clients/${k.body.data.id}/revoke`, { user: owner }); // repetir não gera outro registro
    const rows = await admin`select before_after from audit.audit_events where resource_type = 'agent_client' and resource_id = ${k.body.data.id} and action = 'agent_client.revoked'`;
    expect(rows).toHaveLength(1);
    expect(rows[0].before_after).toMatchObject({ before: { active: true, name: 'Antiga' }, after: { active: false }, changed: ['active'] });
  });
});
