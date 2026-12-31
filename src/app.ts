// Composição HTTP /api/v1 (e captura pública). Sem dependência do runtime: recebe as portas prontas.
import { ApiError, fieldError } from './adapters/http/errors.js';
import { authenticate, type AuthConfig, type Principal } from './adapters/http/auth.js';
import { Db, type CommandCtx } from './adapters/persistence/db.js';
import { sniffImage, type AuthAdmin, type FileStorage } from './adapters/providers/supabase.js';
import * as S from './adapters/http/schemas.js';
import { date, isUuid, type Parser } from './adapters/http/validate.js';
import { isSafeWebhookUrl } from './modules/integrations/webhooks.js';
import { normalizeBrMobile, normalizeCnpj, normalizeEmail } from './modules/crm/contact-rules.js';

import type { Corvo, Invoice } from './adapters/providers/corvo.js';

export type AppDeps = {
  corvo?: Corvo;
  db: Db;
  auth: AuthConfig;
  environment: 'local' | 'test' | 'staging' | 'production';
  deployId: string | null;
  storage: FileStorage | null;
  storageBucket: string;
  authAdmin: AuthAdmin | null;
  appOrigin: string;
  devLogin?: (email: string) => Promise<{ access_token: string } | null>;
  passwordSignIn?: (email: string, password: string) => Promise<{ access_token: string; refresh_token: string } | null>;
};

type Ctx = { req: Request; url: URL; params: Record<string, string>; requestId: string; deps: AppDeps };
type Handler = (c: Ctx) => Promise<Response>;
type Route = { method: string; pattern: RegExp; keys: string[]; handler: Handler };

const routes: Route[] = [];
function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(
    '^' + path.replace(/\{(\w+)\}/g, (_, k) => (keys.push(k), '([0-9a-fA-F-]{36})')) + '$',
  );
  routes.push({ method, pattern, keys, handler });
}

// ---------------------------------------------------------------- utilidades
const SENSITIVE_HEADERS = { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' };

function json(c: Ctx, status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...SENSITIVE_HEADERS, 'x-request-id': c.requestId, ...extra } });
}
const ok = (c: Ctx, data: unknown, status = 200) => json(c, status, { data, request_id: c.requestId });

const MAX_JSON_BYTES = 256 * 1024;

async function readJson(req: Request): Promise<unknown> {
  const ct = req.headers.get('content-type') ?? '';
  if (!ct.includes('application/json')) throw new ApiError('BAD_REQUEST', { reason: 'content_type_json_required' });
  const reader = req.body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > MAX_JSON_BYTES) {
          void reader.cancel().catch(() => {});
          throw new ApiError('VALIDATION_FAILED', { reason: 'payload_too_large' });
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('BAD_REQUEST', { reason: 'invalid_json' });
  }
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export async function sha256Hex(s: string | Uint8Array): Promise<string> {
  const data = typeof s === 'string' ? new TextEncoder().encode(s) : s;
  const h = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const principals = new WeakMap<Request, Principal>();
async function principal(c: Ctx): Promise<Principal> {
  let p = principals.get(c.req);
  if (!p) {
    p = await authenticate(c.req, c.deps.auth);
    // Limite geral por usuário (600 req/min): contém abuso de token vazado e scripts descontrolados.
    if (!(await c.deps.db.query<boolean>('rate_hit', [p.userId]))) throw new ApiError('RATE_LIMITED');
    principals.set(c.req, p);
  }
  return p;
}

async function recentConfirmation(c: Ctx, p: Principal) {
  if (p.mfaRecent) return true;
  return !!p.sessionId && isUuid(p.sessionId) &&
    await c.deps.db.query<boolean>('password_confirmation_recent', [p.userId, p.sessionId]);
}

/** Executa comando autenticado e idempotente: Idempotency-Key UUID obrigatório, hash do comando validado. */
async function command(c: Ctx, name: string, fn: string, args: unknown[], status = 200, transform?: (b: unknown) => unknown) {
  const p = await principal(c);
  const key = c.req.headers.get('idempotency-key');
  if (!key || !isUuid(key)) throw fieldError('Idempotency-Key', 'required_uuid_header');
  const requestHash = await sha256Hex(canonical({ path: c.url.pathname, args }));
  const ctx: CommandCtx = { actor_id: p.userId, request_id: c.requestId, mfa_recent: await recentConfirmation(c, p), deploy_id: c.deps.deployId };
  const r = await c.deps.db.command({ ctx, command: name, key: key.toLowerCase(), requestHash, fn, args, successStatus: status });
  const body = transform ? transform(r.body) : r.body;
  return json(c, r.status, { data: body, request_id: c.requestId }, r.replayed ? { 'idempotent-replayed': 'true' } : {});
}

async function q<T = unknown>(c: Ctx, fn: string, args: unknown[] = []): Promise<T> {
  const p = await principal(c);
  return c.deps.db.query<T>(fn, [p.userId, ...args]);
}

async function body<T>(c: Ctx, parser: Parser<T> | ((b: unknown) => T)): Promise<T> {
  const raw = await readJson(c.req);
  return (parser as (v: unknown, path: string) => T)(raw, '');
}

// Cursor opaco: posição + hash dos filtros. Filtro diferente com o mesmo cursor → 400 CURSOR_STALE.
async function encodeCursor(pos: unknown[], filters: unknown) {
  const f = (await sha256Hex(canonical(filters))).slice(0, 16);
  const json = JSON.stringify({ p: pos, f }).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return btoa(json).replace(/=+$/, '');
}
async function decodeCursor(raw: string | null, filters: unknown): Promise<unknown[] | null> {
  if (!raw) return null;
  try {
    const { p, f } = JSON.parse(atob(raw));
    if (f !== (await sha256Hex(canonical(filters))).slice(0, 16)) throw 0;
    if (!Array.isArray(p)) throw 0;
    return p;
  } catch {
    throw new ApiError('CURSOR_STALE');
  }
}
function limitParam(url: URL) {
  const raw = url.searchParams.get('limit');
  if (raw === null) return 50;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new ApiError('BAD_REQUEST', { field: 'limit', reason: 'between_1_and_100' });
  return n;
}
function uuidParam(url: URL, name: string) {
  const v = url.searchParams.get(name);
  if (v === null || v === '') return undefined;
  if (!isUuid(v)) throw new ApiError('BAD_REQUEST', { field: name, reason: 'invalid_uuid' });
  return v;
}
const page = (c: Ctx, data: unknown[], next: string | null) =>
  json(c, 200, { data, page: { next_cursor: next, has_more: next !== null }, request_id: c.requestId });

// ---------------------------------------------------------------- sessão e administração
route('GET', '/api/v1/session', async (c) => {
  const session = await q<object>(c, 'session');
  return ok(c, { ...session, mfa_recent: await recentConfirmation(c, await principal(c)) });
});

route('PATCH', '/api/v1/profile', async (c) => {
  const p = await body(c, S.profileUpdate);
  if (!p.name.trim()) throw fieldError('name', 'required');
  if (p.avatar) {
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(p.avatar), (ch) => ch.charCodeAt(0)); }
    catch { throw fieldError('avatar', 'invalid_image'); }
    if (bytes.length > 131072 || sniffImage(bytes) !== 'image/webp') throw fieldError('avatar', 'invalid_image');
  }
  return command(c, 'profile.update', 'profile_update', [p]);
});

route('POST', '/api/v1/auth/confirm-password', async (c) => {
  const p = await principal(c);
  if (!p.sessionId || !isUuid(p.sessionId)) throw new ApiError('AUTH_REQUIRED');
  const password = await body(c, S.confirmPassword);
  if (!c.deps.passwordSignIn) throw new ApiError('CAPABILITY_UNAVAILABLE');
  const { email, limited } = await c.deps.db.query<{ email?: string; limited?: boolean }>('password_confirmation_target', [p.userId, p.verifiedSecondFactor]);
  if (limited) throw new ApiError('RATE_LIMITED');
  if (!email) throw new ApiError('AUTH_REQUIRED');
  const session = await c.deps.passwordSignIn(email, password);
  if (!session) throw fieldError('password', 'incorrect_password');
  const verified = await authenticate(new Request(c.req.url, {
    headers: { authorization: 'Bearer ' + session.access_token },
  }), c.deps.auth);
  if (verified.userId !== p.userId) throw fieldError('password', 'incorrect_password');
  await c.deps.db.query('password_confirmation_record', [p.userId, p.sessionId, c.requestId]);
  return ok(c, { confirmed: true });
});

