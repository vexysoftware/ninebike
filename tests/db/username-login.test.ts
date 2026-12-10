import { expect, it, vi } from 'vitest';
import { admin, call, makeApp, makeUser } from '../support/harness';

it('reserva o nome de usuário no convite e autentica sem devolver o e-mail', async () => {
  const owner = await makeUser('OWNER');
  const seller = await makeUser('SELLER');
  const username = 'qa-' + crypto.randomUUID().slice(0, 8);
  const email = username + '@example.test';
  const invite = { email, name: 'Balcão QA', username: username.toUpperCase(), profile: 'SELLER' };
  const invited = vi.fn();
  const provider = vi.fn(async (target: string, password: string) =>
    target === email && password === 'senha qa' ? { access_token: 'access', refresh_token: 'refresh' } : null);
  const handler = makeApp({ passwordSignIn: provider, authAdmin: { inviteUser: invited } });
  const path = '/api/v1/admin/invitations';
  expect((await call('POST', path, { user: seller, body: invite, handler })).status).toBe(403);
  expect((await call('POST', path, { user: owner, body: invite, handler })).status).toBe(201);
  expect(invited).toHaveBeenCalledTimes(1);
  expect((await call('POST', path, { user: owner, body: { ...invite, email: 'second-' + email }, handler })).status).toBe(422);
  const [{ id }] = await admin`insert into auth.users (email) values (${email}) returning id`;
  const [profile] = await admin`select p.username, r.role from identity.profiles p join identity.user_roles r on r.user_id = p.id where p.id = ${id}`;
  expect(profile).toMatchObject({ username, role: 'SELLER' });
  const login = (name: string, password: string) =>
    call('POST', '/api/v1/auth/username', { handler, body: { username: name, password } });
  const ok = await login(username.toUpperCase(), 'senha qa');
  expect(ok.body.data).toEqual({ access_token: 'access', refresh_token: 'refresh' });
  expect(ok.headers.get('cache-control')).toBe('no-store');
  expect((await login(username, 'errada')).status).toBe(401);
  expect((await login(username + '-ausente', 'errada')).status).toBe(401);
  await admin`update identity.profiles set active = false where id = ${id}`;
  expect((await login(username, 'senha qa')).status).toBe(401);
});

it('cria a vendedora por usuário e vincula o e-mail ao mesmo perfil', async () => {
  const owner = await makeUser('OWNER');
  const seller = await makeUser('SELLER');
  const username = 'qa-' + crypto.randomUUID().slice(0, 8);
  const name = 'Caixa QA';
  const email = username + '@example.test';
  const attachEmail = vi.fn(async (id: string, nextEmail: string) => {
    await admin`update auth.users set email = ${nextEmail} where id = ${id}`;
  });
  const createPasswordUser = vi.fn(async (authEmail: string) => {
    await admin`insert into auth.users (email) values (${authEmail})`;
  });
  const handler = makeApp({ authAdmin: { inviteUser: vi.fn(), createPasswordUser, attachEmail } });
  const payload = { name, username, password: 'senha qa grande' };
  const path = '/api/v1/admin/seller-accounts';
  expect((await call('POST', path, { user: seller, body: payload, handler })).status).toBe(403);
  expect((await call('POST', path, { token: owner.tokenNoMfa, body: payload, handler })).status).toBe(403);
  const key = crypto.randomUUID();
  expect((await call('POST', path, { user: owner, body: payload, handler, key })).status).toBe(201);
  expect((await call('POST', path, { user: owner, body: payload, handler, key })).status).toBe(201);
  expect(createPasswordUser).toHaveBeenCalledTimes(1);
  const [{ id }] = await admin`select id from identity.profiles where username = ${username}`;
  const endpoint = `/api/v1/admin/users/${id}/email`;
  expect((await call('PATCH', endpoint, { user: seller, body: { email }, handler })).status).toBe(403);
  expect((await call('PATCH', endpoint, { user: owner, body: { email }, handler })).status).toBe(200);
  expect((await call('PATCH', endpoint, { user: owner, body: { email }, handler })).status).toBe(200);
  expect(attachEmail).toHaveBeenCalledTimes(1);
  const [profile] = await admin`select username, email from identity.profiles where id = ${id}`;
  expect(profile).toMatchObject({ username, email });
  const managerName = 'qa-' + crypto.randomUUID().slice(0, 8);
  const managerEmail = managerName + '@example.test';
  const managerPayload = { name: 'Gerente QA', username: managerName, email: managerEmail, profile: 'MANAGER', password: 'senha teste segura' };
  createPasswordUser.mockRejectedValueOnce(new Error('Interrupção simulada no provedor'));
  expect((await call('POST', path, { user: owner, body: managerPayload, handler })).status).toBe(500);
  expect((await call('POST', path, { user: owner, body: managerPayload, handler })).status).toBe(201);
  const [manager] = await admin`select p.email, r.role from identity.profiles p
    join identity.user_roles r on r.user_id=p.id where p.username=${managerName}`;
  expect(manager).toMatchObject({ email: managerEmail, role: 'MANAGER' });
});
