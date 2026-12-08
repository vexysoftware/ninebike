import { expect, it } from 'vitest';
import { admin, call, makeUser, randomMobile } from '../support/harness';

it('inativa e reativa um cliente, preservando a ficha, o vínculo e o histórico', async () => {
  const manager = await makeUser('MANAGER');
  const seller = await makeUser('SELLER');
  const created = await call('POST', '/api/v1/contacts', { user: seller, body: {
    name: 'Cliente de inativação QA', mobile_phone: randomMobile(),
  } });
  expect(created.status).toBe(201);
  const id = created.body.data.id;
  const path = `/api/v1/contacts/${id}`;
  const write = (status: string, expected_version: number, user = manager) => call('POST', `${path}/status`, {
    user, body: { status, expected_version, reason: 'Conferência de cadastro' },
  });
  expect((await write('inactive', 1, seller)).status).toBe(403);
  expect((await write('inactive', 1)).body.data).toMatchObject({ id, version: 2, status: 'inactive' });
  expect((await write('active', 1)).status).toBe(409);
  const find = (status = '') => call('GET', `/api/v1/contacts?q=inativa%C3%A7%C3%A3o&role=CUSTOMER${status ? '&status=' + status : ''}`, { user: manager });
  expect((await find()).body.data).toHaveLength(0);
  expect((await find('inactive')).body.data).toMatchObject([{ id, status: 'inactive', roles: ['CUSTOMER'] }]);
  expect((await call('GET', path, { user: seller })).body.data).toMatchObject({ id, status: 'inactive' });
  const opportunity = await call('POST', '/api/v1/opportunities', { user: manager, body: { contact_id: id } });
  expect(opportunity.body.details.reason).toBe('inactive_contact');
  expect((await write('active', 2)).body.data).toMatchObject({ status: 'active', version: 3 });
  expect((await find()).body.data).toMatchObject([{ id }]);
  expect(await admin`select 1 from audit.audit_events where resource_id = ${id} and action = 'contact.status_changed'`).toHaveLength(2);
});

it('aplica a mesma situação no diretório de fornecedores', async () => {
  const owner = await makeUser('OWNER');
  const created = await call('POST', '/api/v1/suppliers', { user: owner, body: {
    name: 'Fornecedor de status QA', person_type: 'PJ',
  } });
  expect(created.status).toBe(201);
  const id = created.body.data.id;
  const status = await call('POST', `/api/v1/contacts/${id}/status`, { user: owner, body: {
    status: 'inactive', expected_version: 1, reason: 'Fornecedor descontinuado',
  } });
  expect(status.status).toBe(200);
  const list = await call('GET', '/api/v1/contacts?role=SUPPLIER&status=inactive&q=Fornecedor%20de%20status', { user: owner });
  expect(list.body.data).toMatchObject([{ id, status: 'inactive', roles: ['SUPPLIER'] }]);
});