route('GET', '/api/v1/followups', async (c) => {
  const d = Number(c.url.searchParams.get('days') ?? 3);
  return ok(c, await q(c, 'followups', [Number.isInteger(d) && d > 0 && d < 365 ? d : 3]));
});
route('GET', '/api/v1/dashboard', async (c) => ok(c, await q(c, 'dashboard')));

route('POST', '/api/v1/auth/username', async (c) => {
  const { username, password } = await body(c, S.usernameSignIn);
  if (!c.deps.passwordSignIn) throw new ApiError('CAPABILITY_UNAVAILABLE');
  const ip = c.req.headers.get('cf-connecting-ip') ?? 'unknown';
  const hash = await sha256Hex(`login:${ip}`);
  const rateKey = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const { email, limited } = await c.deps.db.query<{ email?: string; limited?: boolean }>('login_email', [username, rateKey]);
  if (limited) throw new ApiError('RATE_LIMITED');
  const session = await c.deps.passwordSignIn(email || 'invalid-login@example.invalid', password);
  if (!email || !session) throw new ApiError('AUTH_REQUIRED');
  return ok(c, session);
});

route('GET', '/api/v1/admin/users', async (c) => ok(c, await q(c, 'admin_list_users')));

route('POST', '/api/v1/admin/invitations', async (c) => {
  const p = await body(c, S.invitationCreate);
  const email = normalizeEmail(p.email);
  if (email.endsWith('@accounts.invalid')) throw fieldError('email', 'invalid_value');
  if (!c.deps.authAdmin) throw new ApiError('CAPABILITY_UNAVAILABLE', { reason: 'auth_admin_not_configured' });
  const res = await command(c, 'admin.invitation.create', 'admin_create_invitation', [{ ...p, email }], 201);
  if (res.status === 201 && !res.headers.get('idempotent-replayed')) {
    try {
      await c.deps.authAdmin.inviteUser(email, p.name, new URL('/app/entrar', c.deps.appOrigin).href);
    } catch {
      // Convite gravado; envio do e-mail falhou. A pessoa pode reenviar sem duplicar o convite.
      return json(c, 503, { code: 'DEPENDENCY_UNAVAILABLE', message: 'Convite registrado, mas o e-mail não foi enviado. Tente reenviar.',
        details: { invitation_recorded: true }, request_id: c.requestId });
    }
  }
  return res;
});

route('PATCH', '/api/v1/admin/users/{id}/access', async (c) =>
  command(c, 'admin.access.update', 'admin_update_access', [c.params.id, await body(c, S.accessPatch)]));

route('POST', '/api/v1/admin/seller-accounts', async (c) => {
  const { name, username, password, profile = 'SELLER', email: rawEmail } = await body(c, S.staffPasswordAccount);
  if (new TextEncoder().encode(password).length > 72) throw fieldError('password', 'too_long');
  const admin = c.deps.authAdmin;
  if (!admin?.createPasswordUser) throw new ApiError('CAPABILITY_UNAVAILABLE');
  const email = rawEmail ? normalizeEmail(rawEmail) : `${username}@accounts.invalid`;
  if (rawEmail && email.endsWith('@accounts.invalid')) throw fieldError('email', 'invalid_value');
  const reservation = await command(c, 'admin.seller.reserve', 'admin_create_invitation',
    [{ name, username, email, profile, password_account: true }], 201);
  if (reservation.headers.get('idempotent-replayed')) {
    const p = await principal(c);
    const { users } = await c.deps.db.query<{ users: Array<{ email: string }> }>('admin_list_users', [p.userId]);
    if (users.some((user) => user.email === email)) return reservation;
  }
  await admin.createPasswordUser(email, password);
  return reservation;
});

route('PATCH', '/api/v1/admin/users/{id}/email', async (c) => {
  const p = await principal(c);
  const email = normalizeEmail((await body(c, S.staffEmail)).email);
  if (email.endsWith('@accounts.invalid')) throw fieldError('email', 'invalid_value');
  const { linked } = await c.deps.db.query<{ linked: boolean }>('staff_email_target',
    [p.userId, c.params.id, email, await recentConfirmation(c, p)]);
  const admin = c.deps.authAdmin;
  if (!admin?.attachEmail) throw new ApiError('CAPABILITY_UNAVAILABLE');
  if (!linked) await admin.attachEmail(c.params.id, email);
  return ok(c, { id: c.params.id });
});

route('GET', '/api/v1/admin/audit-events', async (c) => {
  const type = c.url.searchParams.get('resource_type') ?? '';
  if (!/^[a-z_]{1,40}$/.test(type)) throw new ApiError('BAD_REQUEST', { field: 'resource_type' });
  return ok(c, await q(c, 'admin_audit_events', [type, uuidParam(c.url, 'resource_id') ?? null]));
});

// ---------------------------------------------------------------- contatos e fornecedores
async function listContacts(c: Ctx, role: 'SUPPLIER' | null) {
  const search = c.url.searchParams;
  const status = search.get('status') || null;
  const sort = search.get('sort') || null;
  const city = search.get('city')?.trim() || null;
  const buyers = search.get('buyers');
  if (buyers !== null && buyers !== 'true') throw new ApiError('BAD_REQUEST', { field: 'buyers' });
  const filters = { q: c.url.searchParams.get('q') ?? null, role: role ?? (c.url.searchParams.get('role') || null),
    owner_id: uuidParam(c.url, 'owner_id') ?? null, ...(status && { status }), ...(sort && { sort }), ...(city && { city }), ...(buyers && { buyers: true }) };
  if (filters.role && !['CUSTOMER', 'SUPPLIER', 'SALESPERSON', 'CARRIER', 'OTHER'].includes(filters.role)) throw new ApiError('BAD_REQUEST', { field: 'role' });
  if (status && !['all', 'active', 'inactive', 'deleted', 'review'].includes(status)) throw new ApiError('BAD_REQUEST', { field: 'status' });
  if (sort && sort !== 'name') throw new ApiError('BAD_REQUEST', { field: 'sort' });
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const r = await q<{ data: Array<{ name: string; created_at: string; id: string }>; has_more: boolean; total?: number }>(c, 'contact_list', [{
    ...filters, limit: limitParam(c.url), cursor_created_at: sort ? null : cur?.[0] ?? null,
    cursor_name: sort ? cur?.[0] ?? null : null, cursor_id: cur?.[1] ?? null }]);
  const last = r.data[r.data.length - 1];
  const next = r.has_more && last ? await encodeCursor([sort ? last.name : last.created_at, last.id], filters) : null;
  return json(c, 200, { data: r.data, page: { next_cursor: next, has_more: next !== null, ...(typeof r.total === 'number' && { total: r.total }) }, request_id: c.requestId });
}
route('GET', '/api/v1/contacts', (c) => listContacts(c, null));
route('GET', '/api/v1/suppliers', (c) => listContacts(c, 'SUPPLIER'));
route('GET', '/api/v1/contacts/birthdays', async (c) => {
  const from = date(c.url.searchParams.get('from'), 'from');
  const to = date(c.url.searchParams.get('to'), 'to'); // semiaberto
  const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  if (last < from) throw fieldError('to', 'must_be_after_from');
  return ok(c, await q(c, 'birthday_list', [from, last]));
});
route('GET', '/api/v1/contacts/{id}', async (c) => ok(c, await q(c, 'contact_get', [c.params.id])));
route('GET', '/api/v1/contacts/{id}/whatsapp', async (c) => ok(c, await q(c, 'contact_whatsapp', [c.params.id])));
route('POST', '/api/v1/contacts/{id}/status', async (c) => command(c, 'contact.status', 'contact_set_status',
  [c.params.id, await body(c, S.contactStatus)]));
