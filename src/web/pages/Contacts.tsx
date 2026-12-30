import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, describeError, fieldOf } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Dialog, Empty, ErrorBox, Field, Icon, Loading, Status, formatDateOnly, formatInstant, formatPhone, useLoad, waLink, Select, Thumb } from '../components/ui';
import { useSession } from '../session';
import { KarenCard } from './KarenCard';
import { ContactAssociates } from './ContactAssociates';

const ADDRESS_FIELDS = [
  ['postal_code', 'CEP', 9], ['street', 'Logradouro', 200], ['number', 'Número', 20],
  ['complement', 'Complemento', 100], ['district', 'Bairro', 100], ['city', 'Cidade', 100], ['state', 'UF', 2],
] as const;
type Address = Partial<Record<(typeof ADDRESS_FIELDS)[number][0], string>>;
const TAXPAYER_LABEL = { '1': 'Contribuinte', '2': 'Contribuinte isento', '9': 'Não contribuinte' };
const TAX_REGIME_LABEL = { '1': 'Simples Nacional', '2': 'Simples Nacional – excesso de sublimite', '3': 'Regime normal', '4': 'MEI' };
type TaxDetails = {
  state_registration?: string; state_registration_exempt?: boolean; invoice_email?: string;
  taxpayer_code?: keyof typeof TAXPAYER_LABEL; tax_regime_code?: keyof typeof TAX_REGIME_LABEL;
};
const CONTACT_ROLE_LABEL: Record<string, string> = {
  CUSTOMER: 'Cliente', SUPPLIER: 'Fornecedor', SALESPERSON: 'Vendedor', CARRIER: 'Transportador', OTHER: 'Outro',
};

export type Contact = {
  id: string; name: string; person_type: 'PF' | 'PJ' | null; trade_name: string | null; mobile_phone: string | null; phone: string | null;
  cpf: string | null; cnpj: string | null; email: string | null; notes: string | null; owner_id: string | null; owner_name: string | null;
  birthday: { day: number; month: number; year: number | null } | null; roles: string[]; version: number; created_at: string;
  migration_pending: boolean;
  address?: Address | null;
  billing_address?: Address | null;
  tax_details?: TaxDetails | null;
};
type ContactDetail = Contact & {
  status?: DirectoryContact['status'];
  opportunities: Array<{ id: string; title: string; stage_name: string; stage_kind: string; updated_at: string }>;
  activities: Array<{ id: string; kind: string; body: string; due_at: string | null; completed_at: string | null; author_name: string; created_at: string }>;
  possible_duplicates: Array<{ id: string; name: string; matched_on: string[] }>;
};

const maskCpf = (c: string | null) => (c ? `•••.${c.slice(3, 6)}.•••-${c.slice(9)}` : '—');
const formatAddress = (a: Address | null | undefined) => a && [
  [a.street, a.number].filter(Boolean).join(', '), a.complement, a.district,
  [a.city, a.state].filter(Boolean).join(' – '), a.postal_code,
].filter(Boolean).join(' · ');

type DirectoryContact = Contact & { status: 'active' | 'inactive' | 'deleted' };

const DIRECTORY_TYPES = [
  ['', 'Todos'], ['CUSTOMER', 'Clientes'], ['buyers', 'Compradores'], ['SUPPLIER', 'Fornecedores'],
  ['SALESPERSON', 'Vendedores'], ['CARRIER', 'Transportadoras'], ['OTHER', 'Outros'],
] as const;

