// Vercel Function (Node): /api/v1, /public/v1 e /agent/v1 chegam aqui por rewrite (vercel.json) com o caminho em __route.
import { createApp } from '../src/app.js';
import { buildDeps } from '../src/runtime.js';
import { runtimeEnv } from './_env.js';
import { waitUntil } from '@vercel/functions';
import { Db, createSql } from '../src/adapters/persistence/db.js';
import { deliverOutbox } from '../src/modules/integrations/webhooks.js';

export const config = { maxDuration: 30 };

async function handle(req: Request): Promise<Response> {
  const env = runtimeEnv(process.env);
  const conn = env.DATABASE_URL;
  if (!conn) return Response.json({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Banco não configurado.' }, { status: 503 });
  const url = new URL(req.url);
  const route = url.searchParams.get('__route');
  if (route) {
    if (!/^\/(api\/v1|public\/v1|agent\/v1)\//.test(route)) return new Response('Not found', { status: 404 });
    url.pathname = route;
    url.searchParams.delete('__route');
  }
  // Na Vercel o IP real vem em x-real-ip / x-forwarded-for; a app lê cf-connecting-ip (padronizado aqui, sobrescrevendo o do cliente).
  const headers = new Headers(req.headers);
  headers.delete('cf-connecting-ip');
  const ip = req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (ip) headers.set('cf-connecting-ip', ip);
  const init: RequestInit & { duplex: 'half' } = { method: req.method, headers, body: req.body, duplex: 'half' };
  const inner = new Request(url, init);
  const { deps, close } = buildDeps(env, conn);
  try {
    const response = await createApp(deps)(inner);
    // O plano Hobby roda cron diário. Comandos aceitos antecipam a entrega da fila.
    if (response.ok && req.method !== 'GET' && req.method !== 'HEAD' && !url.pathname.startsWith('/api/v1/auth/')) waitUntil(flushWebhooks(conn));
    return response;
  } finally {
    await close();
  }
}

async function flushWebhooks(conn: string) {
  const sql = createSql(conn);
  try { await deliverOutbox(new Db(sql), fetch, 10); } catch (e) { console.error('webhooks', (e as Error).name); } finally { await sql.end({ timeout: 5 }); }
}

export default { fetch: handle };
