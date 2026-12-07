// Diagnóstico sem segredos (Vercel e Cloudflare): projeto Supabase configurado e teste de conexão com o papel restrito.
import postgres from 'postgres';

const refOf = (s?: string) => (s ? (/([a-z0-9]{20})/.exec(s)?.[1] ?? null) : null);

export async function healthReport(e: Record<string, string | undefined>, conn: string | undefined, platform: string): Promise<Response> {
  const out: Record<string, unknown> = {
    platform,
    environment: e.ENVIRONMENT ?? e.VERCEL_ENV ?? null,
    commit: (e.VERCEL_GIT_COMMIT_SHA ?? e.WORKERS_CI_COMMIT_SHA ?? e.DEPLOY_ID ?? '').slice(0, 7) || null,
    branch: e.VERCEL_GIT_COMMIT_REF ?? e.WORKERS_CI_BRANCH ?? null,
    supabase_project_in_SUPABASE_URL: refOf(e.SUPABASE_URL ?? e.NEXT_PUBLIC_SUPABASE_URL),
    supabase_project_in_POSTGRES_URL: refOf(e.POSTGRES_URL ?? e.DATABASE_URL),
    has: {
      POSTGRES_URL: !!e.POSTGRES_URL, SUPABASE_URL: !!(e.SUPABASE_URL ?? e.NEXT_PUBLIC_SUPABASE_URL), SUPABASE_JWT_SECRET: !!e.SUPABASE_JWT_SECRET,
      SUPABASE_SERVICE_ROLE_KEY: !!e.SUPABASE_SERVICE_ROLE_KEY, NINEBIKE_API_DB_PASSWORD: !!e.NINEBIKE_API_DB_PASSWORD,
    },
  };
  out.same_project = out.supabase_project_in_SUPABASE_URL !== null && out.supabase_project_in_SUPABASE_URL === out.supabase_project_in_POSTGRES_URL;
  if (!conn) out.db = 'sem conexão configurada (falta POSTGRES_URL + NINEBIKE_API_DB_PASSWORD, ou DATABASE_URL)';
  else {
    const sql = postgres(conn, { max: 1, prepare: false, connect_timeout: 8, onnotice: () => {} });
    try {
      const [r] = await sql`select current_user as usr, api.health() as h`;
      out.db = 'ok'; out.connected_as = r.usr; out.app = r.h;
    } catch (err) {
      out.db = 'erro'; out.db_error_code = (err as { code?: string }).code ?? null; out.db_error = String((err as Error).message ?? '').slice(0, 160);
    } finally {
      await sql.end({ timeout: 3 });
    }
  }
  return new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}