export function ContactsPage({ supplierOnly = false }: { supplierOnly?: boolean }) {
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [query, setQuery] = useState({ name: '', city: '' });
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('active');
  const [sort, setSort] = useState('');
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [creating, setCreating] = useState(false);
  const { session } = useSession();
  const nav = useNavigate();
  const params = new URLSearchParams({ limit: '50', status });
  const cursor = pages[pages.length - 1];
  if (query.name) params.set('q', query.name);
  if (query.city) params.set('city', query.city);
  if (role === 'buyers') params.set('buyers', 'true');
  else if (supplierOnly || role) params.set('role', supplierOnly ? 'SUPPLIER' : role);
  if (sort) params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  const url = '/api/v1/contacts?' + params.toString();
  const list = useLoad(() => api.page<DirectoryContact>(url), [url]);
  const rows = list.data?.data ?? [];
  const total = list.data?.page.total;
  const next = list.data?.page.next_cursor;
  const filtered = !!(query.name || query.city || role || status !== 'active');

  return (
    <>
      <PageHead title={supplierOnly ? 'Fornecedores' : 'Contatos'} subtitle={supplierOnly ? undefined : 'Cadastros e histórico de relacionamento com a loja.'}>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" /> {supplierOnly ? 'Novo fornecedor' : 'Novo contato'}</button>
      </PageHead>
      <section className="contact-directory" aria-label="Lista de contatos">
        {!supplierOnly && <div className="contact-types" role="group" aria-label="Filtrar contatos">
          {DIRECTORY_TYPES.filter(([type]) => type !== 'SUPPLIER' || session?.permissions.includes('suppliers.read')).map(([type, label]) => (
            <button key={type} type="button" className="btn" aria-pressed={role === type} onClick={() => { setRole(type); setPages([null]); }}>{label}</button>
          ))}
        </div>}
        {role === 'buyers' && <p className="contact-filter-note subtle">Contatos com venda confirmada no Ninebike.</p>}
        <form className="toolbar contact-filters" role="search" onSubmit={(e) => {
          e.preventDefault(); setPages([null]); setQuery({ name: name.trim(), city: city.trim() });
        }}>
          <Field label="Buscar contato">{(p) => <input {...p} className="input" type="search"
            placeholder="Nome, código, CPF/CNPJ ou telefone" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Cidade">{(p) => <input {...p} className="input" type="search" placeholder="Todas as cidades"
            value={city} onChange={(e) => setCity(e.target.value)} />}</Field>
          <Field label="Situação">{(p) => <Select {...p} className="input" value={status}
            onChange={(e) => { setStatus(e.target.value); setPages([null]); }}>
            <option value="active">Ativos</option><option value="all">Todas</option>
            <option value="inactive">Inativos</option><option value="deleted">Excluídos</option>
            <option value="review">Celular a revisar</option>
          </Select>}</Field>
          <Field label="Ordenar por">{(p) => <Select {...p} className="input" value={sort}
            onChange={(e) => { setSort(e.target.value); setPages([null]); }}>
            <option value="">Mais recentes</option><option value="name">Nome A–Z</option>
          </Select>}</Field>
          <button className="btn"><Icon name="search" /> Buscar</button>
        </form>
        {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !rows.length ? (
          <Empty title={role === 'buyers' ? 'Nenhum comprador encontrado.' : filtered ? 'Nenhum cadastro com esses filtros.' : supplierOnly ? 'Nenhum fornecedor ativo.' : 'Nenhum contato ativo.'}>
            {filtered ? <button type="button" className="btn" onClick={() => {
              setName(''); setCity(''); setQuery({ name: '', city: '' }); setRole(''); setStatus('active'); setPages([null]);
            }}>Limpar filtros</button> : pages.length > 1 ? <button className="btn" onClick={() => setPages([null])}>Voltar à primeira página</button>
              : <button className="btn" onClick={() => setCreating(true)}>{supplierOnly ? 'Cadastrar fornecedor' : 'Cadastrar contato'}</button>}
          </Empty>
        ) : (
          <>
            <div className="table-wrap contact-table" tabIndex={0} role="region" aria-label="Tabela de contatos">
              <table className="table">
                <thead><tr><th scope="col">Nome</th><th scope="col">CPF/CNPJ</th><th scope="col">Cidade</th>
                  <th scope="col">Telefone e e-mail</th><th scope="col">Tipo</th><th scope="col">Situação</th></tr></thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id}>
                      <td><Link className="row-link" to={'/app/contatos/' + c.id}>{c.name}</Link>
                        {c.trade_name && <div className="subtle">{c.trade_name}</div>}
                      </td>
                      <td className="mono">{c.cnpj ?? maskCpf(c.cpf)}</td>
                      <td>{[c.address?.city, c.address?.state].filter(Boolean).join(' – ') || '—'}</td>
                      <td className="mono">{formatPhone(c.mobile_phone || c.phone)}{c.email && <div className="subtle">{c.email}</div>}</td>
                      <td>{c.roles.length ? c.roles.map((r) => CONTACT_ROLE_LABEL[r] ?? r).join(', ') : '—'}</td>
                      <td>{c.status === 'inactive' ? <Status tone="neutral">Inativo</Status> : c.status === 'deleted' ? <Status tone="neutral">Excluído</Status>
                        : c.migration_pending ? <Status tone="warn">Celular a revisar</Status> : <Status tone="ok">Ativo</Status>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="contact-pagination">
              <span className="subtle" aria-live="polite">{total === undefined ? 'Página ' + pages.length
                : ((pages.length - 1) * 50 + 1) + '–' + ((pages.length - 1) * 50 + rows.length) + ' de ' + total.toLocaleString('pt-BR')}</span>
              <div>
                <button className="btn btn-sm" disabled={pages.length === 1} onClick={() => setPages(pages.slice(0, -1))}>Anterior</button>
                <button className="btn btn-sm" disabled={!next} onClick={() => next && setPages([...pages, next])}>Próxima</button>
              </div>
            </footer>
          </>
        )}
      </section>
      {supplierOnly ? <SupplierCreateDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => nav('/app/contatos/' + id)} />
        : <ContactCreateDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => nav('/app/contatos/' + id)} />}
    </>
  );
}