route('GET', '/api/v1/contacts/{id}/associates', async (c) => ok(c, await q(c, 'contact_associate_list', [c.params.id])));
route('POST', '/api/v1/contacts/{id}/associates', async (c) => command(c, 'contact.associate.create',
  'contact_associate_create', [c.params.id, await body(c, S.contactAssociateCreate)], 201));
route('PATCH', '/api/v1/contacts/{id}/associates/{associate}', async (c) => command(c, 'contact.associate.update',
  'contact_associate_update', [c.params.id, c.params.associate, await body(c, S.contactAssociateUpdate)]));
route('POST', '/api/v1/contacts/{id}/associates/{associate}/removal', async (c) => {
  const { expected_version } = await body(c, S.contactAssociateRemove);
  return command(c, 'contact.associate.remove', 'contact_associate_delete', [c.params.id, c.params.associate, expected_version]);
});
route('POST', '/api/v1/contacts', async (c) =>
  command(c, 'contact.create', 'contact_create', [await body(c, S.parseContactCreate)], 201));
route('POST', '/api/v1/leads', async (c) =>
  command(c, 'lead.create', 'lead_create', [await body(c, S.parseLeadCreate)], 201));
route('PATCH', '/api/v1/contacts/{id}', async (c) =>
  command(c, 'contact.update', 'contact_update', [c.params.id, await body(c, S.parseContactPatch)]));
route('POST', '/api/v1/contacts/{id}/roles', async (c) =>
  command(c, 'contact.add_role', 'contact_add_role', [c.params.id, await body(c, S.parseAddRole)]));
route('POST', '/api/v1/suppliers', async (c) =>
  command(c, 'supplier.create', 'supplier_create', [await body(c, S.parseSupplierCreate)], 201));

// ---------------------------------------------------------------- ordens de serviço
route('GET', '/api/v1/workshop-orders', async (c) => {
  const state = c.url.searchParams.get('state');
  const filters = { q: c.url.searchParams.get('q')?.trim().slice(0, 200) || null,
    state: state ? S.workshopState(state, 'state') : null, contact_id: uuidParam(c.url, 'contact_id') ?? null };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  if (cur && !Number.isSafeInteger(cur[0])) throw new ApiError('CURSOR_STALE');
  const r = await q<{ data: Array<{ number: number }>; has_more: boolean }>(c, 'workshop_order_list', [{
    ...filters, limit: limitParam(c.url), before: cur?.[0] ?? null,
  }]);
  const last = r.data.at(-1);
  return page(c, r.data, r.has_more && last ? await encodeCursor([last.number], filters) : null);
});
route('GET', '/api/v1/workshop-orders/{id}', async (c) => ok(c, await q(c, 'workshop_order_get', [c.params.id])));
route('POST', '/api/v1/workshop-orders', async (c) =>
  command(c, 'workshop.create', 'workshop_order_create', [await body(c, S.workshopOrderCreate)], 201));
route('PATCH', '/api/v1/workshop-orders/{id}', async (c) =>
  command(c, 'workshop.update', 'workshop_order_update', [c.params.id, await body(c, S.workshopOrderUpdate)]));
route('POST', '/api/v1/workshop-orders/{id}/delete', async (c) =>
  command(c, 'workshop.delete', 'workshop_order_delete', [c.params.id, await body(c, S.workshopOrderDelete)]));
route('POST', '/api/v1/workshop-orders/{id}/state', async (c) =>
  command(c, 'workshop.state', 'workshop_order_state', [c.params.id, await body(c, S.parseWorkshopOrderStatus)]));

// ---------------------------------------------------------------- pipeline
function boardFilters(c: Ctx) {
  const src = c.url.searchParams.get('source');
  const from = c.url.searchParams.get('created_from');
  const to = c.url.searchParams.get('created_to');
  return {
    q: c.url.searchParams.get('q') || null, owner_id: uuidParam(c.url, 'owner_id') ?? null,
    source: src && /^[a-z_]{1,30}$/.test(src) ? src : null,
    interest_product_id: uuidParam(c.url, 'interest_product_id') ?? null,
    created_from: from ? `${date(from, 'created_from')}T03:00:00Z` : null,
    created_to: to ? `${date(to, 'created_to')}T03:00:00Z` : null,
  };
}
route('GET', '/api/v1/pipeline-stages', async (c) => {
  const filters = boardFilters(c);
  const stages = await q<Array<{ id: string; cards: Array<{ position: number }>; total: number }>>(
    c, 'pipeline_board', [{ ...filters, limit: limitParam(c.url) }]);
  return ok(c, await Promise.all(stages.map(async (stage) => ({
    ...stage,
    next_cursor: stage.cards.length > 0 && stage.cards.length < stage.total
      ? await encodeCursor([stage.cards.at(-1)!.position], { ...filters, stage_id: stage.id })
      : null,
  }))));
});
route('GET', '/api/v1/pipeline-stages/{id}/opportunities', async (c) => {
  const filters = { ...boardFilters(c), stage_id: c.params.id };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const [stage] = await q<Array<{ cards: Array<{ position: number }> }>>(c, 'pipeline_board', [
    { ...filters, limit: limitParam(c.url), after_position: cur?.[0] ?? null }]);
  if (!stage) throw new ApiError('NOT_FOUND');
  const last = stage.cards[stage.cards.length - 1];
  const more = last && stage.cards.length === limitParam(c.url);
  return page(c, stage.cards, more ? await encodeCursor([last.position], filters) : null);
});
route('POST', '/api/v1/pipeline-stages', async (c) => command(c, 'stage.create', 'stage_create', [await body(c, S.stageCreate)], 201));
route('POST', '/api/v1/pipeline-stages/reorder', async (c) => command(c, 'stage.reorder', 'stage_reorder', [await body(c, S.stageReorder)]));
route('PATCH', '/api/v1/pipeline-stages/{id}', async (c) =>
  command(c, 'stage.update', 'stage_update', [c.params.id, await body(c, S.stagePatch)]));
route('POST', '/api/v1/pipeline-stages/{id}/archive', async (c) =>
  command(c, 'stage.archive', 'stage_archive', [c.params.id, await body(c, S.stageArchive)]));

route('GET', '/api/v1/opportunities/{id}', async (c) => ok(c, await q(c, 'opportunity_get', [c.params.id])));
route('POST', '/api/v1/opportunities', async (c) =>
  command(c, 'opportunity.create', 'opportunity_create', [await body(c, S.opportunityCreate)], 201));
route('PATCH', '/api/v1/opportunities/{id}', async (c) =>
  command(c, 'opportunity.update', 'opportunity_update', [c.params.id, await body(c, S.opportunityPatch)]));
route('POST', '/api/v1/opportunities/{id}/moves', async (c) =>
  command(c, 'opportunity.move', 'opportunity_move', [c.params.id, await body(c, S.moveOpportunity)]));
route('POST', '/api/v1/opportunities/{id}/activities', async (c) =>
  command(c, 'activity.create', 'activity_create', [c.params.id, await body(c, S.activityCreate)], 201));
route('POST', '/api/v1/activities/{id}/complete', async (c) => command(c, 'activity.complete', 'activity_complete', [c.params.id]));
route('GET', '/api/v1/activities/agenda', async (c) => ok(c, await q(c, 'activity_agenda')));
route('GET', '/api/v1/crm/settings', async (c) => ok(c, await q(c, 'crm_settings')));
route('PATCH', '/api/v1/crm/settings', async (c) => command(c, 'crm.settings', 'crm_settings_update', [await body(c, S.crmSettingsPatch)]));

