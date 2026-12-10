// Apagar ordem de serviço: exclusão lógica auditada, só para ordens elegíveis.
import { describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile } from '../support/harness';

const path = '/api/v1/workshop-orders';
const fields = { equipment: 'Bike aro 29', problem: 'Revisão', received_on: '2026-12-10',
  items: [{ kind: 'LABOR', description: 'Mão de obra', quantity: 1, unit_price_cents: '5000' }], discount_cents: '0' };

describe('apagar ordem de serviço', () => {
  it('apaga orçamento com auditoria; some da lista e da ficha; não pode mais ser alterada', async () => {
    const seller = await makeUser('SELLER'); const other = await makeUser('SELLER'); const manager = await makeUser('MANAGER');
    const contact = (await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Oficina Apagar', mobile_phone: randomMobile() } })).body.data.id;
    const o = (await call('POST', path, { user: seller, body: { ...fields, contact_id: contact, state: 'QUOTE' } })).body.data;
    expect((await call('GET', `${path}/${o.id}`, { user: seller })).body.data.delete_block).toBeNull();
    // A equipe vê todas as ordens, mas o vendedor só apaga a que ele criou.
    expect((await call('POST', `${path}/${o.id}/delete`, { user: other, body: { expected_version: 1 } })).status).toBe(403);
    expect((await call('POST', `${path}/${o.id}/delete`, { user: seller, body: { expected_version: 9 } })).status).toBe(409);
    const del = await call('POST', `${path}/${o.id}/delete`, { user: seller, body: { expected_version: 1, reason: 'Lançada em duplicidade' } });
    expect(del.status).toBe(200);
    expect((await call('GET', `${path}/${o.id}`, { user: manager })).status).toBe(404);
    expect((await call('GET', `${path}?contact_id=${contact}`, { user: manager })).body.data).toHaveLength(0);
    expect((await call('PATCH', `${path}/${o.id}`, { user: manager, body: { ...fields, expected_version: 2 } })).status).toBe(404);
    const [a] = await admin`select actor_id, before_after from audit.audit_events where resource_type = 'workshop_order' and resource_id = ${o.id} and action = 'workshop.deleted'`;
    expect(a.actor_id).toBe(seller.id);
    expect(a.before_after).toMatchObject({ after: { deleted: true, reason: 'Lançada em duplicidade' }, changed: expect.arrayContaining(['deleted']) });
    const [row] = await admin`select deleted_at, deleted_by from crm.workshop_orders where id = ${o.id}`;
    expect(row.deleted_by).toBe(seller.id); // registro preservado
  });

  it('em andamento, finalizada e importada do Olist não podem ser apagadas; vendedor não apaga a de outra pessoa', async () => {
    const seller = await makeUser('SELLER'); const manager = await makeUser('MANAGER');
    const contact = (await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Oficina Preservar', mobile_phone: randomMobile() } })).body.data.id;
    const o = (await call('POST', path, { user: manager, body: { ...fields, contact_id: contact, state: 'OPEN' } })).body.data;
    expect((await call('GET', `${path}/${o.id}`, { user: seller })).body.data.delete_block).toBe('not_creator');
    expect((await call('POST', `${path}/${o.id}/delete`, { user: seller, body: { expected_version: 1 } })).status).toBe(403);
    await call('POST', `${path}/${o.id}/state`, { user: manager, body: { state: 'IN_PROGRESS', expected_version: 1 } });
    const r = await call('POST', `${path}/${o.id}/delete`, { user: manager, body: { expected_version: 2 } });
    expect(r.status).toBe(422);
    expect(r.body.details.reason).toBe('workshop_delete_in_progress');
    await call('POST', `${path}/${o.id}/state`, { user: manager, body: { state: 'COMPLETED', expected_version: 2 } });
    expect((await call('POST', `${path}/${o.id}/delete`, { user: manager, body: { expected_version: 3 } })).body.details.reason).toBe('workshop_delete_completed');
    const imp = (await call('POST', path, { user: manager, body: { ...fields, contact_id: contact, state: 'QUOTE' } })).body.data;
    await admin`update crm.workshop_orders set olist_id = ${String(Date.now())} where id = ${imp.id}`;
    expect((await call('POST', `${path}/${imp.id}/delete`, { user: manager, body: { expected_version: 1 } })).body.details.reason).toBe('workshop_delete_imported_history');
  });
});
