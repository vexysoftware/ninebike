// Variáveis na Vercel: aceita as da integração Supabase↔Vercel e deriva o que falta.
import { apiDatabaseUrl, type RuntimeEnv } from '../src/runtime.js';
export { apiDatabaseUrl };

export function runtimeEnv(e: NodeJS.ProcessEnv): RuntimeEnv {
  const environment = (e.ENVIRONMENT as RuntimeEnv['ENVIRONMENT']) ?? (e.VERCEL_ENV === 'production' ? 'production' : 'staging');
  const host = environment === 'production' ? 'https://app.ninebike.com.br'
    : e.APP_ORIGIN ?? (e.VERCEL_URL ? `https://${e.VERCEL_URL}` : 'http://localhost');
  return {
    ENVIRONMENT: environment,
    DEPLOY_ID: e.VERCEL_GIT_COMMIT_SHA?.slice(0, 12),
    APP_ORIGIN: host,
    SUPABASE_URL: e.SUPABASE_URL ?? e.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_PUBLIC_KEY: e.SUPABASE_ANON_KEY ?? e.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? e.VITE_SUPABASE_ANON_KEY,
    SUPABASE_JWT_SECRET: e.SUPABASE_JWT_SECRET,
    SUPABASE_JWT_ISSUER: e.SUPABASE_JWT_ISSUER,
    SUPABASE_SERVICE_ROLE_KEY: e.SUPABASE_SERVICE_ROLE_KEY,
    STORAGE_BUCKET: e.STORAGE_BUCKET,
    DATABASE_URL: apiDatabaseUrl(e),
    CORVO_API_KEY: e.CORVO_API_KEY,
    CORVO_COMPANY_ID: e.CORVO_COMPANY_ID,
    CORVO_MODE: e.VERCEL_ENV === 'preview' ? undefined : e.CORVO_MODE,
  };
}
