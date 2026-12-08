import { Fragment, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, describeError } from '../api';
import { useCommand } from '../components/Shell';
import { Dialog, Empty, ErrorBox, Field, Loading, Select, Status, centsToInput, formatCents, formatDateOnly, parseMoneyInput, useLoad } from '../components/ui';
import { useSession } from '../session';

const API = '/api/v1/receivables';
const METHODS = [
  ['PIX', 'Pix'], ['BOLETO', 'Boleto'], ['CREDIT', 'Cartão de crédito'], ['DEBIT', 'Cartão de débito'],
  ['CASH', 'Dinheiro'], ['TRANSFER', 'Transferência'], ['OTHER', 'Outro'],
] as const;
const FREQUENCIES = [
  ['MONTHLY', 'Mensal'], ['WEEKLY', 'Semanal'], ['BIWEEKLY', 'Quinzenal'], ['QUARTERLY', 'Trimestral'],
  ['SEMIANNUAL', 'Semestral'], ['ANNUAL', 'Anual'],
] as const;
const STATES = {
  OPEN: ['warn', 'Em aberto'], PARTIAL: ['info', 'Parcial'], OVERDUE: ['danger', 'Vencida'],
  PAID: ['ok', 'Recebida'], CANCELLED: ['neutral', 'Cancelada'],
} as const;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const methodLabel = (method: string | null) => METHODS.find(([key]) => key === method)?.[1] ?? '—';

type Payment = { id: string; amount_cents: string; received_on: string; method: string; note: string; by: string;
  reversed_at: string | null; reversed_reason: string | null };
type Receivable = { id: string; contact_id: string; customer_name: string; order_id: string | null; order_number: string | null;
  position: number; installments: number; description: string; document_number: string | null; category: string | null;
  preferred_method: string | null; issued_on: string; due_on: string; amount_cents: string; received_cents: string;
  open_cents: string; state: keyof typeof STATES; version: number; cancellation_reason: string | null; payments: Payment[] };
type Order = { id: string; display_number: string; total_cents: string; customer: { name: string } };
type Contact = { id: string; name: string; mobile_phone: string | null };

