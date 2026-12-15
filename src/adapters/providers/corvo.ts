import { ApiError } from '../http/errors.js';
import { isUuid } from '../http/validate.js';

export type InvoiceSnapshot = {
  model: string; nature: string; issuer: { legal_name?: string; cnpj?: string; state?: string; tax_regime?: string; state_registration?: string };
  recipient: { name: string; person_type: 'PF' | 'PJ' | null; cpf: string | null; cnpj: string | null; email: string | null;
    ie_indicator?: string; state_registration?: string; city_code?: string;
    address: { street?: string; number?: string; complement?: string; district?: string; city?: string; state?: string; postal_code?: string } };
  items: Array<{ position: number; description: string; sku: string; ncm: string | null; cfop: string | null; unit: string; quantity: string; unit_price_cents: string; discount_cents: string; total_cents: string; serial_number: string | null }>;
  freight_cents: string; total_cents: string; card_type?: string;
  payment: Array<{ mode: string; principal_cents: string }> | null; additional_info: string | null;
};
export type Dispatch = { id?: string; mode: 'live' | 'test'; company: string; status: string; files?: boolean; error?: string };
export type Invoice = {
  id: string; version: number; snapshot_hash: string; revision: number; snapshot: InvoiceSnapshot; review_state: string;
  approval_current: boolean; official_status: string; dispatch: Dispatch | null; order_cancelled: boolean;
};
type Config = { CORVO_API_KEY?: string; CORVO_COMPANY_ID?: string; CORVO_MODE?: string; ENVIRONMENT: string };
export function corvoFromEnv({ CORVO_API_KEY: key, CORVO_COMPANY_ID: company, CORVO_MODE: mode, ENVIRONMENT }: Config) {
  if (!key || !company || !isUuid(company) || (mode !== 'test' && mode !== 'live')) return;
  if ((mode === 'live') !== (ENVIRONMENT === 'production') || !new RegExp('^corvo_' + mode + '_[0-9a-f]{40}$').test(key)) return;
  return new Corvo(mode, company, key);
}

function invalid(message: string): never { throw new ApiError('VALIDATION_FAILED', {}, message); }
function unavailable(): never {
  throw new ApiError('DEPENDENCY_UNAVAILABLE', {}, 'Sem confirmação do emissor. Atualize a nota e consulte o envio antes de tentar novamente.');
}
const methods: Record<string,string> = { PIX: '17', BOLETO: '15', CASH: '01', TRANSFER: '18' };
export function invoicePayload(d: Invoice, companyId: string) {
  const s = d.snapshot;
  const r = s.recipient;
  const a = r.address ?? {};
  const counter = s.model === '65';
  if (s.issuer.tax_regime !== 'SIMPLES_NACIONAL' || !s.issuer.state_registration || !s.issuer.cnpj)
    invalid('Confira o regime e a inscrição estadual do emitente antes de transmitir.');
  if (counter && (s.issuer.state !== 'SP' || Number(s.freight_cents))) invalid('NFC-e disponível aqui apenas para retirada no balcão em SP.');
  if (!counter && (!/^\d{7}$/.test(r.city_code ?? '') || !r.ie_indicator || (r.ie_indicator === '1' && !r.state_registration)))
    invalid('Preencha o código IBGE, a situação de contribuinte e a inscrição estadual quando aplicável.');
  const payments = (s.payment ?? []).map(p => {
    const tPag = p.mode === 'CARD' ? s.card_type : methods[p.mode];
    if (!tPag) invalid('Confira o meio de pagamento e o tipo de cartão antes de enviar.');
    return { tPag, amount: Number(p.principal_cents) / 100 };
  });
  const sum = s.items.reduce((v,i) => v + Number(i.quantity)*Number(i.unit_price_cents) - Number(i.discount_cents), Number(s.freight_cents));
  if (!Number.isSafeInteger(sum) || sum !== Number(s.total_cents) || sum !== s.payment?.reduce((v,p) => v + Number(p.principal_cents),0))
    invalid('Os itens, o pagamento e o total da nota precisam coincidir.');
  if (Number(s.freight_cents) && s.items.length > 1) invalid('Confira o rateio do frete entre os produtos no emissor antes de prosseguir.');
  return {
    type: counter ? 'nfce' : 'nfe', companyId, externalId: d.id, sendEmail: false,
    ...(counter ? { indPres: 1 } : { natOp: s.nature }),
    recipient: { taxId: r.person_type === 'PJ' ? r.cnpj : r.cpf, name: r.name,
      ...(!counter && { indIeDest: Number(r.ie_indicator), stateRegistration: r.ie_indicator === '1' ? r.state_registration : undefined,
        address: { street: a.street, number: a.number, complement: a.complement || undefined, district: a.district, zip: a.postal_code,
          cityCode: r.city_code, city: a.city, state: a.state } }) },
    items: s.items.map(i => ({ code: i.sku || String(i.position + 1), description: i.description, ncm: i.ncm, cfop: i.cfop,
      unit: i.unit, quantity: Number(i.quantity), unitPrice: Number(i.unit_price_cents)/100, discount: Number(i.discount_cents)/100,
      freight: Number(s.freight_cents)/100 })),
    payments, additionalInfo: s.additional_info || undefined,
  };
}

