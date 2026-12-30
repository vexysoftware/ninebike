// Visitas agendadas (IA ou loja) e painel de resultados/comissão da IA.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, describeError } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Dialog, Empty, ErrorBox, Field, Icon, Loading, PeriodFilter, Segmented, Status, monthPeriod, centsToInput, formatCents, formatDay, formatInstant, formatPhone, parseMoneyInput, useLoad, waLink, Select } from '../components/ui';

type Visit = { id: string; contact_id: string; contact_name: string; mobile_phone: string | null; opportunity_id: string | null; scheduled_at: string;
  state: 'SCHEDULED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED'; source: string; note: string | null; interest_product: string | null; seller_name: string; version: number };
const VSTATE = { SCHEDULED: ['info', 'Agendada'], ATTENDED: ['ok', 'Compareceu'], NO_SHOW: ['danger', 'Não veio'], CANCELLED: ['neutral', 'Cancelada'] } as const;

const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);

function ScheduledVisits() {
  const [range, setRange] = useState<'today' | 'week' | 'past'>('week');
  const now = new Date();
  const q = range === 'today' ? `from=${ymd(now)}&to=${ymd(new Date(+now + 86400000))}`
    : range === 'week' ? `from=${ymd(now)}&to=${ymd(new Date(+now + 7 * 86400000))}` : `from=${ymd(new Date(+now - 30 * 86400000))}&to=${ymd(new Date(+now + 86400000))}`;
  const list = useLoad(() => api.get<Visit[]>(`/api/v1/visits?${q}`), [q]);
  const cmd = useCommand();
  const set = async (v: Visit, state: Visit['state']) => {
    if (await cmd.run('POST', `/api/v1/visits/${v.id}/state`, { expected_version: v.version, state }, { success: 'Visita atualizada.' })) list.reload();
  };
  const confirmMsg = (v: Visit) => `Oi ${v.contact_name.split(' ')[0]}! Confirmando sua visita na Ninebike ${formatInstant(v.scheduled_at)}${v.interest_product ? ` para conhecer a ${v.interest_product}` : ''}. Te esperamos! 🚲⚡`;
  return (
    <>
      <div className="filters">
        <Segmented label="Período" value={range} onChange={setRange} options={[['today', 'Hoje'], ['week', 'Próximos 7 dias'], ['past', 'Últimos 30 dias']] as const} />
      </div>
      {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data!.length ? <Empty title="Nenhuma visita neste período." /> : (
        <section className="card"><div className="table-wrap" style={{ border: 0 }}><table className="table">
          <thead><tr><th>Quando (Brasília)</th><th>Cliente</th><th>Interesse</th><th>Origem</th><th>Situação</th><th /></tr></thead>
          <tbody>{list.data!.map((v) => (
            <tr key={v.id}>
              <td>{formatInstant(v.scheduled_at)}</td>
              <td><Link to={`/app/contatos/${v.contact_id}`}>{v.contact_name}</Link><div className="subtle">{v.seller_name}</div></td>
              <td className="wrap">{v.interest_product ?? '—'}{v.note && <div className="subtle">{v.note}</div>}</td>
              <td>{v.source === 'whatsapp_ai' ? <Status tone="info">Karen</Status> : 'Loja'}</td>
              <td><Status tone={VSTATE[v.state][0]}>{VSTATE[v.state][1]}</Status></td>
              <td><div className="unit-row">
                {v.state === 'SCHEDULED' && <>
                  <button className="btn btn-sm btn-primary" disabled={cmd.busy} onClick={() => void set(v, 'ATTENDED')}>Compareceu</button>
                  <button className="btn btn-sm" disabled={cmd.busy} onClick={() => void set(v, 'NO_SHOW')}>Não veio</button>
                  {v.mobile_phone && <a className="btn btn-sm" target="_blank" rel="noreferrer" href={`${waLink(v.mobile_phone)}?text=${encodeURIComponent(confirmMsg(v))}`}>Confirmar</a>}
                </>}
              </div></td>
            </tr>))}</tbody>
        </table></div></section>)}
      {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </>
  );
}

type Charge = { id: string; contact_id: string; contact_name: string; kind: 'PIX' | 'LINK'; provider: string; amount_cents: string; description: string; url: string | null;
  state: string; paid_reported_at: string | null; paid_amount_cents: string | null; confirmation: 'PENDING' | 'CONFIRMED' | 'REJECTED'; order_number: number | null; created_at: string; version: number };
type Report = { rule: { version: number; bps: number; window_days: number } | null; customers_attributed: number; leads: number;
  visits: { scheduled: number; attended: number; no_show: number }; charges_created: number;
  orders: Array<{ order_id: string; number: number; confirmed_at: string; customer_name: string; base_cents: string; reason: string; seller_name: string; contact_id: string }>;
  paid_charges_without_order: Charge[]; base_orders_cents: string; base_charges_confirmed_cents: string; base_charges_pending_cents: string;
  commission_confirmed_cents: string | null; commission_pending_cents: string | null };
const REASON: Record<string, string> = { LEAD: 'Lead', VISIT: 'Visita', PAYMENT: 'Cobrança', MANUAL: 'Manual' };
const CSTATE: Record<string, [string, string]> = { CREATED: ['warn', 'Aguardando'], PAID_REPORTED: ['info', 'Pago (informado)'], EXPIRED: ['neutral', 'Expirou'], CANCELLED: ['neutral', 'Cancelada'] };

type WhatsAppSignal = { contact_id: string; customer_name: string; kind: 'PURCHASE_INTENT' | 'VISIT_INTENT' | 'WORKSHOP'; occurred_at: string };
type WhatsAppReport = {
  contacts: Array<WhatsAppSignal & { product_interest: string | null; scheduled_at: string | null }>;
  orders: Array<WhatsAppSignal & { order_id: string | null; number: string; origin: 'NINEBIKE' | 'OLIST'; confirmed_at: string; total_cents: string }>;
};
const SIGNAL_LABELS = { PURCHASE_INTENT: 'Intenção de compra', VISIT_INTENT: 'Intenção de visita', WORKSHOP: 'Oficina' } satisfies Record<WhatsAppSignal['kind'], string>;
const signalLabel = (kind: WhatsAppSignal['kind']) => SIGNAL_LABELS[kind];
type SignalDetails = Pick<WhatsAppSignal, 'kind' | 'occurred_at'> & {
  id: string; version: number; name: string | null; mobile_phone: string; product_interest: string | null;
  budget_cents: string | null; expected_purchase_date: string | null; scheduled_at: string | null; note: string; opportunity_id: string | null;
};
const SIGNAL_FIELDS = { kind: 'Tipo', name: 'Nome no WhatsApp', product_interest: 'Produto', budget_cents: 'Orçamento',
  expected_purchase_date: 'Previsão de compra', scheduled_at: 'Visita combinada', note: 'Resumo' } as const;
type SignalField = keyof typeof SIGNAL_FIELDS;
type SignalChange = { id: string; actor_id: string | null; actor_name: string | null; occurred_at: string; before_after: {
  reason: string; before: Pick<SignalDetails, SignalField>; after: Pick<SignalDetails, SignalField> } };

function signalValue(key: SignalField, value: string | null) {
  if (!value) return '—';
  if (key === 'kind') return signalLabel(value as SignalDetails['kind']);
  if (key === 'budget_cents') return formatCents(value);
  if (key === 'scheduled_at') return formatInstant(value);
  return value;
}

function SignalCorrection({ signal, onClose, onSaved }: { signal: SignalDetails; onClose: () => void; onSaved: () => void }) {
  const localSchedule = signal.scheduled_at ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(signal.scheduled_at)).replace(' ', 'T') : '';
  const [form, setForm] = useState({ kind: signal.kind, name: signal.name ?? '', product: signal.product_interest ?? '',
    budget: centsToInput(signal.budget_cents), expected: signal.expected_purchase_date ?? '', schedule: localSchedule, reason: '' });
  const [correcting, setCorrecting] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const cmd = useCommand();
  const audit = useLoad(() => api.get<SignalChange[]>(`/api/v1/admin/audit-events?resource_type=whatsapp_signal&resource_id=${signal.id}`), [signal.id]);
  const set = (field: keyof typeof form, value: string) => setForm((prev) => ({ ...prev, [field]: value }));
  return <Dialog open wide title={correcting ? 'Corrigir dados do atendimento' : 'Atendimento da Karen'} onClose={onClose} footer={<div className="form-actions">
    <button type="button" className="btn" onClick={onClose}>Fechar</button>
    {correcting ? <button className="btn btn-primary" form="signal-correction" disabled={cmd.busy}>Salvar correção</button>
      : <button type="button" className="btn" onClick={() => setCorrecting(true)}>Corrigir dados</button>}
  </div>}>
    <section aria-labelledby="karen-summary">
      <h3 id="karen-summary">Resumo da Karen</h3>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: 8 }}>{signal.note}</p>
    </section>
    {!correcting && <dl className="kv">
      {Object.entries(SIGNAL_FIELDS).filter(([key]) => key !== 'note').map(([key, label]) =>
        <div key={key} style={{ display: 'contents' }}><dt>{label}</dt><dd>{signalValue(key as SignalField, signal[key as SignalField])}</dd></div>)}
    </dl>}
    {correcting && <form id="signal-correction" className="form-grid" onSubmit={async (e) => {
      e.preventDefault();
      const budget_cents = parseMoneyInput(form.budget);
      if (budget_cents === undefined) { setBudgetError('Informe um valor válido.'); return; }
      setBudgetError(null);
      const scheduled_at = form.kind !== 'VISIT_INTENT' || !form.schedule ? null : form.schedule === localSchedule ? signal.scheduled_at : new Date(`${form.schedule}:00-03:00`).toISOString();
      const body = { expected_version: signal.version, kind: form.kind, name: form.name.trim() || null, product_interest: form.product.trim() || null,
        budget_cents, expected_purchase_date: form.expected || null, scheduled_at, reason: form.reason };
      if (await cmd.run('PATCH', `/api/v1/whatsapp-signals/${signal.id}`, body, { success: 'Correção registrada no histórico.' })) onSaved();
    }}>
      <Field label="Tipo">{(p) => <Select {...p} className="input" value={form.kind} onChange={(e) => set('kind', e.target.value)}>
        {Object.entries(SIGNAL_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </Select>}</Field>
      <Field label="Nome no WhatsApp" optional>{(p) => <input {...p} className="input" value={form.name} maxLength={200} onChange={(e) => set('name', e.target.value)} />}</Field>
      <Field label="Produto" optional>{(p) => <input {...p} className="input" value={form.product} maxLength={200} onChange={(e) => set('product', e.target.value)} />}</Field>
      <Field label="Orçamento" optional error={budgetError}>{(p) => <input {...p} className="input" inputMode="decimal" value={form.budget} onChange={(e) => set('budget', e.target.value)} />}</Field>
      <Field label="Previsão de compra" optional>{(p) => <input {...p} type="date" className="input" value={form.expected} onChange={(e) => set('expected', e.target.value)} />}</Field>
      {form.kind === 'VISIT_INTENT' && <Field label="Visita combinada" optional help="Horário de Brasília">{(p) => <input {...p} type="datetime-local" className="input" value={form.schedule} onChange={(e) => set('schedule', e.target.value)} />}</Field>}
      <Field label="Motivo da correção">{(p) => <textarea {...p} className="input" value={form.reason} required maxLength={300} onChange={(e) => set('reason', e.target.value)} />}</Field>
      {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </form>}
    <h3>Histórico de correções</h3>
    {audit.loading ? <Loading rows={2} /> : audit.error ? <ErrorBox error={audit.error} onRetry={audit.reload} /> : !audit.data?.length ? <p className="subtle">Nenhuma correção registrada.</p> : (
      <ul className="timeline">{audit.data.map((entry) => <li key={entry.id}><span className="dot" /><div>
        <strong>{entry.actor_name ?? (entry.actor_id ? 'Proprietário' : 'Sistema')}</strong><div className="subtle">{formatInstant(entry.occurred_at)}</div>
        <p>{entry.before_after.reason}</p>
        {(Object.keys(SIGNAL_FIELDS) as SignalField[]).filter((key) => entry.before_after.before[key] !== entry.before_after.after[key]).map((key) => (
          <p key={key} className="subtle"><strong>{SIGNAL_FIELDS[key]}</strong> {signalValue(key, entry.before_after.before[key])} → {signalValue(key, entry.before_after.after[key])}</p>
        ))}
      </div></li>)}</ul>
    )}
  </Dialog>;
}

function SignalList({ from, to }: { from: string; to: string }) {
  const signals = useLoad(() => api.get<SignalDetails[]>(`/api/v1/whatsapp-signals?from=${from}&to=${to}`), [from, to]);
  const [editing, setEditing] = useState<SignalDetails | null>(null);
  if (signals.loading) return <Loading />;
  if (signals.error) return <ErrorBox error={signals.error} onRetry={signals.reload} />;
  if (!signals.data?.length) return <Empty title="Nenhum interesse de compra ou visita registrado neste período." />;
  return <>
    <section className="table-wrap"><table className="table">
      <thead><tr><th>Contato</th><th>Intenção</th><th>Produto</th><th>Visita combinada</th><th>Negociação</th><th /></tr></thead>
      <tbody>{signals.data.map((s) => <tr key={s.id}>
        <td><strong>{s.name ?? formatPhone(s.mobile_phone)}</strong>{s.name && <div className="subtle">{formatPhone(s.mobile_phone)}</div>}</td>
        <td>{signalLabel(s.kind)}<div className="subtle">{formatInstant(s.occurred_at)}</div></td>
        <td>{s.product_interest ?? '—'}</td><td>{s.scheduled_at ? formatInstant(s.scheduled_at) : '—'}</td>
        <td>{s.opportunity_id ? <Link to={`/app/pipeline?abrir=${s.opportunity_id}`}>Abrir cartão</Link> : s.kind === 'WORKSHOP' ? '—' : <Status tone="warn">Sem cartão</Status>}</td>
        <td><button className="btn btn-sm" onClick={() => setEditing(s)}>Ver atendimento</button></td>
      </tr>)}</tbody>
    </table></section>
    {signals.data.some((s) => !s.opportunity_id && s.kind !== 'WORKSHOP') && <p className="subtle">“Sem cartão” indica celular em mais de um cadastro, cliente inativo ou cadastro em revisão. Confira o contato e crie a negociação pela tela Negociações.</p>}
    {signals.data.length === 100 && <p className="subtle">Mostrando os 100 atendimentos mais recentes. Ajuste o período para ver os anteriores.</p>}
    {editing && <SignalCorrection signal={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); signals.reload(); }} />}
  </>;
}