// ---------------------------------------------------------------- catálogo e estoque
route('GET', '/api/v1/catalog/products', async (c) => {
  const type = c.url.searchParams.get('type');
  const status = c.url.searchParams.get('catalog_status');
  const filters = { q: c.url.searchParams.get('q') || null,
    type: type === 'BIKE' || type === 'ACCESSORY' || type === 'SERVICE' ? type : null,
    include_archived: c.url.searchParams.get('include_archived') === 'true',
    ...(status && ['ALL', 'ACTIVE', 'PENDING', 'ARCHIVED'].includes(status) ? { catalog_status: status } : {}) };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const r = await q<{ data: Array<{ name: string; id: string }>; has_more: boolean }>(c, 'product_list', [{
    ...filters, limit: limitParam(c.url), cursor_name: cur?.[0] ?? null, cursor_id: cur?.[1] ?? null }]);
  const last = r.data[r.data.length - 1];
  return page(c, r.data, r.has_more && last ? await encodeCursor([last.name, last.id], filters) : null);
});
route('GET', '/api/v1/catalog/products/{id}', async (c) => ok(c, await q(c, 'product_get', [c.params.id])));
route('POST', '/api/v1/catalog/products', async (c) =>
  command(c, 'product.create', 'product_create', [await body(c, S.parseProductCreate)], 201));
route('PATCH', '/api/v1/catalog/products/{id}', async (c) =>
  command(c, 'product.update', 'product_update', [c.params.id, await body(c, S.parseProductPatch)]));
route('POST', '/api/v1/catalog/products/{id}/opening', async (c) =>
  command(c, 'product.opening', 'imported_product_open', [c.params.id, await body(c, S.importedProductOpen)]));
route('POST', '/api/v1/catalog/products/{id}/archive', async (c) =>
  command(c, 'product.archive', 'product_archive', [c.params.id, await body(c, S.productArchive)]));
route('POST', '/api/v1/catalog/products/{id}/restore', async (c) =>
  command(c, 'product.restore', 'product_restore', [c.params.id, await body(c, S.productRestore)]));
route('POST', '/api/v1/inventory/receipts', async (c) =>
  command(c, 'stock.receipt', 'stock_receipt', [await body(c, S.parseStockReceipt)], 201));
route('POST', '/api/v1/inventory/adjustments', async (c) =>
  command(c, 'stock.adjustment', 'stock_adjustment', [await body(c, S.stockAdjustment)], 201));
route('POST', '/api/v1/inventory/recounts', async (c) =>
  command(c, 'stock.recount', 'stock_recount', [await body(c, S.parseStockRecount)], 201));
route('PATCH', '/api/v1/inventory/units/{id}/identification', async (c) =>
  command(c, 'unit.identification', 'unit_identification', [c.params.id, await body(c, S.parseUnitIdentification)]));

// ---------------------------------------------------------------- propostas, reservas e Registro de vendas
route('GET', '/api/v1/commercial-policy', async (c) => ok(c, await q(c, 'policy_get')));
route('POST', '/api/v1/admin/policy-versions', async (c) => command(c, 'policy.create', 'policy_create', [await body(c, S.policyCreate)], 201));
route('GET', '/api/v1/quotes', async (c) => ok(c, await q(c, 'quote_list', [{ opportunity_id: uuidParam(c.url, 'opportunity_id') ?? null, contact_id: uuidParam(c.url, 'contact_id') ?? null }])));
route('GET', '/api/v1/quotes/{id}', async (c) => ok(c, await q(c, 'quote_get', [c.params.id])));
route('POST', '/api/v1/quotes', async (c) => command(c, 'quote.create', 'quote_create', [await body(c, S.quoteCreate)], 201));
route('PATCH', '/api/v1/quotes/{id}', async (c) => command(c, 'quote.revise', 'quote_revise', [c.params.id, await body(c, S.quoteRevision)]));
route('POST', '/api/v1/reservations', async (c) => command(c, 'reservation.create', 'reservation_create', [await body(c, S.reservationCreate)], 201));
route('POST', '/api/v1/quotes/{id}/reservation-release', async (c) => command(c, 'reservation.release', 'reservation_release', [c.params.id]));
route('POST', '/api/v1/orders', async (c) => command(c, 'order.confirm', 'order_confirm', [await body(c, S.orderCreate)], 201));
const HISTORY_KINDS = ['RECEIVABLE', 'CASH', 'COMMISSION', 'INVOICE', 'PURCHASE_INVOICE', 'RETURN', 'QUOTE'];
route('GET', '/api/v1/order-history', async (c) => {
  const filters = { q: c.url.searchParams.get('q')?.trim().slice(0, 120) || null };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const r = await q<{ data: Array<{ ordered_on: string; external_id: string }>; has_more: boolean }>(
    c, 'olist_order_history_list', [{ ...filters, limit: limitParam(c.url), before_date: cur?.[0] ?? null, before_id: cur?.[1] ?? null }]);
  const last = r.data.at(-1);
  const next = r.has_more && last ? await encodeCursor([last.ordered_on, last.external_id], filters) : null;
  return json(c, 200, { data: r.data, page: { next_cursor: next, has_more: next !== null }, request_id: c.requestId });
});
route('GET', '/api/v1/history-records', async (c) => {
  const kind = c.url.searchParams.get('kind') ?? '';
  if (!HISTORY_KINDS.includes(kind)) throw new ApiError('VALIDATION_FAILED', { field: 'kind', reason: 'invalid' });
  const filters = { kind, q: c.url.searchParams.get('q')?.trim().slice(0, 120) || null };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const r = await q<{ data: Array<{ happened_on: string | null; external_id: string }>; has_more: boolean; count: number; total_cents: string }>(
    c, 'olist_record_list', [{ ...filters, limit: limitParam(c.url), before_date: cur?.[0] ?? null, before_id: cur?.[1] ?? null }]);
  const last = r.data.at(-1);
  const next = r.has_more && last ? await encodeCursor([last.happened_on ?? '0001-01-01', last.external_id], filters) : null;
  return json(c, 200, { data: r.data, count: r.count, total_cents: r.total_cents, page: { next_cursor: next, has_more: next !== null }, request_id: c.requestId });
});
route('GET', '/api/v1/orders', async (c) => {
  const st = c.url.searchParams.get('state');
  const from = c.url.searchParams.get('from'); const to = c.url.searchParams.get('to');
  const filters = { owner_id: uuidParam(c.url, 'owner_id') ?? null, contact_id: uuidParam(c.url, 'contact_id') ?? null,
    state: st && ['CONFIRMED', 'CANCELLED', 'CLOSED'].includes(st) ? st : null,
    from: from ? `${date(from, 'from')}T03:00:00Z` : null, to: to ? `${date(to, 'to')}T03:00:00Z` : null };
  const cur = await decodeCursor(c.url.searchParams.get('cursor'), filters);
  const r = await q<{ data: Array<{ confirmed_at: string; id: string }>; has_more: boolean; totals: unknown }>(c, 'order_list', [{
    ...filters, limit: limitParam(c.url), cursor_at: cur?.[0] ?? null, cursor_id: cur?.[1] ?? null }]);
  const last = r.data[r.data.length - 1];
  const next = r.has_more && last ? await encodeCursor([last.confirmed_at, last.id], filters) : null;
  return json(c, 200, { data: r.data, totals: r.totals, page: { next_cursor: next, has_more: next !== null }, request_id: c.requestId });
});
route('GET', '/api/v1/orders/{id}', async (c) => ok(c, await q(c, 'order_get', [c.params.id])));
route('POST', '/api/v1/orders/{id}/cancellations', async (c) => command(c, 'order.cancel', 'order_cancel', [c.params.id, await body(c, S.orderCancel)]));
route('GET', '/api/v1/orders/{id}/returns', async (c) => ok(c, await q(c, 'order_return_list', [c.params.id])));
route('POST', '/api/v1/orders/{id}/returns', async (c) =>
  command(c, 'return.create', 'order_return_create', [c.params.id, await body(c, S.orderReturnCreate)], 201));
