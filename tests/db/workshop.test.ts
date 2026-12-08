import { describe, expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile } from '../support/harness';

describe('ordens de serviço', () => {
  it('registra orçamento, protege o cliente e conclui sem lançar venda ou comissão', async () => {
    const seller = await makeUser('SELLER');
    const outsider = await makeUser('SELLER');
    const manager = await makeUser('MANAGER');
    const contact = await call('POST', '/api/v1/contacts', { user: seller, body: { name: 'Cliente da oficina', mobile_phone: randomMobile() } });
    const path = '/api/v1/workshop-orders';
    const key = crypto.randomUUID();
    const fields = { equipment: 'Bicicleta aro 29', serial_number: 'SERIE-OF-01', problem: 'Freio dianteiro sem pressão',
      intake_notes: 'Recebida com carregador', technician: 'Equipe de bancada', received_on: '2026-12-08', due_on: '2026-12-10',
      items: [{ kind: 'PART', description: 'Pastilhas', quantity: 2, unit_price_cents: '4000' },
        { kind: 'LABOR', description: 'Mão de obra', quantity: 1, unit_price_cents: '9000' }], discount_cents: '1000' };
    const body = { ...fields, contact_id: contact.body.data.id, state: 'QUOTE' };
    expect((await call('POST', path, { user: outsider, body })).status).toBe(404);
    expect((await call('POST', path, { user: seller, body: { ...body, due_on: '2026-12-07' } })).status).toBe(422);
    expect((await call('POST', path, { user: seller, body: { ...body, discount_cents: '17001' } })).status).toBe(422);
    const created = await call('POST', path, { user: seller, body, key });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id, number } = created.body.data;
    expect((await call('POST', path, { user: seller, body, key })).body.data.id).toBe(id);
    expect((await call('GET', `${path}/${id}`, { user: outsider })).status).toBe(404);
    expect((await call('GET', `${path}?q=SERIE-OF&state=QUOTE`, { user: outsider })).body.data).toHaveLength(0);
    const page = await call('GET', `${path}?q=SERIE-OF&state=QUOTE`, { user: manager });
    expect(page.body.data).toContainEqual(expect.objectContaining({ id, number, customer_name: 'Cliente da oficina',
      parts_cents: '8000', labor_cents: '9000', total_cents: '16000' }));

    const update = await call('PATCH', `${path}/${id}`, { user: manager, body: { ...fields, technician: 'Mecânico QA', expected_version: 1 } });
    expect(update.status).toBe(200);
    expect((await call('PATCH', `${path}/${id}`, { user: seller, body: { ...fields, expected_version: 1 } })).status).toBe(409);
    const status = (state: string, expected_version: number, reason?: string) => call('POST', `${path}/${id}/state`, {
      user: manager, body: { state, expected_version, ...(reason && { reason }) },
    });
    expect((await status('COMPLETED', 2)).status).toBe(422);
    expect((await status('CANCELLED', 2)).status).toBe(422);
    expect((await status('OPEN', 2)).status).toBe(200);
    expect((await status('IN_PROGRESS', 3)).status).toBe(200);
    expect((await status('COMPLETED', 4)).status).toBe(200);
    const closed = (await call('GET', `${path}/${id}`, { user: seller })).body.data;
    expect(closed).toMatchObject({ state: 'COMPLETED', technician: 'Mecânico QA', version: 5, completed_at: expect.any(String) });
    expect((await status('CANCELLED', 5, 'Teste')).status).toBe(422);
    expect(await admin`select 1 from sales.orders where contact_id = ${contact.body.data.id}`).toHaveLength(0);
    expect(await admin`select 1 from integrations.ai_attributions where contact_id = ${contact.body.data.id}`).toHaveLength(0);
    expect(await admin`select 1 from audit.audit_events where resource_id = ${id} and action = 'workshop.state_changed'`).toHaveLength(3);

    const second = await call('POST', path, { user: seller, body, key: crypto.randomUUID() });
    expect(second.status).toBe(201);
    const cancellation = await call('POST', `${path}/${second.body.data.id}/state`, {
      user: manager, body: { state: 'CANCELLED', expected_version: 1, reason: 'Cliente desistiu' },
    });
    expect(cancellation.status).toBe(200);
    expect((await call('GET', `${path}/${second.body.data.id}`, { user: seller })).body.data)
      .toMatchObject({ state: 'CANCELLED', cancellation_reason: 'Cliente desistiu', completed_at: null });
  });
});
