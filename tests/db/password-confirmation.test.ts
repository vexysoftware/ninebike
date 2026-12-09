import { expect, it, vi } from 'vitest';
import { admin, call, makeApp, makeUser, token } from '../support/harness';

it('confirma a senha do proprietário somente para a sessão autenticada e por cinco minutos', async () => {
  const owner = await makeUser('OWNER');
  const other = await makeUser('OWNER');
  const seller = await makeUser('SELLER');
  const sessionId = crypto.randomUUID();
  const ownerToken = await token(owner.id, false, { sessionId });
  const passwordSignIn = vi.fn(async (email: string, password: string) => {
    if (email !== owner.email || password === 'errada') return null;
    return { access_token: password === 'outra' ? other.tokenNoMfa : owner.tokenNoMfa, refresh_token: 'unused' };
  });
  const handler = makeApp({ passwordSignIn });
  const path = '/api/v1/auth/confirm-password';
  const confirm = (bearer: string, password: string) =>
    call('POST', path, { token: bearer, body: { password }, handler });
  const session = (bearer: string) => call('GET', '/api/v1/session', { token: bearer, handler });
  expect((await confirm(seller.tokenNoMfa, 'teste')).status).toBe(403);
  expect(passwordSignIn).not.toHaveBeenCalled();
  expect((await confirm(ownerToken, 'errada')).status).toBe(422);
  expect((await confirm(ownerToken, 'outra')).status).toBe(422);
  expect((await session(ownerToken)).body.data.mfa_recent).toBe(false);
  expect((await confirm(ownerToken, 'certa')).body.data).toEqual({ confirmed: true });
  expect((await session(ownerToken)).body.data.mfa_recent).toBe(true);
  expect((await session(owner.tokenNoMfa)).body.data.mfa_recent).toBe(false);
  await admin`update identity.password_confirmations set verified_at=now()-interval '6 minutes' where user_id=${owner.id}`;
  expect((await session(ownerToken)).body.data.mfa_recent).toBe(false);
  for (let attempt = 0; attempt < 7; attempt++) await confirm(ownerToken, 'errada');
  expect((await confirm(ownerToken, 'errada')).status).toBe(429);
});
