// Cliente da API: bearer da sessão da aba, Idempotency-Key estável por intenção e erros do contrato.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? import.meta.env.NEXT_PUBLIC_SUPABASE_URL) as string | undefined;
const SUPABASE_ANON = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) as string | undefined;

// O Supabase remove o fragmento depois de validar o link de convite.
const authFragment = new URLSearchParams(window.location.hash.slice(1));
const authQuery = new URLSearchParams(window.location.search);
const authLinkErrorCode = authFragment.get('error_code') ?? authQuery.get('error_code');
export const authLinkError = authLinkErrorCode === 'otp_expired'
  ? 'Este link de acesso venceu ou já foi usado. Entre com sua senha se já a criou ou peça um novo convite ao proprietário.'
  : authLinkErrorCode || authFragment.has('error') || authQuery.has('error')
    ? 'Não foi possível abrir este link de acesso. Peça um novo convite ao proprietário.'
    : null;
let inviteAccessToken = authFragment.get('type') === 'invite' ? authFragment.get('access_token') : null;
const PASSWORD_SETUP = 'nb-password-setup-user';

/** Supabase Auth oficial com sessão em sessionStorage (por aba). Ausente em dev local → login de desenvolvimento. */
export const supabase: SupabaseClient | null =
  SUPABASE_URL && SUPABASE_ANON
    ? createClient(SUPABASE_URL, SUPABASE_ANON, { auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true } })
    : null;
export const devAuth = !supabase;

export async function verifyCurrentPassword(email: string, password: string): Promise<boolean> {
  if (!SUPABASE_URL || !SUPABASE_ANON) return false;
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(8000),
  });
  // Confirma a senha sem substituir a sessão (e sem perder um segundo fator já verificado).
  const { access_token, user } = await response.json() as { access_token?: string; user?: { email?: string } };
  return response.ok && !!access_token && user?.email?.toLowerCase() === email.toLowerCase();
}

export async function requiresPasswordSetup(userId: string): Promise<boolean> {
  if (!supabase) return false;
  if (inviteAccessToken) {
    const { data } = await supabase.auth.getSession();
    const invited = data.session?.user.id === userId && data.session.access_token === inviteAccessToken;
    inviteAccessToken = null;
    if (invited) sessionStorage.setItem(PASSWORD_SETUP, userId);
  }
  return sessionStorage.getItem(PASSWORD_SETUP) === userId;
}

export function finishPasswordSetup() {
  sessionStorage.removeItem(PASSWORD_SETUP);
}
const DEV_TOKEN = 'nb-dev-token';

export async function accessToken(): Promise<string | null> {
  if (supabase) return (await supabase.auth.getSession()).data.session?.access_token ?? null;
  try {
    return sessionStorage.getItem(DEV_TOKEN);
  } catch {
    return null;
  }
}
export function setDevToken(t: string | null) {
  try {
    if (t) sessionStorage.setItem(DEV_TOKEN, t);
    else sessionStorage.removeItem(DEV_TOKEN);
  } catch {
    /* sessão só em memória */
  }
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) {
    super(message);
  }
}

export type Page<T> = { data: T[]; page: { next_cursor: string | null; has_more: boolean; total?: number } };

let onAuthLost: () => void = () => {};
export const setOnAuthLost = (fn: () => void) => (onAuthLost = fn);

async function request<T>(method: string, path: string, body?: unknown, key?: string): Promise<{ data: T } & Record<string, unknown>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const token = await accessToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new HttpError(0, 'NETWORK', 'Sem conexão com o servidor. Nada foi confirmado; tente de novo.');
  }
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    // Resposta não-JSON (ex.: falha da função na Vercel): mostra o status em vez de falhar em silêncio.
    throw new HttpError(res.status, 'INTERNAL_ERROR', `Servidor respondeu ${res.status} (${res.headers.get('x-vercel-error') ?? 'sem detalhe'}). Veja os logs do deploy.`);
  }
  if (!res.ok) {
    if (res.status === 401) onAuthLost();
    throw new HttpError(res.status, json.code ?? 'INTERNAL_ERROR', json.message ?? 'Erro inesperado.', json.details ?? {});
  }
  return json as { data: T } & Record<string, unknown>;
}