route('POST', '/api/v1/orders/{id}/returns/{returnId}/cancellations', async (c) =>
  command(c, 'return.cancel', 'order_return_cancel', [c.params.id, c.params.returnId, await body(c, S.reasonOnly)]));
route('POST', '/api/v1/orders/{id}/returns/{returnId}/receipt', async (c) =>
  command(c, 'return.receive', 'order_return_receive', [c.params.id, c.params.returnId, await body(c, S.orderReturnReceive)]));
route('POST', '/api/v1/orders/{id}/returns/{returnId}/refund', async (c) =>
  command(c, 'return.refund', 'order_return_refund', [c.params.id, c.params.returnId, await body(c, S.orderReturnRefund)]));

// Entrega e cobrança dependem do recebimento oficial (PSP, T07) — indisponíveis, sem sucesso fictício.
route('POST', '/api/v1/orders/{id}/deliveries', async () => { throw new ApiError('CAPABILITY_UNAVAILABLE', { reason: 'payment_provider_pending' }); });
route('POST', '/api/v1/payments', async () => { throw new ApiError('CAPABILITY_UNAVAILABLE', { reason: 'payment_provider_pending' }); });

// ---------------------------------------------------------------- fiscal: preparo, aprovação humana e transmissão explícita
route('GET', '/api/v1/fiscal-documents', async (c) => {
  const st = c.url.searchParams.get('review_state');
  const params = c.url.searchParams;
  const offset = Number(params.get('offset') || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000000) throw fieldError('offset', 'invalid');
  return ok(c, await q(c, 'fiscal_document_list', [{ review_state: st && /^[A-Z_]{1,30}$/.test(st) ? st : null,
    q: params.get('q')?.trim().slice(0,150), official_status: params.get('official_status') || null,
    offset, limit: params.get('limit') === '51' ? 51 : 200 }]));
});
route('GET', '/api/v1/fiscal-documents/{id}', async (c) => {
  const doc = await q<Invoice>(c, 'fiscal_document_get', [c.params.id]);
  return ok(c, { ...doc, provider: c.deps.corvo?.mode ?? null });
});
route('POST', '/api/v1/fiscal-documents', async (c) => command(c, 'fiscal.create', 'fiscal_document_create', [await body(c, S.fiscalCreate)], 201));
route('PATCH', '/api/v1/fiscal-documents/{id}/draft', async (c) => command(c, 'fiscal.update', 'fiscal_document_update', [c.params.id, await body(c, S.parseFiscalPatch)]));
route('POST', '/api/v1/fiscal-documents/{id}/correction', async c =>
  command(c, 'fiscal.correct', 'fiscal_correct', [c.params.id, await body(c, S.fiscalVersion)]));
route('POST', '/api/v1/fiscal-documents/{id}/validations', async (c) => command(c, 'fiscal.validate', 'fiscal_document_validate', [c.params.id, await body(c, S.fiscalVersion)]));
route('POST', '/api/v1/fiscal-documents/{id}/approvals', async (c) => command(c, 'fiscal.approve', 'fiscal_document_approve', [c.params.id, await body(c, S.fiscalApprove)]));
route('POST', '/api/v1/fiscal-documents/{id}/external-evidence', async (c) => command(c, 'fiscal.evidence', 'fiscal_external_evidence', [c.params.id, await body(c, S.fiscalEvidence)]));
async function dispatchInvoice(c: Ctx, submit: boolean) {
  const actor = await principal(c);
  const provider = c.deps.corvo;
  if (!provider) throw new ApiError('CAPABILITY_UNAVAILABLE', { reason: 'issuer_not_homologated' });
  if (!isUuid(c.req.headers.get('idempotency-key'))) throw fieldError('Idempotency-Key','required_uuid_header');
  const input = await body(c,S.fiscalApprove);
  const d = await q<Invoice>(c,'fiscal_document_get',[c.params.id]);
  if (d.version !== input.expected_version || d.snapshot_hash !== input.snapshot_hash) throw new ApiError('VERSION_CONFLICT');
  if (d.order_cancelled || !d.approval_current || d.review_state !== 'APPROVED') throw new ApiError('VALIDATION_FAILED',{ reason:'approval_required' });
  const ctx = { actor_id: actor.userId, request_id: c.requestId, mfa_recent: await recentConfirmation(c,actor), deploy_id: c.deps.deployId };
  const info = { ...input, mode: provider.mode, company: provider.company };
  if (submit) {
    if (!ctx.mfa_recent) throw new ApiError('MFA_RECENCY_REQUIRED');
    const correcting = d.dispatch?.status === 'correcting' && d.dispatch.id && d.dispatch.mode === provider.mode &&
      d.dispatch.company === provider.company;
    if ((d.dispatch && !correcting) || d.official_status !== 'NOT_SENT') throw new ApiError('OPERATION_IN_PROGRESS');
    await provider.validate(d);
    const reservation = await c.deps.db.query<{version:number}>(correcting ? 'fiscal_reserve_correction' : 'fiscal_dispatch',[ctx,d.id,{...info,action:'reserve'}]);
    info.expected_version = reservation.version;
  } else if (!d.dispatch || d.dispatch.status === 'correcting' || d.dispatch.company !== provider.company || d.dispatch.mode !== provider.mode) {
    throw new ApiError('VALIDATION_FAILED',{ reason:'provider_mismatch' });
  }
  const result = submit ? await provider.issue(d) : await provider.reconcile(d);
  return ok(c, await c.deps.db.query('fiscal_dispatch',[ctx,d.id,{...info,action:'result',...result}]));
}
route('POST', '/api/v1/fiscal-documents/{id}/submit', c => dispatchInvoice(c,true));
route('POST', '/api/v1/fiscal-documents/{id}/refresh', c => dispatchInvoice(c,false));
route('POST','/api/v1/fiscal-documents/{id}/cancel', async c => {
  const actor = await principal(c);
  const provider = c.deps.corvo;
  if (!provider) throw new ApiError('CAPABILITY_UNAVAILABLE');
  const input = await body(c,S.fiscalCancel);
  const d = await q<Invoice>(c,'fiscal_document_get',[c.params.id]);
  if (d.version !== input.expected_version || d.snapshot_hash !== input.snapshot_hash) throw new ApiError('VERSION_CONFLICT');
  if (d.dispatch?.status !== 'authorized' || !d.dispatch.id || d.dispatch.company !== provider.company || d.dispatch.mode !== provider.mode)
    throw new ApiError('VALIDATION_FAILED',{reason:'provider_mismatch'});
  const ctx = { actor_id:actor.userId, request_id:c.requestId, mfa_recent:await recentConfirmation(c,actor), deploy_id:c.deps.deployId };
  const info = { ...input, mode:provider.mode, company:provider.company, id:d.dispatch.id };
  const reservation = await c.deps.db.query<{version:number}>('fiscal_dispatch',[ctx,d.id,{...info,action:'cancel'}]);
  await provider.cancel(d.dispatch.id,input.justification);
  return ok(c, reservation, 202);
});
for (const format of ['pdf','xml'] as const) {
  route('GET', '/api/v1/fiscal-documents/{id}/' + format, async c => {
    const doc = await q<Invoice>(c,'fiscal_document_get',[c.params.id]);
    const provider = c.deps.corvo;
    const record = doc.dispatch;
    if (!provider || !record?.id || record.mode !== provider.mode || record.company !== provider.company ||
        record.status !== 'authorized' || !record.files) throw new ApiError('NOT_FOUND');
    return provider.file(record.id,format);
  });
}
route('GET', '/api/v1/admin/fiscal-configurations', async c =>
  ok(c, { ...await q<Record<string,unknown>>(c,'fiscal_settings_get'), provider: c.deps.corvo?.mode ?? null }));