function MethodOptions() {
  return <>{METHODS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</>;
}

export function Receivables({ orderId }: { orderId: string | null }) {
  const { can } = useSession();
  const operate = can('finance.operate');
  const manage = can('finance.manage');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState(orderId ? '' : 'OPEN');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [method, setMethod] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [pay, setPay] = useState<Receivable | null>(null);
  const [action, setAction] = useState<{ path: string; title: string; expected_version?: number } | null>(null);
  const active = cursors.at(-1);
  const filters = new URLSearchParams();
  for (const [key, value] of Object.entries({ state, q: query, from, to, method, order_id: orderId, cursor: active })) {
    if (value) filters.set(key, value);
  }
  const list = useLoad(() => api.page<Receivable>(`${API}?${filters}`), [filters.toString()]);
  const order = useLoad(() => orderId ? api.get<Order>(`/api/v1/orders/${orderId}`) : Promise.resolve(null), [orderId]);
  const rows = list.data?.data ?? [];
  const next = list.data?.page.next_cursor;
  function applyFilters(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setQuery(search.trim()); setFrom(String(data.get('from') ?? '')); setTo(String(data.get('to') ?? ''));
    setCursors([]);
  }
  return <>
    {order.data && <div className="toolbar">
      <Link to={`/app/vendas/${order.data.id}`}>Pedido #{order.data.display_number}</Link>
      <span className="subtle">{order.data.customer.name}</span>
      <Link className="btn btn-sm" to="/app/financeiro?secao=receber">Todas as contas</Link>
    </div>}
    {order.error && <ErrorBox error={order.error} onRetry={order.reload} />}
    <form className="toolbar" role="search" onSubmit={applyFilters}>
      <div className="search"><Field label="Buscar conta">{(p) => <input {...p} className="input" type="search" value={search}
        placeholder="Cliente, histórico ou documento" onChange={(e) => setSearch(e.target.value)} />}</Field></div>
      <Field label="Situação">{(p) => <Select {...p} className="input" value={state} onChange={(e) => { setState(e.target.value); setCursors([]); }}>
        <option value="">Todas</option>{Object.entries(STATES).map(([key, [, label]]) => <option key={key} value={key}>{label}</option>)}
      </Select>}</Field>
      <Field label="Forma prevista">{(p) => <Select {...p} className="input" value={method} onChange={(e) => { setMethod(e.target.value); setCursors([]); }}>
        <option value="">Todas</option>{METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </Select>}</Field>
      <Field label="Vencimento de">{(p) => <input {...p} className="input" type="date" name="from" />}</Field>
      <Field label="Vencimento até">{(p) => <input {...p} className="input" type="date" name="to" />}</Field>
      <button className="btn">Buscar</button>
      {operate && !list.loading && !list.error && (!orderId || (order.data && !rows.length && !query && !state && !from && !to && !method)) &&
        <button className="btn btn-primary" type="button" onClick={() => setCreating(true)}>{orderId ? 'Agendar parcelas' : 'Nova conta a receber'}</button>}
    </form>
    {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> :
      !rows.length ? <Empty title="Nenhuma conta a receber nesta lista." /> :
      <div className="table-wrap" role="region" tabIndex={0} aria-label="Lista de contas a receber">
        <table className="table">
          <thead><tr><th scope="col">Vencimento</th><th scope="col">Cliente e histórico</th><th scope="col" className="num">Valor</th>
            <th scope="col" className="num">Recebido</th><th scope="col" className="num">Saldo</th><th scope="col">Situação</th><th scope="col">Ações</th></tr></thead>
          <tbody>{rows.map((r) => {
            const open = expanded === r.id;
            return <Fragment key={r.id}>
              <tr>
                <td>{formatDateOnly(r.due_on)}</td>
                <td><button className="btn btn-ghost btn-sm" aria-expanded={open} aria-controls={open ? `receivable-${r.id}` : undefined}
                  onClick={() => setExpanded(open ? null : r.id)}>{r.description}{r.installments > 1 && ` · ${r.position}/${r.installments}`}</button>
                  <div className="subtle">{r.customer_name}</div></td>
                <td className="num">{formatCents(r.amount_cents)}</td><td className="num">{formatCents(r.received_cents)}</td>
                <td className="num"><strong>{formatCents(r.open_cents)}</strong></td><td><Status tone={STATES[r.state][0]}>{STATES[r.state][1]}</Status></td>
                <td>{operate && BigInt(r.open_cents) > 0n && <button className="btn btn-sm" onClick={() => setPay(r)}>Dar baixa</button>}</td>
              </tr>
              {open && <tr id={`receivable-${r.id}`}><td colSpan={7}>
                <dl className="kv"><dt>Emissão</dt><dd>{formatDateOnly(r.issued_on)}</dd><dt>Documento</dt><dd>{r.document_number ?? '—'}</dd>
                  <dt>Forma prevista</dt><dd>{methodLabel(r.preferred_method)}</dd>{r.category && <><dt>Categoria</dt><dd>{r.category}</dd></>}
                  {r.order_id && <><dt>Origem</dt><dd><Link to={`/app/vendas/${r.order_id}`}>Pedido #{r.order_number}</Link></dd></>}
                  {r.cancellation_reason && <><dt>Cancelamento</dt><dd>{r.cancellation_reason}</dd></>}
                </dl>
                {r.payments.length ? <ul className="timeline">{r.payments.map((p) => <li key={p.id}><span className="dot" /><div>
                  {formatDateOnly(p.received_on)} · {formatCents(p.amount_cents)} · {methodLabel(p.method)} · {p.by}
                  <div className="subtle">{p.note}</div>
                  {p.reversed_at ? <><Status tone="neutral">Estornada</Status> <span className="subtle">{p.reversed_reason}</span></>
                    : manage && <button className="btn btn-sm btn-ghost" onClick={() => setAction({
                      path: `/api/v1/cash/entries/${p.id}/reversal`, title: 'Estornar baixa',
                    })}>Estornar baixa</button>}
                </div></li>)}</ul> : <p className="subtle">Nenhuma baixa registrada.</p>}
                {manage && !r.order_id && r.state !== 'CANCELLED' && r.received_cents === '0' &&
                  <button className="btn btn-sm btn-ghost" onClick={() => setAction({
                    path: `${API}/${r.id}/cancellations`, title: 'Cancelar conta', expected_version: r.version,
                  })}>Cancelar conta</button>}
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>
      </div>}
    {!list.loading && (next || cursors.length > 0) && <div className="form-actions">
      <button className="btn btn-sm" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>Anterior</button>
      <button className="btn btn-sm" disabled={!next} onClick={() => next && setCursors([...cursors, next])}>Próxima</button>
    </div>}
    {creating && <CreateReceivable order={order.data ?? null} onClose={() => setCreating(false)} onDone={() => { setCreating(false); setCursors([]); list.reload(); }} />}
    {pay && <PayReceivable item={pay} onClose={() => setPay(null)} onDone={() => { setExpanded(pay.id); setPay(null); list.reload(); }} />}
    {action && <ReceivableReason action={action} onClose={() => setAction(null)} onDone={() => { setAction(null); list.reload(); }} />}
  </>;
}

function CreateReceivable({ order, onClose, onDone }: { order: Order | null; onClose: () => void; onDone: () => void }) {
  const cmd = useCommand();
  const [search, setSearch] = useState('');
  const [contact, setContact] = useState<Contact | null>(null);
  const [installments, setInstallments] = useState('1');
  const [method, setMethod] = useState('');
  const [frequency, setFrequency] = useState('MONTHLY');
  const [validation, setValidation] = useState('');
  const term = search.trim();
  const lookup = useLoad(() => order || contact || term.length < 2 ? Promise.resolve(null) :
    api.page<Contact>(`/api/v1/contacts?role=CUSTOMER&limit=10&q=${encodeURIComponent(term)}`), [order?.id, contact?.id, term]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = parseMoneyInput(String(form.get('amount') ?? ''));
    const text = (key: string) => String(form.get(key) ?? '').trim();
    if (!order && (!contact || !amount || amount === '0')) {
      setValidation(!contact ? 'Selecione um cliente.' : 'Informe um valor maior que zero.');
      return;
    }
    setValidation('');
    const result = await cmd.run('POST', API, {
      ...(order ? { order_id: order.id } : { contact_id: contact?.id, amount_cents: amount, description: text('description') }),
      ...(text('document') && { document_number: text('document') }), ...(text('category') && { category: text('category') }),
      ...(method && { method }), issued_on: text('issued'), due_on: text('due'), installments: Number(installments), frequency,
    }, { success: 'Conta a receber lançada.' });
    if (result) onDone();
  }
  return <Dialog open wide title={order ? 'Agendar parcelas do pedido' : 'Nova conta a receber'} onClose={onClose}>
    <form className="form-grid" onSubmit={(e) => void save(e)}>
      <div className="field-span">
        {order ? <p><strong>{order.customer.name}</strong> · Pedido #{order.display_number} · {formatCents(order.total_cents)}</p> :
          contact ? <div className="toolbar"><strong>{contact.name}</strong><button className="btn btn-sm" type="button" onClick={() => { setContact(null); setSearch(''); }}>Trocar cliente</button></div> :
            <><Field label="Buscar cliente">{(p) => <input {...p} className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />}</Field>
              {term.length >= 2 && (lookup.loading ? <Loading rows={1} /> : lookup.error ? <ErrorBox error={lookup.error} onRetry={lookup.reload} />
                : lookup.data?.data.length ? <div className="toolbar">{lookup.data.data.map((c) =>
                  <button className="btn btn-sm" type="button" key={c.id} onClick={() => setContact(c)}>{c.name}</button>)}</div>
                : <p className="subtle">Nenhum cliente encontrado.</p>)}</>}
      </div>
      {!order && <><Field label="Histórico">{(p) => <input {...p} name="description" className="input" maxLength={200} required />}</Field>
        <Field label="Valor total">{(p) => <input {...p} name="amount" className="input" inputMode="decimal" required />}</Field></>}
      <Field label="Emissão">{(p) => <input {...p} name="issued" className="input" type="date" defaultValue={today()} required />}</Field>
      <Field label="Primeiro vencimento">{(p) => <input {...p} name="due" className="input" type="date" defaultValue={today()} required />}</Field>
      <Field label="Número de parcelas">{(p) => <input {...p} className="input" type="number" min={1} max={48}
        value={installments} onChange={(e) => setInstallments(e.target.value)} required />}</Field>
      {Number(installments) > 1 && <Field label="Intervalo entre parcelas">{(p) => <Select {...p} className="input" value={frequency}
        onChange={(e) => setFrequency(e.target.value)}>{FREQUENCIES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select>}</Field>}
      <Field label="Nº do documento" optional>{(p) => <input {...p} name="document" className="input" maxLength={120} />}</Field>
      <Field label="Categoria" optional>{(p) => <input {...p} name="category" className="input" maxLength={120} />}</Field>
      <Field label="Forma de recebimento" optional>{(p) => <Select {...p} className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
        <option value="">Selecione</option>{METHODS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select>}</Field>
      {(validation || cmd.error != null) && <div className="alert alert-danger field-span" role="alert">{validation || describeError(cmd.error)}</div>}
      <div className="form-actions field-span"><button type="button" className="btn" onClick={onClose}>Voltar</button>
        <button className="btn btn-primary" disabled={cmd.busy}>Salvar conta</button></div>
    </form>
  </Dialog>;
}

function PayReceivable({ item, onClose, onDone }: { item: Receivable; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState(item.preferred_method ?? 'PIX');
  const [validation, setValidation] = useState(false);
  const cmd = useCommand();
  return <Dialog open title="Dar baixa" onClose={onClose}>
    <form className="form-grid" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const amount = parseMoneyInput(String(f.get('amount') ?? ''));
      if (!amount || amount === '0' || BigInt(amount) > BigInt(item.open_cents)) { setValidation(true); return; }
      setValidation(false);
      if (await cmd.run('POST', `${API}/${item.id}/payments`, { expected_version: item.version, amount_cents: amount,
        received_on: f.get('received'), method, note: String(f.get('note') ?? '').trim() }, { success: 'Baixa registrada.' })) onDone();
    }}>
      <p className="field-span">{item.customer_name} · Saldo {formatCents(item.open_cents)}. Registre aqui um valor já recebido fora do caixa.</p>
      <Field label="Valor recebido">{(p) => <input {...p} className="input" name="amount" inputMode="decimal" defaultValue={centsToInput(item.open_cents)} required />}</Field>
      <Field label="Data do recebimento">{(p) => <input {...p} className="input" name="received" type="date" max={today()} defaultValue={today()} required />}</Field>
      <Field label="Forma de recebimento">{(p) => <Select {...p} className="input" value={method} onChange={(e) => setMethod(e.target.value)}><MethodOptions /></Select>}</Field>
      <Field label="Observação" optional>{(p) => <input {...p} className="input" name="note" maxLength={200} />}</Field>
      {(validation || cmd.error != null) && <div className="alert alert-danger field-span" role="alert">
        {validation ? 'Informe um valor maior que zero e dentro do saldo.' : describeError(cmd.error)}</div>}
      <div className="form-actions field-span"><button className="btn" type="button" onClick={onClose}>Voltar</button>
        <button className="btn btn-primary" disabled={cmd.busy}>Confirmar baixa</button></div>
    </form>
  </Dialog>;
}

function ReceivableReason({ action, onClose, onDone }: {
  action: { path: string; title: string; expected_version?: number }; onClose: () => void; onDone: () => void;
}) {
  const cmd = useCommand();
  return <Dialog open title={action.title} onClose={onClose}>
    <form className="form-grid" onSubmit={async (e) => {
      e.preventDefault();
      const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
      if (await cmd.run('POST', action.path, { expected_version: action.expected_version, reason }, { success: 'Recebível atualizado.' })) onDone();
    }}>
      <div className="field-span"><Field label="Motivo">{(p) => <textarea {...p} name="reason" className="input" maxLength={300} required />}</Field></div>
      {cmd.error != null && <div className="alert alert-danger field-span" role="alert">{describeError(cmd.error)}</div>}
      <div className="form-actions field-span"><button className="btn" type="button" onClick={onClose}>Voltar</button>
        <button className="btn btn-danger" disabled={cmd.busy}>Confirmar</button></div>
    </form>
  </Dialog>;
}