function WhatsAppResults({ from, to }: { from: string; to: string }) {
  const report = useLoad(() => api.get<WhatsAppReport>(`/api/v1/reports/whatsapp?from=${from}&to=${to}`), [from, to]);
  if (report.loading) return <Loading />;
  if (report.error) return <ErrorBox error={report.error} onRetry={report.reload} />;
  if (!report.data) return null;
  const { contacts, orders } = report.data;
  return <>
    <section className="card">
      <div className="card-head"><h2>Clientes atendidos pelo WhatsApp</h2></div>
      {!contacts.length ? <Empty title="Nenhum cliente cadastrado com atendimento neste período.">Os resultados aparecem quando o celular do atendimento consta no cadastro do cliente.</Empty> : (
        <div className="table-wrap" style={{ border: 0 }}><table className="table">
          <thead><tr><th>Cliente</th><th>Atendimento</th><th>Produto de interesse</th><th>Visita prevista</th></tr></thead>
          <tbody>{contacts.map((c) => (
            <tr key={c.contact_id}>
              <td><Link to={`/app/contatos/${c.contact_id}`}>{c.customer_name}</Link></td>
              <td>{signalLabel(c.kind)}<div className="subtle">{formatInstant(c.occurred_at)}</div></td>
              <td>{c.product_interest ?? '—'}</td><td>{c.scheduled_at ? formatInstant(c.scheduled_at) : '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
    <section className="card">
      <div className="card-head"><h2>Vendas após atendimento no WhatsApp</h2></div>
      {!orders.length ? <Empty title="Nenhuma venda confirmada após atendimento neste período." /> : (
        <div className="table-wrap" style={{ border: 0 }}><table className="table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Data da venda</th><th>Atendimento</th><th className="num">Valor</th></tr></thead>
          <tbody>{orders.map((o) => (
            <tr key={o.origin + o.number}>
              <td>{o.order_id ? <Link to={`/app/vendas/${o.order_id}`}>#{o.number}</Link> : <>#{o.number}<div className="subtle">Olist</div></>}</td>
              <td><Link to={`/app/contatos/${o.contact_id}`}>{o.customer_name}</Link></td>
              <td>{o.origin === 'OLIST' ? formatDay(o.confirmed_at) : formatInstant(o.confirmed_at)}</td><td>{signalLabel(o.kind)}</td><td className="num">{formatCents(o.total_cents)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  </>;
}

export function AIResultsPage() {
  const [params] = useSearchParams();
  const [view, setView] = useState<'sales' | 'signals' | 'commission'>(params.get('aba') === 'vendas' ? 'sales' : 'signals');
  const [showScheduled, setShowScheduled] = useState(false);
  const [from, setFrom] = useState(monthPeriod().from);
  const [to, setTo] = useState(monthPeriod().to);
  const rep = useLoad(() => view === 'commission' ? api.get<Report>(`/api/v1/reports/ai?from=${from}&to=${to}`) : Promise.resolve(null), [from, to, view]);
  const charges = useLoad(() => view === 'commission' ? api.get<Charge[]>(`/api/v1/ai-charges?from=${from}&to=${to}`) : Promise.resolve([]), [from, to, view]);
  const cmd = useCommand();
  const [rule, setRule] = useState({ pct: '', days: '90' });
  const r = rep.data;
  const review = async (c: Charge, confirmation: 'CONFIRMED' | 'REJECTED') => {
    const note = confirmation === 'REJECTED' ? window.prompt('Motivo (ex.: não caiu no banco)') : undefined;
    if (confirmation === 'REJECTED' && !note) return;
    if (await cmd.run('POST', `/api/v1/ai-charges/${c.id}/review`, { expected_version: c.version, confirmation, ...(note ? { note } : {}) }, { success: 'Cobrança revisada.' })) { rep.reload(); charges.reload(); }
  };
  return (
    <>
      <PageHead title="Vendas IA" subtitle="A Karen registra quem quer comprar ou visitar. Cada intenção vira um cartão em Negociações, e a venda conta aqui quando o pedido é confirmado.">
        <Link className="btn" to="/app/pipeline"><Icon name="kanban" /> Negociações</Link>
      </PageHead>
      <div className="filters">
        <Segmented label="Vendas IA" value={view} onChange={setView} options={[['signals', 'Intenções'], ['sales', 'Vendas e clientes'], ['commission', 'Comissões e cobranças']] as const} />
        <div className="grow" />
        <PeriodFilter value={{ from, to }} onChange={(p) => { setFrom(p.from); setTo(p.to); }} />
      </div>
      {view === 'sales' && <WhatsAppResults from={from} to={to} />}
      {view === 'signals' && <>
        <SignalList from={from} to={to} />
        <details className="more" open={showScheduled} onToggle={(event) => setShowScheduled(event.currentTarget.open)}>
          <summary>Acompanhar visitas com horário marcado</summary>
          {showScheduled && <ScheduledVisits />}
        </details>
      </>}
      {view === 'commission' && <>
      {rep.loading ? <Loading /> : rep.error ? <ErrorBox error={rep.error} onRetry={rep.reload} /> : r && (<>
        <div className="stats">
          <div className="stat"><div className="k">Clientes trazidos</div><div className="v">{r.customers_attributed}</div></div>
          <div className="stat"><div className="k">Visitas</div><div className="v">{r.visits.scheduled}</div><div className="subtle">{r.visits.attended} compareceram</div></div>
          <div className="stat"><div className="k">Vendas atribuídas</div><div className="v money">{formatCents(r.base_orders_cents)}</div><div className="subtle">{r.orders.length} pedido(s)</div></div>
          <div className="stat"><div className="k">Comissão confirmada</div><div className="v money">{r.commission_confirmed_cents ? formatCents(r.commission_confirmed_cents) : '—'}</div>
            {r.rule ? <div className="subtle">{r.rule.bps / 100}% · janela {r.rule.window_days} dias</div> : <div className="subtle">Regra não definida</div>}</div>
          <div className="stat"><div className="k">A confirmar</div><div className="v money">{r.commission_pending_cents ? formatCents(r.commission_pending_cents) : '—'}</div><div className="subtle">pagamentos informados</div></div>
        </div>
        <section className="card">
          <div className="card-head"><h2>Vendas de clientes trazidos pela IA</h2></div>
          {!r.orders.length ? <Empty title="Nenhuma venda atribuída no período." /> : (
            <div className="table-wrap" style={{ border: 0 }}><table className="table">
              <thead><tr><th>Pedido</th><th>Data</th><th>Cliente</th><th>Vendedor</th><th>Origem</th><th className="num">Valor (sem frete)</th><th /></tr></thead>
              <tbody>{r.orders.map((o) => (
                <tr key={o.order_id}><td><Link to={`/app/vendas/${o.order_id}`}>#{o.number}</Link></td><td>{formatInstant(o.confirmed_at)}</td>
                  <td>{o.customer_name}</td><td>{o.seller_name}</td><td><Status tone="info">{REASON[o.reason]}</Status></td><td className="num">{formatCents(o.base_cents)}</td>
                  <td><button className="btn btn-ghost btn-sm" onClick={async () => {
                    const reason = window.prompt('Por que este cliente não deve contar para a IA?'); if (!reason) return;
                    if (await cmd.run('POST', `/api/v1/ai-attributions/${o.contact_id}/removal`, { reason }, { success: 'Contestação registrada.' })) rep.reload();
                  }}>Contestar</button></td></tr>))}</tbody></table></div>)}
        </section>
      </>)}
      <section className="card">
        <div className="card-head"><h2>Pix e links gerados pela IA</h2></div>
        {charges.loading ? <Loading /> : !charges.data?.length ? <Empty title="Nenhuma cobrança no período." /> : (
          <div className="table-wrap" style={{ border: 0 }}><table className="table">
            <thead><tr><th>Data</th><th>Cliente</th><th>Descrição</th><th className="num">Valor</th><th>Situação</th><th>Conferência</th><th /></tr></thead>
            <tbody>{charges.data.map((c) => (
              <tr key={c.id}><td>{formatInstant(c.created_at)}</td><td><Link to={`/app/contatos/${c.contact_id}`}>{c.contact_name}</Link></td>
                <td>{c.kind === 'PIX' ? 'Pix' : 'Link'} · {c.description}<div className="subtle">{c.provider}{c.order_number ? ` · pedido #${c.order_number}` : ''}</div></td>
                <td className="num">{formatCents(c.paid_amount_cents ?? c.amount_cents)}</td>
                <td><Status tone={(CSTATE[c.state]?.[0] ?? 'neutral') as 'info'}>{CSTATE[c.state]?.[1] ?? c.state}</Status></td>
                <td>{c.confirmation === 'CONFIRMED' ? <Status tone="ok">Confirmado</Status> : c.confirmation === 'REJECTED' ? <Status tone="danger">Recusado</Status> : <span className="subtle">Pendente</span>}</td>
                <td>{c.state === 'PAID_REPORTED' && c.confirmation === 'PENDING' && <div className="unit-row">
                  <button className="btn btn-sm btn-primary" disabled={cmd.busy} onClick={() => void review(c, 'CONFIRMED')}>Caiu na conta</button>
                  <button className="btn btn-sm" disabled={cmd.busy} onClick={() => void review(c, 'REJECTED')}>Não caiu</button></div>}</td></tr>))}
            </tbody></table></div>)}
      </section>
      <section className="card">
        <div className="card-head"><h2>Regra de comissão da IA</h2>{r?.rule && <Status tone="ok">Versão {r.rule.version}</Status>}</div>
        <p className="subtle" style={{ marginBottom: 12 }}>Percentual sobre vendas (sem frete) de clientes trazidos pela IA dentro da janela, mais cobranças da IA pagas que não viraram pedido.</p>
        <form className="form-grid" onSubmit={async (e) => {
          e.preventDefault();
          const body = { expected_version: r?.rule?.version ?? 0, bps: Math.round(Number(rule.pct.replace(',', '.')) * 100), window_days: Number(rule.days) };
          if (await cmd.run('POST', '/api/v1/admin/ai-commission-rules', body, { success: 'Regra salva.' })) rep.reload();
        }}>
          <Field label="Comissão (%)">{(p) => <input {...p} className="input" inputMode="decimal" required value={rule.pct} onChange={(e) => setRule({ ...rule, pct: e.target.value })} placeholder={r?.rule ? String(r.rule.bps / 100) : '5'} />}</Field>
          <Field label="Janela (dias)" help="Quanto tempo depois do 1º contato a venda ainda conta">{(p) => <input {...p} className="input" type="number" min={1} max={730} value={rule.days} onChange={(e) => setRule({ ...rule, days: e.target.value })} />}</Field>
          <div className="form-actions" style={{ alignSelf: 'end' }}><button className="btn btn-primary" disabled={cmd.busy}>Salvar</button></div>
        </form>
      </section>
      {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
      </>}
    </>
  );
}
