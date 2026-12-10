import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, describeError, fieldOf } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Dialog, Empty, ErrorBox, Field, Icon, Loading, Select, Status, centsToInput, formatCents, formatDateOnly, formatInstant, formatPhone, parseMoneyInput, useLoad } from '../components/ui';

const PATH = '/app/oficina';
const API = '/api/v1/workshop-orders';
const STATES = {
  QUOTE: ['Orçamento', 'warn'], OPEN: ['Recebida', 'info'], IN_PROGRESS: ['Em andamento', 'info'],
  COMPLETED: ['Concluída', 'ok'], CANCELLED: ['Cancelada', 'neutral'],
} as const;
type State = keyof typeof STATES;
type Customer = { id: string; name: string; mobile_phone: string | null };
type Item = { kind: 'PART' | 'LABOR'; description: string; quantity: number; unit_price_cents: string };
type Order = {
  id: string; number: number; contact_id: string; customer_name: string;
  olist_number: number | null; delete_block?: 'imported_history' | 'completed' | 'in_progress' | 'not_creator' | null;
  equipment: string | null; serial_number: string | null; problem: string | null; intake_notes: string | null;
  technician: string | null; received_on: string; due_on: string | null; completed_at: string | null;
  state: State; cancellation_reason: string | null; items: Item[]; discount_cents: string;
  parts_cents: string; labor_cents: string; total_cents: string; version: number;
};
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

function OrderStatus({ state }: { state: State }) {
  const [label, tone] = STATES[state];
  return <Status tone={tone}>{label}</Status>;
}