route('PATCH', '/api/v1/admin/fiscal-configurations', async (c) => {
  const p = await body(c, S.fiscalSettings);
  const issuer = { ...p.issuer, cnpj: normalizeCnpj(p.issuer.cnpj, 'issuer.cnpj'), state: p.issuer.state.toUpperCase() };
  return command(c, 'fiscal.settings', 'fiscal_settings_update', [{ ...p, issuer }]);
});
route('PATCH', '/api/v1/catalog/products/{id}/ncm', async (c) => {
  const raw = (await readJson(c.req)) as { ncm?: unknown };
  const ncm = typeof raw?.ncm === 'string' ? raw.ncm.replace(/\D/g, '') : '';
  if (!/^\d{8}$/.test(ncm)) throw fieldError('ncm', 'invalid_ncm');
  return command(c, 'product.ncm', 'product_set_ncm', [c.params.id, { ncm }]);
});

// ---------------------------------------------------------------- fotos (bucket privado)
function requireStorage(c: Ctx): FileStorage {
  if (!c.deps.storage) throw new ApiError('CAPABILITY_UNAVAILABLE', { reason: 'storage_not_configured' });
  return c.deps.storage;
}
route('POST', '/api/v1/attachments', async (c) => {
  const storage = requireStorage(c);
  const p = await body(c, S.attachmentCreate);
  const res = await command(c, 'attachment.register', 'file_register', [{ ...p, bucket: c.deps.storageBucket }], 201);
  if (res.status !== 201) return res;
  const { data } = (await res.json()) as { data: { id: string; bucket: string; object_path: string } };
  const signed = await storage.createSignedUpload(data.bucket, data.object_path);
  return ok(c, { id: data.id, state: 'PENDING', upload_url: signed.upload_url, upload_token: signed.token }, 201);
});
route('POST', '/api/v1/attachments/{id}/complete', async (c) => {
  const storage = requireStorage(c);
  const f = await q<{ bucket: string; object_path: string; state: string; declared_content_type: string; declared_size_bytes: number }>(
    c, 'file_get', [c.params.id]);
  let verdict: Record<string, unknown> = { accepted: false };
  if (f.state === 'PENDING') {
    const bytes = await storage.download(f.bucket, f.object_path);
    if (!bytes) throw new ApiError('VALIDATION_FAILED', { reason: 'object_not_uploaded' });
    const kind = sniffImage(bytes);
    const make_cover = c.url.searchParams.get('cover') === '1';
    const accepted = kind !== null && kind === f.declared_content_type && (!make_cover || kind === 'image/webp') && bytes.length <= 8 * 1024 * 1024;
    verdict = { accepted, make_cover, content_type: kind, size_bytes: bytes.length, sha256: await sha256Hex(bytes) };
    if (!accepted) await storage.remove(f.bucket, f.object_path);
  }
  const r = await command(c, 'attachment.complete', 'file_complete', [c.params.id, verdict]);
  return r;
});
route('GET', '/api/v1/attachments/{id}/access', async (c) => {
  const storage = requireStorage(c);
  const f = await q<{ bucket: string; object_path: string; state: string }>(c, 'file_get', [c.params.id]);
  if (f.state !== 'READY') throw new ApiError('NOT_FOUND');
  return ok(c, { url: await storage.createSignedRead(f.bucket, f.object_path, 300), expires_in: 300 });
});

// ---------------------------------------------------------------- captura pública
route('POST', '/public/v1/lead-submissions', async (c) => {
  const p = await body(c, S.leadSubmission);
  const ip = c.req.headers.get('cf-connecting-ip') ?? '';
  const requestHash = await sha256Hex(canonical(p));
  const clientHash = ip ? (await sha256Hex(`lead:${ip}`)).slice(0, 32) : null;
  const r = await c.deps.db.publicCall<{ submission_id: string; replayed: boolean }>('lead_submit', {
    ...p, request_hash: requestHash, client_hash: clientHash });
  return json(c, r.replayed ? 200 : 201, { data: { submission_id: r.submission_id }, request_id: c.requestId });
});

// ---------------------------------------------------------------- comissão da equipe (T16)
route('GET', '/api/v1/staff-commissions/rule', async (c) => ok(c, await q(c, 'staff_commission_rule_get')));
route('POST', '/api/v1/admin/staff-commission-rules', async (c) => {
  const p = await body(c, S.staffCommissionRule);
  const overrides = Object.fromEntries((p.overrides ?? []).map((o) => [o.profile_id.toLowerCase(), o.bps]));
  return command(c, 'staff_commission.rule', 'staff_commission_rule_create', [{ ...p, overrides }], 201);
});
route('GET', '/api/v1/staff-commissions', async (c) => {
  const from = c.url.searchParams.get('from'); const to = c.url.searchParams.get('to');
  return ok(c, await q(c, 'staff_commission_statement', [{ seller_id: uuidParam(c.url, 'seller_id') ?? null,
    from: from ? `${date(from, 'from')}T03:00:00Z` : null, to: to ? `${date(to, 'to')}T03:00:00Z` : null }]));
});
route('POST', '/api/v1/staff-commissions/payments', async (c) =>
  command(c, 'staff_commission.paid', 'staff_commission_mark_paid', [await body(c, S.staffCommissionPaid)]));

// ---------------------------------------------------------------- T10 despesas e resultado gerencial (OWNER)
route('GET', '/api/v1/expense-categories', async (c) => ok(c, await q(c, 'expense_categories')));
route('GET', '/api/v1/expenses', async (c) => {
  const st = c.url.searchParams.get('status'); const from = c.url.searchParams.get('from'); const to = c.url.searchParams.get('to');
  return ok(c, await q(c, 'expense_list', [{ status: st && ['OPEN', 'OVERDUE', 'PAID', 'PARTIAL', 'CANCELLED'].includes(st) ? st : null,
    from: from ? date(from, 'from') : null, to: to ? date(to, 'to') : null, category_id: uuidParam(c.url, 'category_id') ?? null }]));
});
route('POST', '/api/v1/expenses', async (c) => command(c, 'expense.create', 'expense_create', [await body(c, S.expenseCreate)], 201));
route('POST', '/api/v1/expenses/{id}/cancellations', async (c) => command(c, 'expense.cancel', 'expense_cancel', [c.params.id, await body(c, S.expenseCancel)]));
route('POST', '/api/v1/expenses/{id}/payments', async (c) => command(c, 'expense.pay', 'expense_pay', [c.params.id, await body(c, S.expensePay)], 201));
route('POST', '/api/v1/expense-payments/{id}/reversals', async (c) => command(c, 'expense.reverse', 'expense_payment_reverse', [c.params.id, await body(c, S.expenseReverse)]));
route('GET', '/api/v1/receivables', async (c) => {
  const query = c.url.searchParams;
  const st = query.get('state'), method = query.get('method'), from = query.get('from'), to = query.get('to');
  const filters = {
    q: (query.get('q') ?? '').trim().slice(0, 160), state: st ? S.receivableState(st, 'state') : null,
    method: method ? S.receivableMethod(method, 'method') : null, from: from ? date(from, 'from') : null,
    to: to ? date(to, 'to') : null, order_id: uuidParam(c.url, 'order_id') ?? null,
  };
  if (filters.from && filters.to && filters.from > filters.to) throw fieldError('to', 'due_before_issued');
  const cursor = await decodeCursor(query.get('cursor'), filters);
  if (cursor && (cursor.length !== 2 || typeof cursor[0] !== 'string' || !isUuid(cursor[1]))) throw new ApiError('CURSOR_STALE');
  const result = await q<{ data: Array<{ id: string; due_on: string }>; has_more: boolean }>(c, 'receivable_list', [{
    ...filters, limit: limitParam(c.url), after_due: cursor?.[0], after_id: cursor?.[1],
  }]);
  const last = result.data.at(-1);
  return page(c, result.data, result.has_more && last ? await encodeCursor([last.due_on, last.id], filters) : null);
});
route('POST', '/api/v1/receivables', async (c) => command(c, 'receivable.create', 'receivable_create', [await body(c, S.receivableCreate)], 201));
route('POST', '/api/v1/receivables/{id}/payments', async (c) =>
  command(c, 'receivable.pay', 'receivable_pay', [c.params.id, await body(c, S.receivablePay)], 201));
