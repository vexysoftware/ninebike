import { expect, it } from 'vitest';
import { admin, call, makeUser, token } from '../support/harness';

const path = '/api/v1/device-confirmation';
const makeKey = (jwt: string) => call('POST', '/api/v1/admin/agent-clients', {
  token: jwt, body: { name: 'n8n de teste', scopes: ['leads.write'] },
});

it('cadastro exige proprietário e senha recente; pedir opções não confirma ação sensível', async () => {
  const owner = await makeUser('OWNER');
  const manager = await makeUser('MANAGER');
  const register = (jwt: string) => call('POST', `${path}/options`, { token: jwt, body: { mode: 'register' } });
  expect((await register(manager.token)).status).toBe(403);
  expect((await register(owner.tokenNoMfa)).body.details.reason).toBe('fresh_password');
  const stalePassword = await token(owner.id, false, { passwordAgeSeconds: 301 });
  expect((await register(stalePassword)).body.details.reason).toBe('fresh_password');
  const freshPassword = await token(owner.id, false, { passwordAgeSeconds: 10 });
  const options = await register(freshPassword);
  expect(options.status).toBe(200);
  expect(options.body.data.authenticatorSelection.userVerification).toBe('required');
  expect((await makeKey(freshPassword)).status).toBe(403);
  expect((await call('POST', `${path}/verify`, { token: freshPassword, body: { mode: 'register', response: { id: 'fake' } } })).status).toBe(422);
});

it('prova de dispositivo é da sessão e expira; código adicionado depois não contorna a confirmação', async () => {
  const owner = await makeUser('OWNER');
  const sessionId = crypto.randomUUID();
  const sessionToken = await token(owner.id, false, { sessionId });
  await admin`insert into identity.confirmation_devices (user_id, credential_id, public_key, counter, legacy_allowed)
    values (${owner.id}, ${crypto.randomUUID()}, 'AA', 0, false)`;
  await admin`insert into identity.device_confirmations (user_id, session_id, registration, expires_at, verified_at)
    values (${owner.id}, ${sessionId}, false, now(), now())`;
  expect((await makeKey(owner.tokenNoMfa)).status).toBe(403);
  expect((await makeKey(owner.token)).status).toBe(403);
  expect((await makeKey(sessionToken)).status).toBe(201);
  await admin`update identity.device_confirmations set verified_at = now() - interval '6 minutes' where user_id = ${owner.id}`;
  expect((await makeKey(sessionToken)).status).toBe(403);
});
