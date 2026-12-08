// Diagnóstico público de disponibilidade e versão, compartilhado pela Vercel e pelo Cloudflare.
import postgres from 'postgres';

type MigrationStatus = { migrations: number; last_migration: string | null };

export async function healthReport(e: Record<string, string | undefined>, conn: string | undefined, platform: string): Promise<Response> {
  const out: Record<string, unknown> = {
    platform,
    environment: e.ENVIRONMENT ?? e.VERCEL_ENV ?? null,
    commit: (e.VERCEL_GIT_COMMIT_SHA ?? e.WORKERS_CI_COMMIT_SHA ?? e.DEPLOY_ID ?? '').slice(0, 7) || null,
    branch: e.VERCEL_GIT_COMMIT_REF ?? e.WORKERS_CI_BRANCH ?? null,
    db: 'unavailable',
  };
  if (conn) {
    let sql: ReturnType<typeof postgres> | undefined;
    try {
      sql = postgres(conn, { max: 1, prepare: false, connect_timeout: 8, onnotice: () => {} });
      const [r] = await sql<{ h: MigrationStatus }[]>`select api.health() as h`;
      out.app = { migrations: r.h.migrations, last_migration: r.h.last_migration };
      out.db = 'ok';
    } catch (err) {
      console.error('health db', (err as { code?: string }).code ?? 'unknown');
    } finally {
      await sql?.end({ timeout: 3 });
    }
  }
  return Response.json(out, { status: out.db === 'ok' ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