route('POST', '/api/v1/receivables/{id}/cancellations', async (c) =>
  command(c, 'receivable.cancel', 'receivable_cancel', [c.params.id, await body(c, S.expenseCancel)]));
route('GET', '/api/v1/reports/management-result', async (c) => ok(c, await q(c, 'management_result', [date(c.url.searchParams.get('month'), 'month')])));

// ---------------------------------------------------------------- IA do WhatsApp (n8n): chaves e rotas /agent/v1
route('GET', '/api/v1/admin/agent-clients', async (c) => ok(c, await q(c, 'agent_client_list')));
route('POST', '/api/v1/admin/agent-clients', async (c) => {
  const p = await body(c, S.agentClientCreate);
  // O segredo nasce no Worker e nunca vai ao banco nem ao recibo: só o hash. Reenvio com a mesma chave
  // de idempotência não devolve o segredo de novo (o OWNER revoga e cria outra).
  const raw = new Uint8Array(32); crypto.getRandomValues(raw);
  const token = 'nbk_' + btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const res = await command(c, 'agent_client.create', 'agent_client_create',
    [{ name: p.name.trim(), scopes: p.scopes, allowed_ips: p.allowed_ips ?? [], expires_in_days: p.expires_in_days ?? null, token_hash: await sha256Hex(token), token_prefix: token.slice(0, 10) }], 201);
  if (res.headers.get('idempotent-replayed')) return res;
  const { data } = (await res.json()) as { data: Record<string, unknown> };
  return ok(c, { ...data, token }, 201);
});
route('POST', '/api/v1/admin/agent-clients/{id}/revoke', async (c) => command(c, 'agent_client.revoke', 'agent_client_revoke', [c.params.id]));

async function agentToken(c: Ctx): Promise<string> {
  const h = c.req.headers.get('authorization') ?? '';
  const m = /^Bearer (nbk_[A-Za-z0-9_-]{20,100})$/.exec(h);
  if (!m) throw new ApiError('AUTH_REQUIRED');
  // IP só do cabeçalho que a Cloudflare define na borda (o cliente não consegue forjá-lo atrás do proxy).
  const ip = (c.req.headers.get('cf-connecting-ip') ?? '').trim().toLowerCase();
  return (await sha256Hex(m[1])) + (/^[0-9a-f.:]{3,45}$/.test(ip) ? `@${ip}` : '');
}
/** Celular vindo do WhatsApp: aceita JID (5511999998888@s.whatsapp.net) e o formato antigo sem o nono dígito. */
export function agentPhone(raw: string, path: string): string {
  let d = raw.split('@')[0].replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('55') && /[6-9]/.test(d[4])) d = d.slice(0, 4) + '9' + d.slice(4);
  return normalizeBrMobile(d, path);
}
const aq = async (c: Ctx, fn: string, args: unknown[]) => c.deps.db.query(fn, [await agentToken(c), ...args]);

route('GET', '/agent/v1/products', async (c) => {
  const type = c.url.searchParams.get('type');
  const lim = Number(c.url.searchParams.get('limit') ?? 10);
  return ok(c, await aq(c, 'agent_products_search', [{ q: (c.url.searchParams.get('q') ?? '').slice(0, 100) || null,
    type: type === 'BIKE' || type === 'ACCESSORY' ? type : null, limit: Number.isInteger(lim) ? lim : 10,
    only_available: c.url.searchParams.get('only_available') === 'true' }]));
});
route('GET', '/agent/v1/products/{id}', async (c) => ok(c, await aq(c, 'agent_product_get', [c.params.id])));
route('GET', '/agent/v1/customers/by-phone', async (c) => {
  const phone = agentPhone(c.url.searchParams.get('phone') ?? '', 'phone');
  return ok(c, await aq(c, 'agent_customer_by_phone', [phone]));
});
route('POST', '/agent/v1/leads', async (c) => {
  const p = await body(c, S.agentLead);
  const mobile = agentPhone(p.mobile_phone, 'mobile_phone');
  const args = { event_id: p.event_id.toLowerCase(), name: p.name.trim(), mobile_e164: mobile, note: p.note ?? null,
    interest_product_id: p.interest_product_id ?? null };
  const r = await aq(c, 'agent_lead_upsert', [{ ...args, request_hash: await sha256Hex(canonical(args)) }]) as { replayed: boolean };
  return ok(c, r, r.replayed ? 200 : 201);
});