export function ContactCreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string, dups: unknown[]) => void }) {
  const [f, setF] = useState({ name: '', mobile_phone: '', cpf: '', email: '', notes: '' });
  const cmd = useCommand();
  const fe = (k: string) => (fieldOf(cmd.error) === k ? describeError(cmd.error) : null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, string> = { name: f.name, mobile_phone: f.mobile_phone };
    for (const k of ['cpf', 'email', 'notes'] as const) if (f[k].trim()) body[k] = f[k];
    const r = await cmd.run<{ id: string; possible_duplicates: unknown[] }>('POST', '/api/v1/contacts', body, { success: 'Contato salvo.' });
    if (r) { setF({ name: '', mobile_phone: '', cpf: '', email: '', notes: '' }); onClose(); onCreated(r.id, r.possible_duplicates); }
  }
  return (
    <Dialog open={open} title="Novo contato" onClose={onClose}>
      <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
        <Field label="Nome" error={fe('name')}>{(p) => <input {...p} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />}</Field>
        <Field label="Celular" error={fe('mobile_phone')}>{(p) => <input {...p} className="input" type="tel" inputMode="tel" placeholder="(11) 98765-4321" value={f.mobile_phone} onChange={(e) => setF({ ...f, mobile_phone: e.target.value })} />}</Field>
        <details className="more">
          <summary>Mais dados (opcionais)</summary>
          <div style={{ display: 'grid', gap: 16, marginTop: 12 }}>
            <div className="form-grid">
              <Field label="CPF" optional error={fe('cpf')}>{(p) => <input {...p} className="input" inputMode="numeric" value={f.cpf} onChange={(e) => setF({ ...f, cpf: e.target.value })} />}</Field>
              <Field label="E-mail" optional error={fe('email')}>{(p) => <input {...p} className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
            </div>
            <Field label="Observação" optional>{(p) => <textarea {...p} className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
          </div>
        </details>
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={cmd.busy}>{cmd.busy ? 'Salvando…' : 'Salvar contato'}</button></div>
      </form>
    </Dialog>
  );
}

export function ContactDetailPage() {
  const { id } = useParams();
  const { session } = useSession();
  const c = useLoad(() => api.get<ContactDetail>(`/api/v1/contacts/${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const cmd = useCommand();
  const statusCommand = useCommand();
  const nav = useNavigate();
  if (c.loading) return <Loading rows={5} />;
  if (c.error || !c.data) return <ErrorBox error={c.error ?? 'Não encontrado'} onRetry={c.reload} />;
  const d = c.data;
  const tax = d.tax_details;
  const isActive = !d.status || d.status === 'active';
  const isCustomer = d.roles.includes('CUSTOMER');
  const statusLabel = isActive ? 'Inativar cadastro' : 'Reativar cadastro';
  async function newOpportunity() {
    const r = await cmd.run<{ id: string }>('POST', '/api/v1/opportunities', { contact_id: d.id }, { success: 'Oportunidade criada em “Novo”.' });
    if (r) nav(`/app/pipeline?abrir=${r.id}`);
  }
  return (
    <>
      <PageHead title={d.name} subtitle={d.roles.map((r) => CONTACT_ROLE_LABEL[r] ?? r).join(' · ')}>
        {d.mobile_phone && <a className="btn" href={waLink(d.mobile_phone)} target="_blank" rel="noreferrer"><Icon name="phone" /> WhatsApp</a>}
        <button className="btn" onClick={() => setEditing(true)}>Editar</button>
        {session?.permissions.includes('suppliers.write') && d.status !== 'deleted' &&
          <button className="btn" onClick={() => { statusCommand.reset(); setChangingStatus(true); }}>{statusLabel}</button>}
        {isCustomer && <Link className="btn" to={`/app/oficina?contato=${d.id}`}>Ordens de serviço</Link>}
        {isActive && isCustomer && <button className="btn btn-primary" onClick={newOpportunity} disabled={cmd.busy}>Nova oportunidade</button>}
      </PageHead>
      {d.possible_duplicates.length > 0 && (
        <div className="alert alert-warn"><strong>Possível cadastro repetido</strong>
          Mesmo dado em: {d.possible_duplicates.map((x, i) => <span key={x.id}>{i > 0 && ', '}<Link to={`/app/contatos/${x.id}`}>{x.name}</Link></span>)}.
          Telefone pode ser compartilhado (família); nada foi mesclado automaticamente.</div>
      )}
      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2>Dados</h2></div>
          <dl className="kv">
            <dt>Situação</dt><dd><Status tone={isActive ? 'ok' : 'neutral'}>{isActive ? 'Ativo' : d.status === 'deleted' ? 'Excluído na origem' : 'Inativo'}</Status></dd>
            <dt>Celular</dt><dd className="mono">{formatPhone(d.mobile_phone)}</dd>
            <dt>E-mail</dt><dd>{d.email ?? '—'}</dd>
            <dt>Tipo</dt><dd>{d.person_type === 'PF' ? 'Pessoa física' : d.person_type === 'PJ' ? 'Pessoa jurídica' : 'Não informado'}</dd>
            <dt>CPF</dt><dd className="mono">{maskCpf(d.cpf)}</dd>
            {d.cnpj && <><dt>CNPJ</dt><dd className="mono">{d.cnpj}</dd></>}
            <dt>Aniversário</dt><dd>{d.birthday ? `${String(d.birthday.day).padStart(2, '0')}/${String(d.birthday.month).padStart(2, '0')}${d.birthday.year ? `/${d.birthday.year}` : ''}` : '—'}</dd>
            <dt>Responsável</dt><dd>{d.owner_name ?? '—'}</dd>
            <dt>Observação</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{d.notes ?? '—'}</dd>
            <dt>Endereço</dt><dd>{formatAddress(d.address) || '—'}</dd>
            {d.billing_address && <><dt>Endereço de cobrança</dt><dd>{formatAddress(d.billing_address) || '—'}</dd></>}
            {(tax?.state_registration || tax?.state_registration_exempt) && <><dt>Inscrição estadual</dt><dd>{tax.state_registration_exempt ? 'Isento' : tax.state_registration}</dd></>}
            {tax?.taxpayer_code && <><dt>Contribuinte de ICMS</dt><dd>{TAXPAYER_LABEL[tax.taxpayer_code]}</dd></>}
            {tax?.tax_regime_code && <><dt>Regime tributário</dt><dd>{TAX_REGIME_LABEL[tax.tax_regime_code]}</dd></>}
            {tax?.invoice_email && <><dt>E-mail para notas fiscais</dt><dd>{tax.invoice_email}</dd></>}
          </dl>
        </section>
        <section className="card">
          <div className="card-head"><h2>Oportunidades</h2></div>
          {d.opportunities.length === 0 ? <p className="muted">Nenhuma oportunidade.</p> : (
            <ul className="timeline">{d.opportunities.map((o) => (
              <li key={o.id}><span className="dot" /><div><Link to={`/app/pipeline?abrir=${o.id}`}>{o.title}</Link>
                <div className="subtle">{o.stage_name} · atualizado {formatInstant(o.updated_at)}</div></div></li>))}</ul>
          )}
          <div className="card-head" style={{ marginTop: 24 }}><h3>Atividades</h3></div>
          {d.activities.length === 0 ? <p className="muted">Sem atividades registradas.</p> : (
            <ul className="timeline">{d.activities.map((a) => (
              <li key={a.id}><span className="dot" /><div><div style={{ whiteSpace: 'pre-wrap' }}>{a.body}</div>
                <div className="subtle">{KIND[a.kind]} · {a.author_name} · {formatInstant(a.created_at)}{a.due_at ? ` · retorno ${formatInstant(a.due_at)}` : ''}</div></div></li>))}</ul>
          )}
        </section>
      </div>
      {session?.permissions.includes('ai.manage') && <KarenCard contactId={d.id} />}
      <ContactAssociates key={d.id} contactId={d.id} supplier={d.roles.includes('SUPPLIER')} />
      {editing && <ContactEditDialog open contact={d} canEditFullContact={!!session?.permissions.includes('suppliers.write')} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); c.reload(); }} />}
      {changingStatus && <Dialog open title={statusLabel} onClose={() => setChangingStatus(false)}>
        <form className="form-grid" onSubmit={async (e) => {
          e.preventDefault();
          const reason = new FormData(e.currentTarget).get('reason');
          if (await statusCommand.run('POST', `/api/v1/contacts/${d.id}/status`, {
            reason, expected_version: d.version, status: isActive ? 'inactive' : 'active',
          }, { success: isActive ? 'Cadastro inativado.' : 'Cadastro reativado.' })) {
            setChangingStatus(false); c.reload();
          }
        }}>
          <p className="field-span">{isActive ? 'O histórico fica disponível. O cadastro sai das buscas de novos atendimentos e vendas.' : 'O cadastro volta às buscas e pode ser usado em novas operações.'}</p>
          <div className="field-span"><Field label="Motivo">{(p) => <textarea {...p} name="reason" className="input" required maxLength={300} />}</Field></div>
          {statusCommand.error != null && <div className="alert alert-danger field-span" role="alert">{describeError(statusCommand.error)}</div>}
          <div className="form-actions field-span"><button type="button" className="btn" onClick={() => setChangingStatus(false)}>Voltar</button>
            <button className="btn btn-primary" disabled={statusCommand.busy}>{statusLabel}</button></div>
        </form>
      </Dialog>}
    </>
  );
}
export const KIND: Record<string, string> = { NOTE: 'Anotação', CALL: 'Contato registrado', TASK: 'Tarefa' };

function AddressFields({ value, onChange, error }: {
  value: Address; onChange: (value: Address) => void; error: (key: string) => string | null;
}) {
  return <div className="form-grid">{ADDRESS_FIELDS.map(([key, label, maxLength]) => (
    <Field key={key} label={label} optional error={error(key)}>{(p) => (
      <input {...p} className="input" maxLength={maxLength} value={value[key] ?? ''}
        onChange={(e) => onChange({ ...value, [key]: key === 'state' ? e.target.value.toUpperCase() : e.target.value })} />
    )}</Field>
  ))}</div>;
}

function cleanedAddress(value: Address | null | undefined) {
  const entries = ADDRESS_FIELDS.flatMap(([key]) => {
    const field = value?.[key]?.trim();
    return field ? [[key, field]] : [];
  });
  return entries.length ? Object.fromEntries(entries) : null;
}

function ContactEditDialog({ open, contact, canEditFullContact, onClose, onSaved }: { open: boolean; contact: Contact; canEditFullContact: boolean; onClose: () => void; onSaved: () => void }) {
  const init = () => ({
    name: contact.name, mobile_phone: formatPhone(contact.mobile_phone).replace('—', ''), cpf: contact.cpf ?? '', email: contact.email ?? '',
    notes: contact.notes ?? '', person_type: contact.person_type ?? '', bday: contact.birthday ? `${contact.birthday.day}/${contact.birthday.month}${contact.birthday.year ? `/${contact.birthday.year}` : ''}` : '',
    cnpj: contact.cnpj ?? '', trade_name: contact.trade_name ?? '', phone: contact.phone ?? '',
  });
  const [f, setF] = useState(init);
  const [address, setAddress] = useState<Address>(contact.address ?? {});
  const [billingAddress, setBillingAddress] = useState<Address>(contact.billing_address ?? {});
  const [tax, setTax] = useState<TaxDetails>(contact.tax_details ?? {});
  const [bErr, setBErr] = useState<string | null>(null);
  const cmd = useCommand();
  const fe = (k: string) => (fieldOf(cmd.error) === k ? describeError(cmd.error) : null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBErr(null);
    const body: Record<string, unknown> = { expected_version: contact.version };
    const init0 = init();
    const changed = (k: keyof typeof f) => f[k] !== init0[k];
    if (changed('name')) body.name = f.name;
    if (changed('mobile_phone')) body.mobile_phone = f.mobile_phone.trim() || null;
    for (const k of ['cpf', 'email', 'notes'] as const) if (changed(k)) body[k] = f[k].trim() || null;
    if (changed('person_type')) body.person_type = f.person_type || null;
    if (canEditFullContact) {
      for (const k of ['cnpj', 'trade_name', 'phone'] as const) if (changed(k)) body[k] = f[k].trim() || null;
      for (const [key, value] of [['address', address], ['billing_address', billingAddress]] as const) {
        const cleaned = cleanedAddress(value);
        if (JSON.stringify(cleaned) !== JSON.stringify(cleanedAddress(contact[key]))) body[key] = cleaned;
      }
      const cleanedTax = {
        state_registration: tax.state_registration_exempt ? undefined : tax.state_registration?.trim() || undefined,
        state_registration_exempt: tax.state_registration_exempt || undefined,
        taxpayer_code: tax.taxpayer_code, tax_regime_code: tax.tax_regime_code,
        invoice_email: tax.invoice_email?.trim() || undefined,
      };
      if (Object.keys(cleanedTax).some((key) => {
        const k = key as keyof TaxDetails;
        return (cleanedTax[k] || undefined) !== (contact.tax_details?.[k] || undefined);
      })) body.tax_details = Object.values(cleanedTax).some(Boolean) ? cleanedTax : null;
    }
    if (changed('bday')) {
      if (!f.bday.trim()) body.birthday = null;
      else {
        const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(f.bday.trim());
        if (!m) { setBErr('Use dia/mês ou dia/mês/ano, por exemplo 25/12 ou 25/12/1990.'); return; }
        body.birthday = { day: Number(m[1]), month: Number(m[2]), ...(m[3] ? { year: Number(m[3]) } : {}) };
      }
    }
    if (Object.keys(body).length === 1) { onClose(); return; }
    if (await cmd.run('PATCH', `/api/v1/contacts/${contact.id}`, body, { success: 'Contato atualizado.' })) onSaved();
  }
  return (
    <Dialog open={open} title="Editar contato" onClose={onClose}>
      <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
        {!!cmd.error && fieldOf(cmd.error) === undefined && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
        <Field label="Nome" error={fe('name')}>{(p) => <input {...p} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <div className="form-grid">
          <Field label="Celular" optional={contact.migration_pending || !contact.roles.includes('CUSTOMER')} error={fe('mobile_phone')}>{(p) => <input {...p} className="input" type="tel" value={f.mobile_phone} onChange={(e) => setF({ ...f, mobile_phone: e.target.value })} />}</Field>
          <Field label="E-mail" optional error={fe('email')}>{(p) => <input {...p} className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
          <Field label="Tipo de pessoa" optional help="Aniversariantes listam só Pessoa física confirmada." error={fe('person_type')}>
            {(p) => <Select {...p} className="input" value={f.person_type} onChange={(e) => setF({ ...f, person_type: e.target.value })}>
              <option value="">Não informado</option><option value="PF">Pessoa física</option><option value="PJ">Pessoa jurídica</option></Select>}
          </Field>
          <Field label="CPF" optional error={fe('cpf')}>{(p) => <input {...p} className="input" inputMode="numeric" value={f.cpf} onChange={(e) => setF({ ...f, cpf: e.target.value })} />}</Field>
          <Field label="Aniversário" optional help="dia/mês, ano se souber" error={bErr ?? fe('birthday')}>{(p) => <input {...p} className="input" placeholder="25/12" value={f.bday} onChange={(e) => setF({ ...f, bday: e.target.value })} />}</Field>
          {canEditFullContact && <>
            <Field label="CNPJ" optional error={fe('cnpj')}>{(p) => <input {...p} className="input" inputMode="numeric" value={f.cnpj} onChange={(e) => setF({ ...f, cnpj: e.target.value })} />}</Field>
            <Field label="Nome fantasia" optional>{(p) => <input {...p} className="input" value={f.trade_name} onChange={(e) => setF({ ...f, trade_name: e.target.value })} />}</Field>
            <Field label="Telefone fixo" optional>{(p) => <input {...p} className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
          </>}
        </div>
        {canEditFullContact && <>
          <details className="more">
            <summary>Endereço</summary>
            <AddressFields value={address} onChange={setAddress} error={(key) => fe(`address.${key}`)} />
          </details>
          <details className="more">
            <summary>Endereço de cobrança</summary>
            <p className="subtle">Preencha quando a cobrança usar outro endereço.</p>
            <AddressFields value={billingAddress} onChange={setBillingAddress} error={(key) => fe(`billing_address.${key}`)} />
          </details>
          <details className="more">
            <summary>Dados fiscais</summary>
            <div className="form-grid">
              <Field label="Inscrição estadual" optional error={fe('tax_details.state_registration')}>{(p) => (
                <input {...p} className="input" maxLength={30} disabled={tax.state_registration_exempt} value={tax.state_registration_exempt ? '' : tax.state_registration ?? ''}
                  onChange={(e) => setTax({ ...tax, state_registration: e.target.value })} />
              )}</Field>
              <label className="check"><input type="checkbox" checked={tax.state_registration_exempt ?? false}
                onChange={(e) => setTax({ ...tax, state_registration_exempt: e.target.checked })} /> Isento de inscrição estadual</label>
              <Field label="Contribuinte de ICMS" optional error={fe('tax_details.taxpayer_code')}>{(p) => (
                <Select {...p} className="input" value={tax.taxpayer_code ?? ''}
                  onChange={(e) => setTax({ ...tax, taxpayer_code: (e.target.value || undefined) as TaxDetails['taxpayer_code'] })}>
                  <option value="">Não informado</option>
                  {Object.entries(TAXPAYER_LABEL).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                </Select>
              )}</Field>
              <Field label="Regime tributário" optional error={fe('tax_details.tax_regime_code')}>{(p) => (
                <Select {...p} className="input" value={tax.tax_regime_code ?? ''}
                  onChange={(e) => setTax({ ...tax, tax_regime_code: (e.target.value || undefined) as TaxDetails['tax_regime_code'] })}>
                  <option value="">Não informado</option>
                  {Object.entries(TAX_REGIME_LABEL).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                </Select>
              )}</Field>
              <Field label="E-mail para notas fiscais" optional error={fe('tax_details.invoice_email')}>{(p) => (
                <input {...p} className="input" type="email" maxLength={254} value={tax.invoice_email ?? ''}
                  onChange={(e) => setTax({ ...tax, invoice_email: e.target.value })} />
              )}</Field>
            </div>
          </details>
        </>}
        <Field label="Observação" optional>{(p) => <textarea {...p} className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={cmd.busy}>Salvar alterações</button></div>
      </form>
    </Dialog>
  );
}

export function SuppliersPage() {
  return <ContactsPage supplierOnly />;
}

function SupplierCreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ name: '', person_type: 'PJ', cnpj: '', cpf: '', email: '', mobile_phone: '' });
  const cmd = useCommand();
  const fe = (k: string) => (fieldOf(cmd.error) === k ? describeError(cmd.error) : null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, string> = { name: f.name, person_type: f.person_type };
    for (const k of ['cnpj', 'cpf', 'email', 'mobile_phone'] as const) if (f[k].trim()) body[k] = f[k];
    const saved = await cmd.run<{ id: string }>('POST', '/api/v1/suppliers', body, { success: 'Fornecedor salvo.' });
    if (saved) { setF({ name: '', person_type: 'PJ', cnpj: '', cpf: '', email: '', mobile_phone: '' }); onCreated(saved.id); }
  }
  return (
      <Dialog open={open} title="Novo fornecedor" onClose={onClose}>
        <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
          <Field label="Nome ou razão social" error={fe('name')}>{(p) => <input {...p} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
          <Field label="Tipo" error={fe('person_type')}>{(p) => <Select {...p} className="input" value={f.person_type} onChange={(e) => setF({ ...f, person_type: e.target.value })}><option value="PJ">Pessoa jurídica</option><option value="PF">Pessoa física</option></Select>}</Field>
          <div className="form-grid">
            {f.person_type === 'PJ'
              ? <Field label="CNPJ" optional error={fe('cnpj')}>{(p) => <input {...p} className="input" value={f.cnpj} onChange={(e) => setF({ ...f, cnpj: e.target.value })} />}</Field>
              : <Field label="CPF" optional error={fe('cpf')}>{(p) => <input {...p} className="input" value={f.cpf} onChange={(e) => setF({ ...f, cpf: e.target.value })} />}</Field>}
            <Field label="E-mail" optional error={fe('email')}>{(p) => <input {...p} className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
            <Field label="Celular" optional error={fe('mobile_phone')}>{(p) => <input {...p} className="input" value={f.mobile_phone} onChange={(e) => setF({ ...f, mobile_phone: e.target.value })} />}</Field>
          </div>
          <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={cmd.busy}>Salvar fornecedor</button></div>
        </form>
      </Dialog>
  );
}

export function BirthdaysPage() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const nextMonth = (() => { const [y, m] = today.split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; })();
  const [mode, setMode] = useState<'day' | 'month' | 'range'>('month');
  const [range, setRange] = useState({ from: today, to: addDays(today, 7) });
  const period = mode === 'day' ? { from: today, to: addDays(today, 1) } : mode === 'month' ? { from: monthStart, to: nextMonth } : { from: range.from, to: addDays(range.to, 1) };
  const list = useLoad(() => api.get<{ data: Array<{ contact_id: string; name: string; mobile_phone: string; owner_name: string; occurrence_date: string | null; leap_exception: boolean; day: number; month: number; age: number | null }>; pending_person_type: number }>(
    `/api/v1/contacts/birthdays?from=${period.from}&to=${period.to}`), [period.from, period.to]);
  return (
    <>
      <PageHead title="Aniversariantes" />
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Período"><Thumb />
          {(['day', 'month', 'range'] as const).map((m) => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{{ day: 'Hoje', month: 'Este mês', range: 'Intervalo' }[m]}</button>)}
        </div>
        {mode === 'range' && <>
          <Field label="De">{(p) => <input {...p} type="date" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />}</Field>
          <Field label="Até (inclusive)">{(p) => <input {...p} type="date" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />}</Field>
        </>}
      </div>
      {list.data && list.data.pending_person_type > 0 && <div className="alert">
        {list.data.pending_person_type} contato(s) com aniversário mas sem “Pessoa física” confirmada ficam fora da lista até o tipo ser informado.</div>}
      {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data?.data.length ? <Empty title="Nenhum aniversariante no período." /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Data</th><th>Nome</th><th>Celular</th><th className="num">Idade</th><th>Responsável</th></tr></thead>
          <tbody>{list.data.data.map((b) => (
            <tr key={`${b.contact_id}-${b.occurrence_date}`}>
              <td>{b.leap_exception ? <Status tone="warn">29/02 · ano não bissexto</Status> : formatDateOnly(b.occurrence_date)}</td>
              <td><Link className="row-link" to={`/app/contatos/${b.contact_id}`}>{b.name}</Link></td>
              <td className="mono">{b.mobile_phone ? <a href={waLink(b.mobile_phone)} target="_blank" rel="noreferrer">{formatPhone(b.mobile_phone)}</a> : '—'}</td>
              <td className="num">{b.age ?? '—'}</td><td>{b.owner_name}</td></tr>))}</tbody>
        </table></div>
      )}
    </>
  );
}