type Remote = { id: string; externalId?: string; type: string; status: string; companyId?: string; environment?: string; accessKey?: string;
  protocol?: string; series?: number; number?: number; authorizedAt?: string; documentsReady?: boolean; xMotivo?: string;
  lastError?: { code?: string }; taxId?: string; valid?: boolean };
export class Corvo {
  constructor(readonly mode: 'test' | 'live', readonly company: string, private key: string, private http: typeof fetch = fetch) {}
  private async request(path: string, body?: unknown, idempotency?: string, method = body ? 'POST' : 'GET') {
    const r = await this.http('https://api.corvo.tech/v1/' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(6500),
      headers: { 'X-API-Key': this.key, ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) }, body: body ? JSON.stringify(body) : undefined,
    }).catch(unavailable);
    if (r.status === 422 || r.status === 400) {
      const problem = await r.json().catch(() => null) as { details?: {field?: string}[]; code?: string } | null;
      const field = problem?.details?.[0]?.field || problem?.code;
      invalid('O emissor recusou os dados. Confira ' + (field && /^[\w.\[\]]+$/.test(field) ? field : 'a configuração fiscal') + '.');
    }
    if (!r.ok) unavailable();
    return r;
  }
  private async json(path: string, body?: unknown, idempotency?: string, method = body ? 'POST' : 'GET') {
    const r = await this.request(path,body,idempotency,method);
    const data = ((await r.json().catch(unavailable)) as { data: Remote })?.data;
    if (!data) unavailable();
    return data;
  }
  async validate(d: Invoice) {
    const payload = invoicePayload(d,this.company);
    const company = await this.json('companies/' + this.company);
    if (company.id !== this.company || company.taxId?.replace(/\D/g,'') !== d.snapshot.issuer.cnpj) invalid('O CNPJ do emissor difere do rascunho.');
    const preview = await this.json('invoices/validate', payload);
    if (preview.valid !== true) invalid('A validação do emissor falhou.');
  }
  async cancel(id: string, justification: string) {
    await this.request('invoices/' + id + '/cancel', { justification }, 'ninebike-cancel-' + id);
  }
  async issue(d: Invoice) {
    const id = d.dispatch?.id;
    const payload = invoicePayload(d,this.company);
    const key = 'ninebike-' + d.id + '-' + d.revision + '-' + d.snapshot_hash;
    const r = id ? await this.json('invoices/' + id,payload,key,'PUT') : await this.json('invoices',payload,key);
    if (!isUuid(r.id) || (id && r.id !== id) || (r.type && r.type !== payload.type)) unavailable();
    return { id: r.id, status: 'queued' };
  }
  async reconcile(d: Invoice) {
    let id = d.dispatch?.id;
    if (d.dispatch && !id) {
      // Após timeout, apenas localizar a nota. Uma consulta nunca deve emitir.
      const query = new URLSearchParams({ companyId:this.company, externalId:d.id, type:d.snapshot.model==='65'?'nfce':'nfe' });
      const res = await this.request('invoices?' + query);
      const { data } = await res.json().catch(unavailable) as { data: Remote[] };
      if (!Array.isArray(data) || data.length !== 1 || !isUuid(data[0].id)) unavailable();
      id = data[0].id;
    }
    if (!id) unavailable();
    const r = await this.json('invoices/' + id);
    if (id !== r.id || this.company !== r.companyId || this.mode !== r.environment || r.externalId !== d.id ||
        r.type !== (d.snapshot.model === '65' ? 'nfce' : 'nfe')) unavailable();
    if (!r.status) unavailable();
    return { id, status: r.status, accessKey: r.accessKey, protocol: r.protocol, series: r.series, number: r.number,
      authorizedAt: r.authorizedAt, files: !!r.documentsReady, error: r.status === 'rejected' ? r.xMotivo?.slice(0,250) || r.lastError?.code : undefined };
  }
  async file(id: string, format: 'pdf'|'xml') {
    const r = await this.request('invoices/' + id + '/' + format);
    if (!r.headers.get('content-type')?.includes(format)) unavailable();
    return new Response(r.body, { headers: { 'cache-control': 'no-store', 'content-type': 'application/' + format,
      'content-disposition': 'attachment; filename="nota-' + id + '.' + format + '"' } });
  }
}