// ---------------------------------------------------------------- IA: visitas e cobranças (rotas da chave)
async function hashed(args: Record<string, unknown>) { return { ...args, request_hash: await sha256Hex(canonical(args)) }; }
route('POST', '/agent/v1/lead-signals', async (c) => {
  const p = await body(c, S.whatsappLeadSignal);
  const raw = p.mobile_phone?.trim() || null, email = p.email?.trim().toLowerCase() || null;
  if (!raw && !email) throw fieldError('mobile_phone', 'phone_or_email_required');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fieldError('email', 'invalid_email');
  if (raw && !(raw.includes('@') ? /^\d+@(?:s\.whatsapp\.net|c\.us)$/i.test(raw) : /^\+?[\d ()-]+$/.test(raw)))
    throw fieldError('mobile_phone', 'verified_phone_required');
  if (p.scheduled_at && (p.kind !== 'VISIT_INTENT' || Date.parse(p.scheduled_at) < Date.parse(p.occurred_at)))
    throw fieldError('scheduled_at', 'invalid_visit_schedule');
  const args = {
    event_id: p.event_id.toLowerCase(), mobile_e164: raw ? agentPhone(raw, 'mobile_phone') : null, ...(email ? { email } : {}),
    kind: p.kind, occurred_at: new Date(p.occurred_at).toISOString(), note: p.note.trim(),
    name: p.name ?? null, product_interest: p.product_interest ?? null, budget_cents: p.budget_cents ?? null,
    expected_purchase_date: p.expected_purchase_date ?? null, scheduled_at: p.scheduled_at ? new Date(p.scheduled_at).toISOString() : null,
  };
  const r = await aq(c, 'whatsapp_lead_signal_create', [await hashed(args)]) as { replayed: boolean };
  return ok(c, r, r.replayed ? 200 : 201);
});
route('POST', '/agent/v1/visits', async (c) => {
  const p = await body(c, S.agentVisit);
  const args = { event_id: p.event_id.toLowerCase(), mobile_e164: agentPhone(p.mobile_phone, 'mobile_phone'), name: p.name?.trim() ?? null,
    scheduled_at: p.scheduled_at, note: p.note ?? null, interest_product_id: p.interest_product_id ?? null };
  const r = await aq(c, 'agent_visit_create', [await hashed(args)]) as { replayed: boolean };
  return ok(c, r, r.replayed ? 200 : 201);
});
route('PATCH', '/agent/v1/visits/{id}', async (c) => ok(c, await aq(c, 'agent_visit_update', [c.params.id, await body(c, S.agentVisitPatch)])));
route('POST', '/agent/v1/charges', async (c) => {
  const p = await body(c, S.agentCharge);
  if (p.url && !/^https:\/\//.test(p.url)) throw fieldError('url', 'https_required');
  const args = { event_id: p.event_id.toLowerCase(), mobile_e164: agentPhone(p.mobile_phone, 'mobile_phone'), name: p.name?.trim() ?? null,
    kind: p.kind, provider: p.provider.trim().toLowerCase(), external_id: p.external_id ?? null, amount_cents: p.amount_cents,
    description: p.description.trim(), url: p.url ?? null, product_id: p.product_id ?? null };
  const r = await aq(c, 'agent_charge_create', [await hashed(args)]) as { replayed: boolean };
  return ok(c, r, r.replayed ? 200 : 201);
});
route('POST', '/agent/v1/charges/status', async (c) => {
  const p = await body(c, S.agentChargeUpdate);
  if (!p.id && !(p.provider && p.external_id)) throw fieldError('id', 'id_or_provider_external_id_required');
  return ok(c, await aq(c, 'agent_charge_update', [{ ...p, provider: p.provider?.trim().toLowerCase() }]));
});
route('GET', '/agent/v1/charges', async (c) => ok(c, await aq(c, 'agent_charge_list', [agentPhone(c.url.searchParams.get('phone') ?? '', 'phone')])));

// ---------------------------------------------------------------- visitas, cobranças da IA e relatório (humanos)
function rangeParams(c: Ctx) {
  const from = c.url.searchParams.get('from'); const to = c.url.searchParams.get('to');
  return { from: from ? `${date(from, 'from')}T03:00:00Z` : null, to: to ? `${date(to, 'to')}T03:00:00Z` : null };
}
route('GET', '/api/v1/visits', async (c) => {
  const st = c.url.searchParams.get('state');
  return ok(c, await q(c, 'visit_list', [{ ...rangeParams(c), state: st && ['SCHEDULED', 'ATTENDED', 'NO_SHOW', 'CANCELLED'].includes(st) ? st : null }]));
});
route('POST', '/api/v1/visits/{id}/state', async (c) => command(c, 'visit.state', 'visit_set_state', [c.params.id, await body(c, S.visitState)]));
route('GET', '/api/v1/ai-charges', async (c) => ok(c, await q(c, 'ai_charge_list', [rangeParams(c)])));
route('POST', '/api/v1/ai-charges/{id}/review', async (c) => command(c, 'ai_charge.review', 'ai_charge_review', [c.params.id, await body(c, S.aiChargeReview)]));
route('GET', '/api/v1/reports/ai', async (c) => ok(c, await q(c, 'ai_report', [rangeParams(c)])));
route('GET', '/api/v1/reports/whatsapp', async (c) => ok(c, await q(c, 'whatsapp_lead_report', [rangeParams(c)])));
route('GET', '/api/v1/reports/whatsapp/suspects', async (c) => ok(c, await q(c, 'karen_suspect_sales', [rangeParams(c)])));
route('GET', '/api/v1/whatsapp-signals', async (c) => ok(c, await q(c, 'whatsapp_signal_list', [rangeParams(c)])));
route('POST', '/api/v1/admin/ai-commission-rules', async (c) => command(c, 'ai_commission.rule', 'ai_commission_rule_create', [await body(c, S.aiCommissionRule)], 201));

// ---------------------------------------------------------------- loja e cupom
route('GET', '/api/v1/store', async (c) => ok(c, await q(c, 'store_get')));
route('PATCH', '/api/v1/admin/store', async (c) => {
  const p = await body(c, S.storeUpdate);
  if (p.paper_width_mm !== 58 && p.paper_width_mm !== 80) throw fieldError('paper_width_mm', 'must_be_58_or_80');
  return command(c, 'store.update', 'store_update', [p]);
});
route('GET', '/api/v1/orders/{id}/receipt', async (c) => ok(c, await q(c, 'order_receipt_print', [c.params.id])));

// ---------------------------------------------------------------- venda rápida e caixa do dia
route('POST', '/api/v1/quick-sales', async (c) => command(c, 'sale.quick', 'quick_sale', [await body(c, S.quickSale)], 201));
route('POST', '/api/v1/orders/{id}/receipts', async (c) => command(c, 'order.receive', 'order_receive', [c.params.id, await body(c, S.orderReceive)], 201));
route('GET', '/api/v1/orders/{id}/receipts', async (c) => ok(c, await q(c, 'order_receipts', [c.params.id])));
route('GET', '/api/v1/cash', async (c) => {
  const d = c.url.searchParams.get('date');
  return ok(c, await q(c, 'cash_day', [d ? date(d, 'date') : null]));
});
route('POST', '/api/v1/cash/open', async (c) => command(c, 'cash.open', 'cash_open', [await body(c, S.cashOpen)]));
route('POST', '/api/v1/cash/entries', async (c) => command(c, 'cash.entry', 'cash_entry_create', [await body(c, S.cashEntry)], 201));
route('POST', '/api/v1/cash/entries/{id}/reversal', async (c) => command(c, 'cash.reverse', 'cash_entry_reverse', [c.params.id, await body(c, S.reasonOnly)]));
route('POST', '/api/v1/cash/close', async (c) => command(c, 'cash.close', 'cash_close', [await body(c, S.cashClose)]));
route('POST', '/api/v1/cash/reopen', async (c) => command(c, 'cash.reopen', 'cash_reopen', [{}]));

// ---------------------------------------------------------------- importação de contatos
route('GET', '/api/v1/imports/contacts', async (c) => ok(c, await q(c, 'import_batch_list')));
route('POST', '/api/v1/imports/contacts', async (c) => {
  const p = await body(c, S.contactImport);
  const { valid, invalid } = S.normalizeImportRows(p.rows as Array<Record<string, unknown>>);
  const res = await command(c, 'contact.import', 'contact_import', [{ batch_id: p.batch_id, file_name: p.file_name ?? null,
    owner_id: p.owner_id ?? null, rows: valid, invalid_count: invalid.length }], 200,
    (b) => ({ ...(b as object), invalid }));
  return res;
});

// ---------------------------------------------------------------- webhooks de saída (n8n etc.)
route('GET', '/api/v1/admin/webhooks', async (c) => ok(c, await q(c, 'webhook_list')));
route('POST', '/api/v1/admin/webhooks', async (c) => {
  const p = await body(c, S.webhookCreate);
  if (!isSafeWebhookUrl(p.url)) throw fieldError('url', 'https_public_url_required');
  const raw = new Uint8Array(32); crypto.getRandomValues(raw);
  const secret = 'whsec_' + [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
  const res = await command(c, 'webhook.create', 'webhook_create', [{ name: p.name.trim(), url: p.url, events: p.events, secret }], 201);
  if (res.headers.get('idempotent-replayed')) return res;
  const { data } = (await res.json()) as { data: Record<string, unknown> };
  return ok(c, { ...data, secret }, 201);
});
route('POST', '/api/v1/admin/webhooks/{id}/active', async (c) =>
  command(c, 'webhook.active', 'webhook_set_active', [c.params.id, await body(c, S.webhookActive)]));

// ---------------------------------------------------------------- desenvolvimento local
route('POST', '/api/v1/dev/login', async (c) => {
  if (c.deps.environment !== 'local' || !c.deps.devLogin) throw new ApiError('NOT_FOUND');
  const raw = (await readJson(c.req)) as { email?: unknown };
  if (typeof raw?.email !== 'string') throw fieldError('email', 'required');
  const r = await c.deps.devLogin(normalizeEmail(raw.email));
  if (!r) throw new ApiError('PERMISSION_DENIED', { reason: 'no_profile_for_email' });
  return ok(c, r);
});

// ---------------------------------------------------------------- despacho
export function createApp(deps: AppDeps) {
  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const requestId = crypto.randomUUID();
    const base: Ctx = { req, url, params: {}, requestId, deps };
    let methodMismatch = false;
    for (const r of routes) {
      const m = r.pattern.exec(url.pathname);
      if (!m) continue;
      if (r.method !== req.method) {
        methodMismatch = true;
        continue;
      }
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1].toLowerCase()]));
      try {
        return await r.handler({ ...base, params });
      } catch (e) {
        return errorResponse(base, e);
      }
    }
    return errorResponse(base, methodMismatch ? new ApiError('BAD_REQUEST', { reason: 'method_not_allowed' }) : new ApiError('NOT_FOUND'));
  };
}

function errorResponse(c: Ctx, e: unknown) {
  const err = e instanceof ApiError ? e : new ApiError('INTERNAL_ERROR', { reason: `unhandled_${(e as Error)?.name ?? 'unknown'}` });
  if (!(e instanceof ApiError)) console.error('unhandled', c.requestId, (e as Error)?.name);
  const extra: Record<string, string> = err.code === 'RATE_LIMITED' ? { 'retry-after': '60' } : {};
  return json(c, err.status, { code: err.code, message: err.message, details: err.details, request_id: c.requestId }, extra);
}
