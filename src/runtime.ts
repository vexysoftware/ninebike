// Montagem das dependências a partir das variáveis de ambiente — comum ao Cloudflare Worker e à Vercel.
import type { AppDeps } from './app.js';
import { Db, createSql, type Sql } from './adapters/persistence/db.js';
import { SupabaseAuthAdmin, SupabaseStorage } from './adapters/providers/supabase.js';
import { makeDevLogin } from './dev/dev-login.js';
import { ApiError } from './adapters/http/errors.js';

import { corvoFromEnv } from './adapters/providers/corvo.js';

export type RuntimeEnv = {
  CORVO_API_KEY?: string;
  CORVO_COMPANY_ID?: string;
  CORVO_MODE?: string;
  ENVIRONMENT: 'local' | 'test' | 'staging' | 'production';
  DEPLOY_ID?: string;
  APP_ORIGIN: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLIC_KEY?: string;
  SUPABASE_JWT_ISSUER?: string;
  SUPABASE_JWT_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  STORAGE_BUCKET?: string;
  DATABASE_URL?: string;
  DEV_JWT_SECRET?: string;
  DEV_ADMIN_DATABASE_URL?: string;
};

export function buildDeps(env: RuntimeEnv, conn: string): { deps: AppDeps; close: () => Promise<void> } {
  const sql: Sql = createSql(conn);
  const local = env.ENVIRONMENT === 'local';
  const adminSql = local && env.DEV_ADMIN_DATABASE_URL ? createSql(env.DEV_ADMIN_DATABASE_URL) : null;
  const issuer = env.SUPABASE_JWT_ISSUER ?? (env.SUPABASE_URL ? `${env.SUPABASE_URL}/auth/v1` : 'ninebike-local');
  const publicKey = env.SUPABASE_PUBLIC_KEY;
  const authOrigin = env.SUPABASE_URL;
  const deps: AppDeps = {
    db: new Db(sql),
    corvo: corvoFromEnv(env),
    environment: env.ENVIRONMENT,
    deployId: env.DEPLOY_ID ?? null,
    appOrigin: env.APP_ORIGIN,
    auth: {
      issuer,
      audience: 'authenticated',
      jwksUrl: env.SUPABASE_URL ? `${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json` : undefined,
      hs256Secret: local ? env.DEV_JWT_SECRET : env.SUPABASE_JWT_SECRET,
    },
    storage: env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY ? new SupabaseStorage(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY) : null,
    storageBucket: env.STORAGE_BUCKET ?? 'ninebike-private',
    passwordSignIn: authOrigin && publicKey ? async (email, password) => {
      const response = await fetch(`${authOrigin}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: publicKey, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => { throw new ApiError('DEPENDENCY_UNAVAILABLE'); });
      if (response.status === 429) throw new ApiError('RATE_LIMITED');
      if (response.status >= 500) throw new ApiError('DEPENDENCY_UNAVAILABLE');
      if (!response.ok) return null;
      const { access_token, refresh_token } = await response.json() as { access_token?: string; refresh_token?: string };
      if (!access_token || !refresh_token) throw new ApiError('DEPENDENCY_UNAVAILABLE');
      return { access_token, refresh_token };
    } : undefined,
    authAdmin: env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? new SupabaseAuthAdmin(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
      : local && adminSql
        ? { inviteUser: async (email) => console.log(`[local] convite registrado para ${email}: entre com este e-mail em /app/entrar`) }
        : null,
    devLogin: adminSql && env.DEV_JWT_SECRET ? makeDevLogin(adminSql, env.DEV_JWT_SECRET, issuer) : undefined,
  };
  return { deps, close: async () => { await Promise.all([sql.end({ timeout: 5 }), adminSql?.end({ timeout: 5 })]); } };
}

/** Conexão do backend com o papel restrito ninebike_api pelo pooler do Supabase (transaction mode). */
export function apiDatabaseUrl(e: Record<string, string | undefined>): string | undefined {
  if (e.DATABASE_URL) return e.DATABASE_URL;
  const base = e.POSTGRES_URL; // postgres://postgres.<ref>:<senha>@aws-...pooler.supabase.com:6543/postgres
  const pw = e.NINEBIKE_API_DB_PASSWORD;
  if (!base || !pw) return undefined;
  const u = new URL(base);
  const ref = decodeURIComponent(u.username).split('.')[1];
  u.username = ref ? `ninebike_api.${ref}` : 'ninebike_api';
  u.password = encodeURIComponent(pw);
  u.searchParams.delete('supa');
  u.searchParams.set('sslmode', 'require');
  return u.toString();
}