export function WorkshopPage() {
  const [params] = useSearchParams();
  const contactId = params.get('contato');
  const contact = useLoad(() => contactId ? api.get<Customer>(`/api/v1/contacts/${contactId}`) : Promise.resolve(null), [contactId]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [state, setState] = useState('');
  const [stack, setStack] = useState<(string | null)[]>([null]);
  const [adding, setAdding] = useState(false);
  const nav = useNavigate();
  const cursor = stack.at(-1);
  const url = new URLSearchParams({ limit: '40', ...(query && { q: query }), ...(state && { state }),
    ...(cursor && { cursor }), ...(contactId && { contact_id: contactId }) });
  const list = useLoad(() => api.page<Order>(`${API}?${url}`), [url.toString()]);
  const next = list.data?.page.next_cursor;
  return <>
    <PageHead title="Ordens de serviço" subtitle={contact.data?.name}>
      <button className="btn btn-primary" disabled={!!contactId && contact.loading} onClick={() => setAdding(true)}><Icon name="plus" /> Nova ordem</button>
    </PageHead>
    <form className="toolbar" role="search" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); setStack([null]); }}>
      <div className="search"><Field label="Buscar ordem">{(p) => <input {...p} className="input" type="search" value={search}
        placeholder="Número, cliente, equipamento ou série" onChange={(e) => setSearch(e.target.value)} />}</Field></div>
      <Field label="Situação">{(p) => <Select {...p} className="input" value={state} onChange={(e) => { setState(e.target.value); setStack([null]); }}>
        <option value="">Todas</option>{Object.entries(STATES).map(([value, [label]]) => <option key={value} value={value}>{label}</option>)}
      </Select>}</Field>
      <button className="btn"><Icon name="search" /> Buscar</button>
      {contactId && <Link className="btn" to={PATH} onClick={() => setStack([null])}>Todas as ordens</Link>}
    </form>
    {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data?.data.length ? (
      <Empty title={state || query ? 'Nenhuma ordem com esses filtros.' : 'Nenhuma ordem de serviço cadastrada.'} />
    ) : <div className="table-wrap" tabIndex={0} role="region" aria-label="Lista de ordens de serviço">
      <table className="table">
        <thead><tr><th scope="col">Ordem</th><th scope="col">Cliente</th><th scope="col">Equipamento</th><th scope="col">Entrada</th>
          <th scope="col">Previsão</th><th scope="col">Situação</th><th scope="col" className="num">Total</th></tr></thead>
        <tbody>{list.data.data.map((o) => <tr key={o.id}>
          <td><Link className="row-link" to={`${PATH}/${o.id}`} aria-label={`Abrir ordem ${o.olist_number ?? o.number}`}>#{o.olist_number ?? o.number}</Link></td>
          <td>{o.customer_name}</td><td>{o.equipment ?? '—'}{o.serial_number && <div className="subtle">Série {o.serial_number}</div>}</td>
          <td>{formatDateOnly(o.received_on)}</td><td>{formatDateOnly(o.due_on)}</td><td><OrderStatus state={o.state} /></td>
          <td className="num">{formatCents(o.total_cents)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {!list.loading && (stack.length > 1 || next) && <div className="form-actions">
      <button className="btn btn-sm" disabled={stack.length === 1} onClick={() => setStack(stack.slice(0, -1))}>Anterior</button>
      <button className="btn btn-sm" disabled={!next} onClick={() => next && setStack([...stack, next])}>Próxima</button>
    </div>}
    {adding && <WorkshopForm initialCustomer={contact.data} onClose={() => setAdding(false)} onSaved={(id) => nav(`${PATH}/${id}`)} />}
  </>;
}

const NEXT = {
  QUOTE: ['OPEN', 'Aprovar orçamento'], OPEN: ['IN_PROGRESS', 'Iniciar serviço'], IN_PROGRESS: ['COMPLETED', 'Concluir serviço'],
} as const;

export function WorkshopOrderPage() {
  const { id } = useParams();
  const detail = useLoad(() => api.get<Order>(`${API}/${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const cmd = useCommand();
  const nav = useNavigate();
  if (detail.loading) return <Loading />;
  if (detail.error || !detail.data) return <ErrorBox error={detail.error ?? 'Ordem indisponível.'} onRetry={detail.reload} />;
  const o = detail.data;
  const next = o.state === 'CANCELLED' || o.state === 'COMPLETED' ? null : NEXT[o.state];
  async function change(state: State, reason?: string) {
    if (await cmd.run('POST', `${API}/${o.id}/state`, { state, expected_version: o.version, ...(reason && { reason }) }, { success: 'Situação atualizada.' })) {
      setCancelling(false); setReason(''); detail.reload();
    }
  }
  return <>
    <PageHead title={`Ordem de serviço #${o.olist_number ?? o.number}`} subtitle={o.equipment ?? undefined}>
      <OrderStatus state={o.state} />
      {next && <><button className="btn" onClick={() => setEditing(true)}>Editar</button>
        <button className="btn btn-primary" disabled={cmd.busy} onClick={() => void change(next[0])}>{next[1]}</button></>}
    </PageHead>
    {cmd.error != null && !cancelling && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    <div className="grid-2">
      <section className="card">
        <div className="card-head"><h2>Recepção</h2></div>
        <dl className="kv">
          <dt>Cliente</dt><dd><Link to={`/app/contatos/${o.contact_id}`}>{o.customer_name}</Link></dd>
          <dt>Número de série</dt><dd>{o.serial_number ?? '—'}</dd>
          <dt>Responsável</dt><dd>{o.technician ?? '—'}</dd>
          <dt>Entrada</dt><dd>{formatDateOnly(o.received_on)}</dd>
          <dt>Previsão</dt><dd>{formatDateOnly(o.due_on)}</dd>
          {o.completed_at && <><dt>Conclusão</dt><dd>{formatInstant(o.completed_at)}</dd></>}
          <dt>Problema</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.problem ?? '—'}</dd>
          {o.intake_notes && <><dt>Observações</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.intake_notes}</dd></>}
          {o.cancellation_reason && <><dt>Cancelamento</dt><dd>{o.cancellation_reason}</dd></>}
        </dl>
      </section>
      <section className="card">
        <div className="card-head"><h2>Peças e mão de obra</h2></div>
        {o.items.length ? <ul className="timeline">{o.items.map((item, index) => <li key={index}><span className="dot" /><div>
          <strong>{item.description}</strong><div className="subtle">{item.kind === 'PART' ? 'Peça' : 'Serviço'} · {item.quantity} × {formatCents(item.unit_price_cents)}</div>
        </div></li>)}</ul> : <p className="muted">Nenhum item incluído.</p>}
        <dl className="kv"><dt>Peças</dt><dd>{formatCents(o.parts_cents)}</dd><dt>Mão de obra</dt><dd>{formatCents(o.labor_cents)}</dd>
          <dt>Desconto</dt><dd>{formatCents(o.discount_cents)}</dd><dt>Total</dt><dd><strong>{formatCents(o.total_cents)}</strong></dd></dl>
      </section>
    </div>
    <div className="unit-row">
      {next && <button className="btn btn-ghost" onClick={() => { cmd.reset(); setCancelling(true); }}>Cancelar ordem</button>}
      <button className="btn btn-ghost" onClick={() => { cmd.reset(); setDeleting(true); }}>Apagar ordem</button>
    </div>
    {deleting && <Dialog open title={`Apagar ordem #${o.olist_number ?? o.number}`} onClose={() => setDeleting(false)}>
      {o.delete_block ? <>
        <p style={{ marginBottom: 12 }}>{DELETE_BLOCK[o.delete_block]}</p>
        <div className="form-actions"><button type="button" className="btn" autoFocus onClick={() => setDeleting(false)}>Entendi</button>
          {next && (o.delete_block === 'in_progress' || o.delete_block === 'not_creator') &&
            <button type="button" className="btn btn-danger" onClick={() => { setDeleting(false); cmd.reset(); setCancelling(true); }}>Cancelar ordem</button>}</div>
      </> : <form className="form-grid" style={{ gridTemplateColumns: '1fr' }} onSubmit={async (e) => {
        e.preventDefault();
        if (await cmd.run('POST', `${API}/${o.id}/delete`, { expected_version: o.version, ...(deleteReason.trim() && { reason: deleteReason.trim() }) }, { success: 'Ordem apagada.' })) nav(PATH);
      }}>
        <p>A ordem sai da lista da oficina e da ficha do cliente. Nada é cobrado nem estornado. O registro fica guardado no histórico de auditoria com seu nome, data e hora.</p>
        <Field label="Motivo" optional>{(p) => <input {...p} className="input" value={deleteReason} maxLength={300} placeholder="Ex.: lançada em duplicidade" onChange={(e) => setDeleteReason(e.target.value)} />}</Field>
        {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
        <div className="form-actions"><button type="button" className="btn" autoFocus onClick={() => setDeleting(false)}>Voltar</button>
          <button className="btn btn-danger" disabled={cmd.busy}>Apagar ordem</button></div>
      </form>}
    </Dialog>}
    {editing && <WorkshopForm order={o} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); detail.reload(); }} />}
    {cancelling && <Dialog open title="Cancelar ordem" onClose={() => setCancelling(false)}>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void change('CANCELLED', reason.trim()); }}>
        <Field label="Motivo do cancelamento">{(p) => <textarea {...p} className="input" value={reason} maxLength={300} required onChange={(e) => setReason(e.target.value)} />}</Field>
        {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={() => setCancelling(false)}>Voltar</button>
          <button className="btn btn-danger" disabled={cmd.busy || !reason.trim()}>Confirmar cancelamento</button></div>
      </form>
    </Dialog>}
  </>;
}

const DELETE_BLOCK: Record<string, string> = {
  imported_history: 'Esta ordem veio do Olist e faz parte do histórico da loja. Ela não pode ser apagada.',
  completed: 'Ordens finalizadas ficam guardadas porque o serviço já foi feito. Ela não pode ser apagada.',
  in_progress: 'O serviço já começou. Para encerrar sem concluir, use Cancelar ordem e informe o motivo.',
  not_creator: 'Só quem criou a ordem, a gerência ou o proprietário podem apagá-la. Se ela não deve seguir, use Cancelar ordem.',
};

type DraftItem = { kind: Item['kind']; description: string; quantity: string; price: string; key: string };

function WorkshopForm({ order, initialCustomer, onClose, onSaved }: { order?: Order; initialCustomer?: Customer | null;
  onClose: () => void; onSaved: (id: string) => void }) {
  const [form, setForm] = useState(() => ({ equipment: order?.equipment ?? '', serial_number: order?.serial_number ?? '',
    problem: order?.problem ?? '', intake_notes: order?.intake_notes ?? '', technician: order?.technician ?? '',
    received_on: order?.received_on ?? day(), due_on: order?.due_on ?? '', discount: centsToInput(order?.discount_cents ?? '0'), state: 'OPEN' }));
  const [items, setItems] = useState<DraftItem[]>(() => (order?.items ?? []).map((i) => ({ kind: i.kind, description: i.description,
    quantity: String(i.quantity), price: centsToInput(i.unit_price_cents), key: crypto.randomUUID() })));
  const [customer, setCustomer] = useState(initialCustomer ?? null);
  const [customerQuery, setCustomerQuery] = useState('');
  const lookup = !order && !customer && customerQuery.trim().length >= 2;
  const contacts = useLoad(() => lookup ? api.page<Customer>(`/api/v1/contacts?role=CUSTOMER&limit=10&q=${encodeURIComponent(customerQuery.trim())}`)
    : Promise.resolve(null), [lookup, customerQuery]);
  const [validation, setValidation] = useState('');
  const cmd = useCommand();
  const error = (key: string) => fieldOf(cmd.error) === key ? describeError(cmd.error) : null;
  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const updateItem = (key: string, patch: Partial<DraftItem>) => setItems((list) => list.map((item) => item.key === key ? { ...item, ...patch } : item));
  const addItem = (kind: Item['kind']) => setItems((list) => [...list, { key: crypto.randomUUID(), kind, description: '', quantity: '1', price: '' }]);
  const parsedItems = items.map((i) => ({ kind: i.kind, description: i.description.trim(), quantity: Number(i.quantity), unit_price_cents: parseMoneyInput(i.price) }));
  const discount = parseMoneyInput(form.discount);
  const minimumQuantity = order?.olist_number ? 0 : 1;
  const invalidItem = parsedItems.some((i, index) => !items[index].quantity.trim() || !i.description || !Number.isInteger(i.quantity) || i.quantity < minimumQuantity || i.quantity > 999 || i.unit_price_cents == null);
  const subtotal = parsedItems.reduce((sum, i) => sum + BigInt(i.unit_price_cents ?? '0') * BigInt(Number.isInteger(i.quantity) ? i.quantity : 0), 0n);

  async function save(e: FormEvent) {
    e.preventDefault(); setValidation('');
    if (!order && !customer) { setValidation('Selecione um cliente.'); return; }
    if (invalidItem || discount === undefined) { setValidation('Confira a descrição, quantidade e valor de cada item e o desconto.'); return; }
    const { discount: _, state, ...fields } = form;
    const details = { ...fields, due_on: form.due_on || null, items: parsedItems, discount_cents: discount ?? '0' };
    const result = order
      ? await cmd.run<{ id: string }>('PATCH', `${API}/${order.id}`, { ...details, expected_version: order.version }, { success: 'Ordem atualizada.' })
      : await cmd.run<{ id: string }>('POST', API, { ...details, contact_id: customer?.id, state }, { success: 'Ordem criada.' });
    if (result) onSaved(result.id);
  }

  return <Dialog open wide title={order ? 'Editar ordem' : 'Nova ordem de serviço'} onClose={onClose}
    footer={<div className="form-actions"><button type="button" className="btn" onClick={onClose}>Voltar</button>
      <button form="workshop-order" className="btn btn-primary" disabled={cmd.busy}>Salvar ordem</button></div>}>
    <form id="workshop-order" onSubmit={save} style={{ display: 'grid', gap: 16 }}>
      {order ? <p><strong>Cliente</strong> · {order.customer_name}</p> : customer ? <div className="toolbar">
        <div><strong>{customer.name}</strong><div className="subtle">{formatPhone(customer.mobile_phone)}</div></div>
        <button type="button" className="btn btn-sm" onClick={() => { setCustomer(null); setCustomerQuery(''); }}>Trocar cliente</button>
      </div> : <div>
        <Field label="Buscar cliente">{(p) => <input {...p} className="input" type="search" value={customerQuery}
          onChange={(e) => setCustomerQuery(e.target.value)} placeholder="Nome, CPF/CNPJ ou telefone" />}</Field>
        {lookup && (contacts.loading ? <Loading rows={1} /> : contacts.error ? <ErrorBox error={contacts.error} onRetry={contacts.reload} />
          : !contacts.data?.data.length ? <p className="subtle">Nenhum cliente encontrado.</p>
          : <ul className="timeline">{contacts.data.data.map((c) => <li key={c.id}><button type="button" className="btn btn-sm" onClick={() => setCustomer(c)}>
            {c.name}{c.mobile_phone && ` · ${formatPhone(c.mobile_phone)}`}</button></li>)}</ul>)}
      </div>}
      <div className="form-grid">
        <Field label="Equipamento" error={error('equipment')}>{(p) => <input {...p} className="input" maxLength={200} required value={form.equipment} onChange={(e) => set('equipment', e.target.value)} />}</Field>
        <Field label="Número de série" optional>{(p) => <input {...p} className="input" maxLength={120} value={form.serial_number} onChange={(e) => set('serial_number', e.target.value)} />}</Field>
        <Field label="Data de entrada">{(p) => <input {...p} className="input" type="date" required value={form.received_on} onChange={(e) => set('received_on', e.target.value)} />}</Field>
        <Field label="Previsão de entrega" optional error={error('due_on')}>{(p) => <input {...p} className="input" type="date" min={form.received_on} value={form.due_on} onChange={(e) => set('due_on', e.target.value)} />}</Field>
        <Field label="Responsável" optional>{(p) => <input {...p} className="input" maxLength={200} value={form.technician} onChange={(e) => set('technician', e.target.value)} />}</Field>
        {!order && <Field label="Situação inicial">{(p) => <Select {...p} className="input" value={form.state} onChange={(e) => set('state', e.target.value)}>
          <option value="OPEN">Recebida</option><option value="QUOTE">Orçamento</option>
        </Select>}</Field>}
      </div>
      <Field label="Problema relatado" error={error('problem')}>{(p) => <textarea {...p} className="input" required maxLength={2000} value={form.problem} onChange={(e) => set('problem', e.target.value)} />}</Field>
      <Field label="Observações do recebimento" optional>{(p) => <textarea {...p} className="input" maxLength={5000} value={form.intake_notes} onChange={(e) => set('intake_notes', e.target.value)} />}</Field>
      <section aria-labelledby="workshop-items">
        <div className="card-head"><h3 id="workshop-items">Peças e mão de obra</h3></div>
        {items.map((item, index) => <fieldset className="workshop-item" key={item.key}>
          <legend>{item.kind === 'PART' ? 'Peça' : 'Serviço'} {index + 1}</legend>
          <div className="form-grid">
            <Field label="Descrição">{(p) => <input {...p} className="input" maxLength={200} required value={item.description} onChange={(e) => updateItem(item.key, { description: e.target.value })} />}</Field>
            <Field label="Quantidade">{(p) => <input {...p} className="input" type="number" min={minimumQuantity} max={999} required value={item.quantity} onChange={(e) => updateItem(item.key, { quantity: e.target.value })} />}</Field>
            <Field label="Valor unitário">{(p) => <input {...p} className="input" inputMode="decimal" required value={item.price} onChange={(e) => updateItem(item.key, { price: e.target.value })} />}</Field>
            <button type="button" className="btn btn-ghost" onClick={() => setItems((list) => list.filter((i) => i.key !== item.key))}>Remover item</button>
          </div>
        </fieldset>)}
        <div className="toolbar">
          <button type="button" className="btn btn-sm" disabled={items.length >= 100} onClick={() => addItem('PART')}><Icon name="plus" /> Adicionar peça</button>
          <button type="button" className="btn btn-sm" disabled={items.length >= 100} onClick={() => addItem('LABOR')}><Icon name="plus" /> Adicionar serviço</button>
        </div>
      </section>
      <div className="form-grid">
        <Field label="Desconto" optional error={error('discount_cents')}>{(p) => <input {...p} className="input" inputMode="decimal" value={form.discount} onChange={(e) => set('discount', e.target.value)} />}</Field>
        <div><span className="subtle">Total da ordem</span><div><strong>{formatCents((subtotal - BigInt(discount ?? '0')).toString())}</strong></div></div>
      </div>
      {(validation || cmd.error != null) && <div className="alert alert-danger" role="alert">{validation || describeError(cmd.error)}</div>}
    </form>
  </Dialog>;
}
