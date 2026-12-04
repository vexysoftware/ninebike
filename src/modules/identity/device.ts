import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { ApiError } from '../../adapters/http/errors.js';
import type { Principal } from '../../adapters/http/auth.js';
import type { Db } from '../../adapters/persistence/db.js';

export type DeviceFactor = {
  id: string | null; public_key: string | null; counter: number | null;
  legacy_factor: boolean; legacy_allowed: boolean;
};

export function assertDeviceMode(p: Principal, factor: DeviceFactor, registration: boolean) {
  if (!registration) {
    if (!factor.id) throw new ApiError('NOT_FOUND', {}, 'Cadastre um dispositivo primeiro.');
    return;
  }
  if (factor.id) throw new ApiError('VERSION_CONFLICT', {}, 'Já existe um dispositivo cadastrado.');
  if (factor.legacy_factor && !p.mfaRecent) throw new ApiError('MFA_RECENCY_REQUIRED', { reason: 'existing_factor' });
  if (!p.passwordRecent && !p.mfaRecent) {
    throw new ApiError('MFA_RECENCY_REQUIRED', { reason: 'fresh_password' }, 'Confirme sua senha para cadastrar o dispositivo.');
  }
}

const rp = (origin: string) => ({ expectedOrigin: origin, expectedRPID: new URL(origin).hostname });

export function deviceOptions(origin: string, p: Principal, factor: DeviceFactor, registration: boolean, name: string) {
  const rpID = rp(origin).expectedRPID;
  if (!registration) return generateAuthenticationOptions({ rpID, allowCredentials: [{ id: factor.id! }], userVerification: 'required' });
  return generateRegistrationOptions({ rpID, rpName: 'Ninebike', userName: name,
    userID: new TextEncoder().encode(p.userId), attestationType: 'none',
    supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' } });
}

export async function verifyDevice(db: Db, origin: string, p: Principal, factor: DeviceFactor, registration: boolean,
  response: RegistrationResponseJSON | AuthenticationResponseJSON) {
  const options = { ...rp(origin), expectedChallenge: (challenge: string) =>
    db.query<boolean>('device_take_challenge', [p.userId, p.sessionId, registration, challenge]), requireUserVerification: true };
  try {
    if (registration) {
      const result = await verifyRegistrationResponse({ ...options, response: response as RegistrationResponseJSON });
      if (result.verified && result.registrationInfo) {
        const credential = result.registrationInfo.credential;
        return { id: credential.id, public_key: btoa(String.fromCharCode(...credential.publicKey)),
          counter: credential.counter, legacy_allowed: factor.legacy_factor && p.mfaRecent };
      }
    } else if (response.id === factor.id && factor.public_key && factor.counter !== null) {
      const result = await verifyAuthenticationResponse({ ...options, response: response as AuthenticationResponseJSON,
        credential: { id: factor.id, counter: factor.counter, publicKey: Uint8Array.from(atob(factor.public_key), c => c.charCodeAt(0)) } });
      if (result.verified) return { id: factor.id, counter: result.authenticationInfo.newCounter, previous_counter: factor.counter };
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }
  throw new ApiError('VALIDATION_FAILED', {}, 'O dispositivo não confirmou a solicitação. Tente novamente.');
}