export const api = {
  get: async <T>(path: string) => (await request<T>('GET', path)).data,
  page: async <T>(path: string) => (await request<T[]>('GET', path)) as unknown as Page<T>,
  /** Comando: reusa a mesma chave em retentativas da mesma intenção (rede caiu → servidor devolve o resultado original). */
  send: async <T>(method: 'POST' | 'PATCH', path: string, body: unknown, key: string) => {
    try {
      return (await request<T>(method, path, body, key)).data;
    } catch (e) {
      if (e instanceof HttpError && e.status === 0) return (await request<T>(method, path, body, key)).data; // uma retentativa segura
      throw e;
    }
  },
  publicPost: async <T>(path: string, body: unknown) => (await request<T>('POST', path, body)).data,
};

export const newKey = () => crypto.randomUUID();

const FIELD_LABELS: Record<string, string> = {
  received_on: 'Data do recebimento', amount_cents: 'Valor recebido',
  name: 'Nome', mobile_phone: 'Celular', cpf: 'CPF', cnpj: 'CNPJ', email: 'E-mail', username: 'Nome de usuário', birthday: 'Aniversário',
  person_type: 'Tipo de pessoa', loss_reason: 'Motivo da perda', serial_number: 'Número de série', sku: 'SKU',
  sale_price_cents: 'Preço', unit_ids: 'Unidades', observed_unit_ids: 'Unidades contadas', initial_units: 'Séries',
  'technical_details.gtin': 'Código de barras', 'technical_details.description': 'Descrição complementar',
  'technical_details.net_weight_kg': 'Peso sem embalagem', 'technical_details.gross_weight_kg': 'Peso com embalagem',
  'technical_details.package_width_cm': 'Largura da embalagem', 'technical_details.package_height_cm': 'Altura da embalagem',
  'technical_details.package_length_cm': 'Comprimento da embalagem', 'technical_details.package_diameter_cm': 'Diâmetro da embalagem',
};
const REASONS: Record<string, string> = {
  correction_locked: 'A correção precisa manter o mesmo modelo e emitente.',
  issuer_changed: 'Os dados da loja mudaram. Salve o rascunho e valide de novo.',
  order_cancelled: 'A venda foi cancelada.',
  approval_required: 'Aprove a revisão atual antes de enviar.',
  fiscal_return: 'Há uma devolução vinculada. Confira a situação fiscal antes de emitir.',
  fiscal_in_progress: 'Confira a emissão e o cancelamento da nota antes de cancelar a venda.',
  provider_mismatch: 'O retorno fiscal não corresponde a esta nota. Confira no emissor.',
  return_quantity: 'Confira a quantidade disponível para devolução e atualize a venda.',
  return_receipt_items: 'Defina o destino de todos os itens desta devolução.',
  return_already_processed: 'Esta devolução já foi conferida ou cancelada.',
  return_stock_changed: 'O estoque desse pedido mudou. Atualize a venda antes de continuar.',
  return_not_received: 'Registre a entrada dos itens antes do reembolso.',
  return_already_refunded: 'O reembolso desta devolução já foi registrado.',
  return_requires_paid_order: 'Registre o reembolso apenas para vendas com pagamento integral confirmado no Ninebike.',
  return_refund_balance: 'O valor da devolução excede o total recebido disponível para reembolso.',
  return_cash_method: 'Use dinheiro para registrar uma saída da gaveta.',
  entry_has_return_refund: 'Este lançamento está vinculado a um reembolso e precisa de conciliação antes de ser estornado.',
  order_has_return_request: 'Cancele a solicitação de devolução antes de cancelar o pedido.',
  inactive_order: 'Este pedido já está cancelado.',

  inactive_contact: 'Reative o cadastro antes de iniciar um novo atendimento ou venda.',
  receive_by_installment: 'Registre a baixa da parcela em Contas a receber.',
  buyer_identification_required: 'Venda a partir de R$ 500 precisa do celular ou do e-mail de quem comprou. Escolha o cliente ou cadastre um novo.',
  card_moved_by_karen: 'Este cartão é movido pela Karen e pela venda registrada.',
  charge_already_reviewed: 'Esta cobrança já foi conferida.',
  order_unavailable_for_schedule: 'Este pedido já tem parcelas, tem recebimentos ou está encerrado.',
  installments_exceed_cents: 'O valor é baixo demais para o número de parcelas.',
  due_before_issued: 'A data final precisa ser igual ou posterior à data inicial.',
  cancel_at_order: 'Cancele o parcelamento pelo pedido de origem.',
  workshop_due_before_received: 'A previsão deve ser igual ou posterior à entrada.',
  workshop_discount_exceeds_total: 'O desconto não pode ultrapassar o total da ordem.',
  workshop_order_closed: 'A ordem já foi encerrada.',
  workshop_state_transition: 'Essa mudança de situação não está disponível.',
  workshop_not_commercial: 'Atendimento de oficina não conta como intenção comercial.',
  positive_receipt: 'deve ser maior que zero', receipt_date_invalid: 'deve ser hoje ou uma data anterior',
  external_receipt_only: 'só pode ser informada para recebimento fora do caixa',
  exceeds_order_balance: 'não pode exceder o saldo do pedido',
  has_payments_use_refund_flow: 'Estorne os recebimentos registrados antes de cancelar este pedido.',
  required: 'é obrigatório', invalid_br_mobile: 'deve ser um celular brasileiro com DDD', invalid_cpf: 'é inválido',
  invalid_cnpj: 'é inválido', invalid_email: 'é inválido', invalid_date: 'não é uma data válida', future_date: 'não pode ser no futuro',
  duplicate: 'já está em uso', must_identify_each_unit: 'precisa identificar cada bike', required_valid_br_mobile: 'deve ser um celular válido',
  required_for_supplier: 'é obrigatório para fornecedor', must_list_counted_units: 'precisa marcar exatamente as bikes contadas',
  stage_not_empty: 'Mova as oportunidades antes de arquivar a etapa.', last_stage_of_kind: 'A etapa é a última do seu tipo.',
  last_active_owner: 'Não é possível remover o último proprietário ativo.', opening_not_confirmed: 'A abertura de estoque não foi confirmada.',
  product_archived: 'Produto arquivado.', service_without_stock: 'Serviço não tem controle de estoque.',
  product_type_required: 'Defina se o item é bike, acessório ou serviço antes de restaurar.',
  already_archived: 'Este produto já está fora do catálogo. Atualize a página.',
  not_archived: 'Este produto já está no catálogo. Atualize a página.',
  workshop_delete_imported_history: 'Esta ordem foi importada e faz parte do histórico. Ela não pode ser apagada.',
  workshop_delete_completed: 'Ordens finalizadas não podem ser apagadas.',
  workshop_delete_in_progress: 'O serviço já começou. Use Cancelar ordem e informe o motivo.',
  workshop_delete_not_creator: 'Só quem criou a ordem, a gerência ou o proprietário podem apagá-la.', already_member: 'já pertence à equipe',
  invalid_gtin: 'deve ter 8, 12, 13 ou 14 dígitos', invalid_catalog_measure: 'deve ser maior que zero e ter até três casas decimais (ex.: 12,5)',
  lead_existing_contact: 'Já existe um cadastro com esses dados. Selecione Cliente existente para continuar.',
  choose_contact: 'Cadastre um cliente novo ou escolha um cliente existente.',
};

/** Mensagem humana a partir do erro estável do contrato. */
export function describeError(e: unknown): string {
  if (!(e instanceof HttpError)) return 'Erro inesperado.';
  const f = e.details.field as string | undefined;
  const r = e.details.reason as string | undefined;
  if (r && REASONS[r] && REASONS[r].endsWith('.')) return REASONS[r];
  if (e.code === 'VALIDATION_FAILED' && f) return `${FIELD_LABELS[f] ?? f} ${REASONS[r ?? ''] ?? 'é inválido'}.`;
  return e.message;
}

export const fieldOf = (e: unknown) => (e instanceof HttpError ? (e.details.field as string | undefined) : undefined);
