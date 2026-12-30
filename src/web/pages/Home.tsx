import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { HttpError, api, describeError, supabase } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { MonthlySales, type SalesMonth } from '../components/MonthlySales';
import { Avatar, Dialog, Empty, Segmented, ErrorBox, Field, Icon, KarenChip, Loading, Status, formatCents, formatDay, formatPhone, useLoad, waLink, Select } from '../components/ui';
import { PROFILE_LABEL, useSession, type Session } from '../session';
import { PasswordPrompt, PasswordSettings } from './Auth';
import { FiscalSettingsCard } from './Fiscal';
import { AgentKeysCard, WebhooksCard } from './Commissions';
import { FollowupsCard } from './SalesKit';
import { StoreCard } from './Receipt';

const dayFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long' });
const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const shortDay = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short' });
function greeting() {
  const h = Number(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}
/** Data relativa curta para listas: "Hoje 14:30", "Amanhã 09:00", "12 dez 10:00". */
function when(iso: string, todayKey: string) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
  const diff = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${todayKey}T00:00:00Z`)) / 86400000);
  const label = diff === 0 ? 'Hoje' : diff === 1 ? 'Amanhã' : diff === -1 ? 'Ontem' : shortDay.format(new Date(iso)).replace('.', '');
  return `${label} · ${timeFmt.format(new Date(iso))}`;
}

type Agenda = Array<{ id: string; body: string; due_at: string; opportunity_id: string | null; contact_id: string; contact_name: string }>;

export function HomePage() {
  const { session } = useSession();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const agenda = useLoad(() => api.get<Agenda>('/api/v1/activities/agenda'), []);
  const bdays = useLoad(() => api.get<{ data: Array<{ contact_id: string; name: string; mobile_phone: string }> }>(`/api/v1/contacts/birthdays?from=${today}&to=${tomorrow}`), []);
  const dash = useLoad(() => api.get<Dashboard>('/api/v1/dashboard'), []);
  const [allAgenda, setAllAgenda] = useState(false);
  const now = Date.now();
  const d = dash.data;
  const storeScope = session?.scope === 'STORE';
  const late = agenda.data?.filter((a) => Date.parse(a.due_at) < now).length ?? 0;
  const top = d?.ranking?.length ? Math.max(...d.ranking.map((r) => Number(r.total))) : 0;
  const months = d?.months;
  // Proprietário: o mês soma Olist e Ninebike até o corte. Vendedor: os próprios pedidos no Ninebike.
  const sold = months ? { total: months[11].total_cents, orders: months[11].orders, priced: months[11].orders - months[11].without_total, before: months[10].total_cents }
    : d && { total: d.month.total_cents, orders: d.month.orders, priced: d.month.orders, before: d.previous_month.total_cents };
  const growth = sold && sold.before !== '0' ? Math.round((Number(sold.total) / Number(sold.before) - 1) * 100) : null;
  const lastMonth = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long' }).format(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)));
  const tiles: Array<{ to: string; icon: string; k: string; v: string | number }> = !d ? [] : d.karen ? [
    { to: '/app/ia', icon: 'spark', k: 'Intenções', v: d.karen.signals },
    { to: '/app/pipeline', icon: 'kanban', k: 'Em negociação', v: d.karen.open_leads },
    { to: '/app/ia?aba=vendas', icon: 'cart', k: 'Vendas', v: d.karen.orders },
    { to: '/app/ia?aba=vendas', icon: 'money', k: 'Vendido', v: formatCents(d.karen.total_cents) },
  ] : [
    { to: '/app/pipeline', icon: 'users', k: 'Leads em 7 dias', v: d.new_leads_7d },
    { to: '/app/comissoes', icon: 'money', k: 'Minha comissão', v: d.commission_configured ? formatCents(d.my_commission_cents) : '—' },
  ];
  return (
    <>
      <PageHead title={`${greeting()}, ${session?.name.split(' ')[0] ?? ''}`} subtitle={dayFmt.format(new Date()).replace(/^./, (c) => c.toUpperCase())} />
      {dash.error && <ErrorBox error={dash.error} onRetry={dash.reload} />}
      {dash.loading && !d && <div className="dash"><div className="card dash-hero"><Loading rows={4} /></div><div className="card dash-chart"><Loading rows={4} /></div></div>}
      {d && sold && (
        <div className="dash" data-simple={!months || undefined}>
          <section className="card dash-hero">
            <div className="card-head"><span className="tile-icon"><Icon name="wallet" /></span><h2>{storeScope ? 'Vendas no mês' : 'Minhas vendas no mês'}</h2></div>
            <p className="dash-total">{formatCents(sold.total)}</p>
            <p className="dash-note">
              {growth !== null && <span className={`delta ${growth >= 0 ? 'delta-up' : 'delta-down'}`}><Icon name={growth >= 0 ? 'trendUp' : 'trendDown'} />{growth > 0 ? '+' : ''}{growth}%</span>}
              {growth !== null && `ante ${lastMonth} inteiro · `}{sold.orders} {sold.orders === 1 ? 'venda' : 'vendas'}</p>
            <div className="dash-actions">
              <Link to="/app/venda-rapida" className="btn btn-primary"><Icon name="bolt" /> Venda rápida</Link>
              <Link to="/app/propostas/nova" className="btn btn-solid"><Icon name="receipt" /> Nova proposta</Link>
            </div>
            <h3 className="dash-sub">{d.karen ? <><Icon name="spark" />Karen neste mês</> : 'Seu mês'}</h3>
            <div className="dash-tiles">{tiles.map((t) => (
              <Link key={t.k} to={t.to} className="dash-tile"><span className="k"><Icon name={t.icon} />{t.k}</span><strong>{t.v}</strong></Link>))}</div>
          </section>
          <section className="card dash-stat">
            <div className="card-head"><span className="tile-icon"><Icon name="tag" /></span><h2>Ticket médio</h2></div>
            <p className="dash-value">{formatCents(sold.priced ? String(Math.round(Number(sold.total) / sold.priced)) : '0')}</p>
            <p className="subtle">Por venda, neste mês</p>
          </section>
          {storeScope && d.fiscal_pending_review ? <Link to="/app/notas" className="card dash-stat">
            <div className="card-head"><span className="tile-icon"><Icon name="receipt" /></span><h2>Notas para revisar</h2></div>
            <p className="dash-value">{d.fiscal_pending_review}</p><p className="subtle">Aguardando aprovação</p>
          </Link> : <section className="card dash-stat">
            <div className="card-head"><span className="tile-icon"><Icon name="clock" /></span><h2>Reservas ativas</h2></div>
            <p className="dash-value">{d.active_reservations}</p><p className="subtle">Unidades separadas</p>
          </section>}
          {months && <section className="card dash-chart">
            <div className="card-head"><span className="tile-icon"><Icon name="chart" /></span><h2>Vendas por mês</h2><span className="subtle">Olist e Ninebike</span></div>
            <MonthlySales months={months} />
          </section>}
        </div>)}
      <div className="home-grid">
        <div className="home-col">
          {d && <section className="card">
            <div className="card-head"><span className="tile-icon"><Icon name="cart" /></span><h2>Últimas vendas</h2><Link to="/app/vendas" className="subtle">Ver todas <Icon name="arrowRight" /></Link></div>
            {!d.recent_sales.length ? <Empty icon="cart" title="Nenhuma venda ainda." /> : (
              <ul className="rows">{d.recent_sales.map((r) => (
                <li key={`${r.origin}-${r.number}`}>
                  <Avatar name={r.customer} />
                  <div className="row-main">
                    {r.id ? <Link className="row-title" to={`/app/vendas/${r.id}`}>{r.customer}</Link> : <span className="row-title">{r.customer}</span>}
                    <span className="row-meta">#{r.number} · {formatDay(r.at)}{r.origin === 'OLIST' && ' · Olist'}</span></div>
                  {r.from_karen && <KarenChip />}
                  <strong className="num">{formatCents(r.total_cents)}</strong>
                </li>))}</ul>)}
          </section>}
          <section className="card">
            <div className="card-head">
              <h2>Retornos agendados {agenda.data && <span className="count">{agenda.data.length}</span>}</h2>
              {late > 0 && <Status tone="danger">{late} {late === 1 ? 'atrasado' : 'atrasados'}</Status>}
            </div>
            {agenda.loading ? <Loading /> : agenda.error ? <ErrorBox error={agenda.error} onRetry={agenda.reload} /> : !agenda.data?.length ? <Empty icon="calendar" title="Nada agendado." /> : (
              <>
                <ul className="rows">{(allAgenda ? agenda.data : agenda.data.slice(0, 6)).map((a) => {
                  const overdue = Date.parse(a.due_at) < now;
                  return (
                    <li key={a.id}>
                      <Avatar name={a.contact_name} />
                      <div className="row-main">
                        <Link className="row-title" to={a.opportunity_id ? `/app/pipeline?abrir=${a.opportunity_id}` : `/app/contatos/${a.contact_id}`}>{a.contact_name}</Link>
                        <span className="row-meta" title={a.body}>{a.body}</span>
                      </div>
                      <div className="when">{overdue ? <Status tone="danger">Atrasado</Status> : null}<span>{when(a.due_at, today)}</span></div>
                    </li>);
                })}</ul>
                {agenda.data.length > 6 && <button className="btn btn-ghost btn-sm rows-more" onClick={() => setAllAgenda(!allAgenda)}>
                  {allAgenda ? 'Mostrar menos' : `Ver todos os ${agenda.data.length}`}</button>}
              </>)}
          </section>
          <FollowupsCard />
        </div>
        <div className="home-col">
          <section className="card">
            <div className="card-head"><h2>Aniversariantes de hoje</h2><Link to="/app/aniversariantes" className="subtle">Calendário <Icon name="arrowRight" /></Link></div>
            {bdays.loading ? <Loading rows={2} /> : bdays.error ? <ErrorBox error={bdays.error} onRetry={bdays.reload} /> : !bdays.data?.data.length ? <Empty icon="cake" title="Nenhum aniversário hoje." /> : (
              <ul className="rows">{bdays.data.data.map((b) => (
                <li key={b.contact_id}>
                  <Avatar name={b.name} />
                  <div className="row-main"><Link className="row-title" to={`/app/contatos/${b.contact_id}`}>{b.name}</Link><span className="row-meta">{formatPhone(b.mobile_phone)}</span></div>
                  <a className="btn btn-sm" target="_blank" rel="noreferrer" href={`${waLink(b.mobile_phone)}?text=${encodeURIComponent(`Parabéns, ${b.name.split(' ')[0]}! 🎉 A Ninebike te deseja um ano incrível. Passa aqui na loja que tem um presente pra você! 🚲⚡`)}`}>
                    <Icon name="chat" /> Parabenizar</a>
                </li>))}</ul>)}
          </section>
          {d && d.low_stock.length > 0 && (
            <section className="card">
              <div className="card-head"><h2>Repor estoque <span className="count">{d.low_stock.length}</span></h2><Link to="/app/estoque" className="subtle">Catálogo <Icon name="arrowRight" /></Link></div>
              <ul className="rows">{d.low_stock.slice(0, 6).map((x) => (
                <li key={x.id}>
                  <span className="thumb"><Icon name="box" /></span>
                  <div className="row-main"><Link className="row-title" to={`/app/estoque/${x.id}`}>{x.name}</Link>
                    <span className="row-meta">Estoque mínimo: {x.minimum} un.</span></div>
                  <div className="row-side">
                    <span className="stock-meter" data-empty={x.available === 0 || undefined} aria-hidden="true"><span style={{ width: `${Math.min(100, (x.available / Math.max(1, x.minimum)) * 100)}%` }} /></span>
                    <Status tone={x.available === 0 ? 'danger' : 'warn'}>{x.available === 0 ? 'Esgotado' : `${x.available} un.`}</Status>
                  </div>
                </li>))}</ul>
            </section>)}
          {storeScope && d && (
            <section className="card">
              <div className="card-head"><h2>Ranking do mês</h2></div>
              {!d.ranking?.length ? <Empty icon="chart" title="Sem vendas ainda." /> : (
                <ol className="rows">{d.ranking.map((r, i) => (
                  <li key={i}>
                    <Avatar name={r.seller_name} />
                    <div className="row-main">
                      <span className="row-title">{r.seller_name}</span>
                      <span className="row-meta">{i + 1}º lugar · {r.orders} {r.orders === 1 ? 'pedido' : 'pedidos'}</span>
                      <span className="rank-bar" aria-hidden="true"><span style={{ width: `${top ? (Number(r.total) / top) * 100 : 0}%` }} /></span>
                    </div>
                    <strong className="num">{formatCents(r.total)}</strong>
                  </li>))}</ol>)}
            </section>)}
        </div>
      </div>
    </>
  );
}

type Dashboard = { month: { orders: number; total_cents: string; average_cents: string }; previous_month: { orders: number; total_cents: string };
  ranking: Array<{ seller_name: string; orders: number; total: string }> | null; my_commission_cents: string; commission_configured: boolean;
  months: SalesMonth[] | null; karen: { signals: number; open_leads: number; orders: number; total_cents: string } | null;
  recent_sales: Array<{ origin: 'NINEBIKE' | 'OLIST'; id: string | null; number: string; customer: string; at: string; total_cents: string | null; from_karen: boolean }>;
  low_stock: Array<{ id: string; name: string; available: number; minimum: number }>; active_reservations: number; fiscal_pending_review: number | null; new_leads_7d: number };
type Profile = Session['profile'];
type Users = { users: Array<{ id: string; name: string; email: string; active: boolean; profile: Profile; version: number }>; invitations: Array<{ id: string; email: string; name: string; profile: Profile; created_at: string }> };
type StageRow = { id: string; name: string; kind: 'OPEN' | 'WON' | 'LOST'; position: number; version: number; total: number };

export function SettingsPage() {
  const { session, can } = useSession();
  const manageAccess = can('users.manage');
  const [params, setParams] = useSearchParams();
  const sections = [
    ...(manageAccess ? [['equipe', 'Equipe e acesso']] as const : []),
    ...(can('pipeline.manage') ? [['loja', 'Operação da loja']] as const : []),
    ...(manageAccess ? [['integracoes', 'Integrações']] as const : []),
    ['conta', 'Minha conta'] as const,
  ];
  const section = sections.find(([id]) => id === params.get('secao'))?.[0] ?? sections[0][0];
  const users = useLoad(() => manageAccess ? api.get<Users>('/api/v1/admin/users') : Promise.resolve(null), [manageAccess]);
  const stages = useLoad(() => section === 'loja' ? api.get<StageRow[]>('/api/v1/pipeline-stages?limit=1') : Promise.resolve(null), [section]);
  const settings = useLoad(() => manageAccess ? api.get<{ default_lead_owner_id: string | null; version: number }>('/api/v1/crm/settings') : Promise.resolve(null), [manageAccess]);
  const [invite, setInvite] = useState(false);
  const [createSeller, setCreateSeller] = useState(false);
  const [emailUser, setEmailUser] = useState<Users['users'][number] | null>(null);
  const [mfaRetry, setMfaRetry] = useState<null | (() => Promise<unknown>)>(null);
  const [newStage, setNewStage] = useState('');
  const [stageAction, setStageAction] = useState<{ stage: StageRow; kind: 'rename' | 'archive' } | null>(null);
  const cmd = useCommand();

  // Se a confirmação expirou, repete a ação após validar a senha.
  async function sensitive(fn: () => Promise<unknown>) {
    const r = await fn();
    if (r === 'MFA') setMfaRetry(() => fn);
  }
  const mfaAware = (method: 'POST' | 'PATCH', path: string, body: unknown, success: string, after: () => void) => async () => {
    let needMfa = false;
    const r = await cmd.run(method, path, body, { success, quiet: true, onError: (e) => { needMfa = e instanceof HttpError && e.code === 'MFA_RECENCY_REQUIRED'; } });
    if (r) { after(); return r; }
    return needMfa ? 'MFA' : null;
  };

  async function moveStage(i: number, dir: -1 | 1) {
    const list = [...(stages.data ?? [])];
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    await cmd.run('POST', '/api/v1/pipeline-stages/reorder', { stages: list.map((s) => ({ id: s.id, expected_version: s.version })) }, { success: 'Ordem das etapas salva.' });
    stages.reload();
  }
  async function saveStageAction(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!stageAction) return;
    const { stage, kind } = stageAction;
    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
    const path = `/api/v1/pipeline-stages/${stage.id}`;
    const version = { expected_version: stage.version };
    if (kind === 'rename' && (!name || name === stage.name)) return;
    const result = kind === 'rename'
      ? await cmd.run('PATCH', path, { ...version, name }, { success: 'Etapa renomeada.' })
      : await cmd.run('POST', path + '/archive', version, { success: 'Etapa arquivada.' });
    if (result) { setStageAction(null); stages.reload(); }
  }
  async function addStage(e: FormEvent) {
    e.preventDefault();
    const pos = Math.max(0, (stages.data ?? []).filter((s) => s.kind === 'OPEN').length);
    if (newStage.trim() && (await cmd.run('POST', '/api/v1/pipeline-stages', { name: newStage.trim(), position: pos, kind: 'OPEN' }, { success: 'Etapa criada.' }))) { setNewStage(''); stages.reload(); }
  }

  return (
    <>
      <PageHead title="Configurações" />
      {sections.length > 1 && <div className="settings-nav">
        <Segmented label="Seções de configurações" value={section} onChange={(id) => setParams({ secao: id }, { replace: true })} options={sections} />
      </div>}
      {section === 'conta' && <PasswordSettings />}
      {section === 'equipe' && <>
      <section className="card">
        <div className="card-head"><h2>Equipe</h2><div className="unit-row">
          <button className="btn" onClick={() => setInvite(true)}>Convidar pessoa</button>
          <button className="btn btn-primary" onClick={() => setCreateSeller(true)}><Icon name="plus" /> Criar conta</button>
        </div></div>
        {users.loading ? <Loading /> : users.error ? <ErrorBox error={users.error} onRetry={users.reload} /> : (
          <div className="table-wrap" style={{ border: 0 }}><table className="table">
            <thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Situação</th><th /></tr></thead>
            <tbody>
              {users.data!.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}{u.id === session?.user_id && <span className="subtle"> (você)</span>}</td>
                  <td>{u.email?.endsWith('@accounts.invalid')
                    ? <button className="btn btn-sm" onClick={() => setEmailUser(u)} disabled={!u.active || u.profile !== 'SELLER'}>Vincular e-mail</button>
                    : u.email ?? '—'}</td>
                  <td><Select className="input" aria-label={`Perfil de ${u.name}`} value={u.profile} disabled={cmd.busy} onChange={(e) => {
                    void sensitive(mfaAware('PATCH', `/api/v1/admin/users/${u.id}/access`, { expected_version: u.version, profile: e.target.value }, 'Perfil alterado.', users.reload));
                  }}><ProfileOptions /></Select></td>
                  <td>{u.active ? <Status tone="ok">Ativo</Status> : <Status tone="neutral">Desativado</Status>}</td>
                  <td><div className="unit-row">
                    <button className="btn btn-sm" onClick={() => void sensitive(mfaAware('PATCH', `/api/v1/admin/users/${u.id}/access`, { expected_version: u.version, active: !u.active }, u.active ? 'Acesso desativado.' : 'Acesso reativado.', users.reload))}>
                      {u.active ? 'Desativar' : 'Reativar'}</button>
                  </div></td>
                </tr>))}
              {users.data!.invitations.map((i) => (
                <tr key={i.id}><td>{i.name}</td><td>{i.email}</td><td>{PROFILE_LABEL[i.profile]}</td><td><Status tone="warn">Convite pendente</Status></td><td /></tr>))}
            </tbody>
          </table></div>
        )}
      </section>
      {supabase && <MfaEnrollCard />}
      </>}
      {section === 'loja' && <>
      <div className="grid-2 settings-operation">
        <section className="card">
          <div className="card-head"><h2>Etapas das negociações</h2></div>
          {stages.loading ? <Loading /> : stages.error ? <ErrorBox error={stages.error} onRetry={stages.reload} /> : (
            <ol className="settings-stages">
              {stages.data?.map((s, i) => (
                <li key={s.id}>
                  <div className="settings-stage-name"><strong>{s.name}</strong><span className="subtle"> {s.kind === 'OPEN' ? 'Em aberto' : s.kind === 'WON' ? 'Ganho' : 'Perdido'} · {s.total}</span></div>
                  <div className="settings-stage-actions">
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Subir ${s.name}`} disabled={i === 0 || cmd.busy} onClick={() => void moveStage(i, -1)}><Icon name="arrowUp" /></button>
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Descer ${s.name}`} disabled={i === stages.data!.length - 1 || cmd.busy} onClick={() => void moveStage(i, 1)}><Icon name="arrowDown" /></button>
                  <button className="btn btn-sm" onClick={() => { cmd.reset(); setStageAction({ stage: s, kind: 'rename' }); }}>Renomear</button>
                  <button className="btn btn-sm" disabled={s.total > 0} title={s.total > 0 ? 'Mova as oportunidades antes' : undefined} onClick={() => { cmd.reset(); setStageAction({ stage: s, kind: 'archive' }); }}>Arquivar</button>
                  </div>
                </li>))}
            </ol>
          )}
          <form onSubmit={addStage} className="toolbar settings-stage-add">
            <div className="field search"><label htmlFor="ns">Nova etapa em aberto</label><input id="ns" className="input" value={newStage} onChange={(e) => setNewStage(e.target.value)} /></div>
            <button className="btn" disabled={cmd.busy || !newStage.trim()}>Adicionar</button>
          </form>
        </section>
        {manageAccess && <section className="card">
          <div className="card-head"><h2>Distribuição de novos leads</h2></div>

          {settings.data && users.data && (
            <Field label="Responsável pelos novos leads">{(p) => (
              <Select {...p} className="input" value={settings.data!.default_lead_owner_id ?? ''} onChange={async (e) => {
                if (await cmd.run('PATCH', '/api/v1/crm/settings', { expected_version: settings.data!.version, default_lead_owner_id: e.target.value || null }, { success: 'Responsável salvo.' })) settings.reload();
              }}>
                <option value="">Ninguém (formulário desligado)</option>
                {users.data!.users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>)}</Field>
          )}
        </section>}
      </div>
      {manageAccess && <><StoreCard /><FiscalSettingsCard /></>}
      </>}
      {stageAction && <Dialog open title={stageAction.kind === 'rename' ? 'Renomear etapa' : 'Arquivar etapa'} onClose={() => setStageAction(null)}
        footer={<><button type="button" className="btn" onClick={() => setStageAction(null)}>Cancelar</button>
          <button form="edit-stage" className="btn btn-primary" disabled={cmd.busy}>{stageAction.kind === 'rename' ? 'Salvar nome' : 'Arquivar etapa'}</button></>}>
        <form id="edit-stage" onSubmit={saveStageAction}>
          {stageAction.kind === 'rename' ? <Field label="Nome da etapa">{(props) =>
            <input {...props} name="name" className="input" required defaultValue={stageAction.stage.name} data-dialog-autofocus />}</Field>
            : <p>Arquivar “{stageAction.stage.name}”? O histórico da etapa será preservado.</p>}
        </form>
      </Dialog>}
      {section === 'integracoes' && <>
      <AgentKeysCard />
      <WebhooksCard />
      </>}
      <InviteDialog open={invite} onClose={() => setInvite(false)} onDone={() => { setInvite(false); users.reload(); }} sensitive={sensitive} />
      {createSeller && <StaffAccountDialog onClose={() => setCreateSeller(false)} onSaved={users.reload} sensitive={sensitive} />}
      {emailUser && <StaffAccountDialog member={emailUser} onClose={() => setEmailUser(null)} onSaved={users.reload} sensitive={sensitive} />}
      <PasswordPrompt open={!!mfaRetry} onCancel={() => setMfaRetry(null)} onDone={async () => { const fn = mfaRetry!; setMfaRetry(null); await sensitive(fn); }} />
      {cmd.error instanceof HttpError && cmd.error.code !== 'MFA_RECENCY_REQUIRED' && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </>
  );
}

function ProfileOptions() {
  return <>{Object.entries(PROFILE_LABEL).map(([role, label]) => <option key={role} value={role}>{label}</option>)}</>;
}

function StaffAccountDialog({ member, onClose, onSaved, sensitive }: {
  member?: Users['users'][number]; onClose: () => void; onSaved: () => void;
  sensitive: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const cmd = useCommand();
  const title = member ? 'Vincular e-mail' : 'Criar conta';
  return <Dialog open title={title} onClose={onClose}>
    <form className="personal-profile-form" onSubmit={(e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.currentTarget));
      if (!String(values.email ?? '').trim()) delete values.email;
      void sensitive(async () => {
        let mfa = false;
        const result = await cmd.run(member ? 'PATCH' : 'POST',
          member ? `/api/v1/admin/users/${member.id}/email` : '/api/v1/admin/seller-accounts', values,
          { quiet: true, success: member ? 'E-mail vinculado.' : 'Conta criada.',
            onError: (error) => { mfa = error instanceof HttpError && error.code === 'MFA_RECENCY_REQUIRED'; } });
        if (result) { onSaved(); onClose(); }
        return mfa ? 'MFA' : result;
      });
    }}>
      {member ? <>
        <p>{member.name}</p>
        <Field label="E-mail confirmado pela vendedora">{(p) => <input {...p} className="input" name="email" type="email" required />}</Field>
      </> : <>
        <Field label="Nome">{(p) => <input {...p} className="input" name="name" maxLength={100} required />}</Field>
        <Field label="Nome de usuário">{(p) => <input {...p} className="input" name="username" minLength={3} maxLength={32} autoCapitalize="none" required />}</Field>
        <Field label="E-mail confirmado" optional>{(p) => <input {...p} className="input" name="email" type="email" maxLength={254} />}</Field>
        <Field label="Perfil">{(p) => <Select {...p} className="input" name="profile" defaultValue="SELLER"><ProfileOptions /></Select>}</Field>
        <Field label="Senha inicial" help="Use pelo menos 12 caracteres.">{(p) => <input {...p} className="input" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72} required />}</Field>
      </>}
      {cmd.error != null && !(cmd.error instanceof HttpError && cmd.error.code === 'MFA_RECENCY_REQUIRED') && <p className="alert alert-danger" role="alert">{describeError(cmd.error)}</p>}
      <div className="form-actions"><button type="button" className="btn" disabled={cmd.busy} onClick={onClose}>Cancelar</button>
        <button className="btn btn-primary" disabled={cmd.busy}>{member ? 'Vincular' : 'Criar acesso'}</button></div>
    </form>
  </Dialog>;
}

function InviteDialog({ open, onClose, onDone, sensitive }: { open: boolean; onClose: () => void; onDone: () => void; sensitive: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [f, setF] = useState({ name: '', email: '', username: '', profile: 'SELLER' });
  const cmd = useCommand();
  return (
    <Dialog open={open} title="Convidar pessoa" onClose={onClose}>
      <form style={{ display: 'grid', gap: 16 }} onSubmit={(e) => {
        e.preventDefault();
        void sensitive(async () => {
          let mfa = false;
          const { username, ...invite } = f;
          const r = await cmd.run('POST', '/api/v1/admin/invitations', { ...invite, ...(username.trim() && { username: username.trim() }) }, { quiet: true, success: 'Convite enviado por e-mail.', onError: (er) => { mfa = er instanceof HttpError && er.code === 'MFA_RECENCY_REQUIRED'; } });
          if (r) { setF({ name: '', email: '', username: '', profile: 'SELLER' }); onDone(); }
          return mfa ? 'MFA' : r;
        });
      }}>

        <Field label="Nome">{(p) => <input {...p} required className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="E-mail">{(p) => <input {...p} required className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
        <Field label="Nome de usuário" optional help="De 3 a 32 caracteres. Use letras, números, ponto, hífen ou sublinhado.">{(p) => <input {...p} className="input" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={32} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />}</Field>
        <Field label="Perfil">{(p) => <Select {...p} className="input" value={f.profile} onChange={(e) => setF({ ...f, profile: e.target.value })}><ProfileOptions /></Select>}</Field>
        {cmd.error != null && !(cmd.error instanceof HttpError && cmd.error.code === 'MFA_RECENCY_REQUIRED') && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
        <div className="form-actions"><button type="button" className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={cmd.busy}>Enviar convite</button></div>
      </form>
    </Dialog>
  );
}

function MfaEnrollCard() {
  const [qr, setQr] = useState<{ id: string; svg: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const factors = useLoad(async () => (await supabase!.auth.mfa.listFactors()).data?.totp ?? [], []);
  const verified = factors.data?.some((f) => f.status === 'verified');
  return (
    <details>
      <summary>Usar aplicativo autenticador</summary>
      {verified && <p>Código do autenticador já ativado.</p>}

      {!verified && !qr && <button className="btn" style={{ marginTop: 12 }} onClick={async () => {
        const { data, error } = await supabase!.auth.mfa.enroll({ factorType: 'totp' });
        if (error || !data) return setMsg('Não foi possível iniciar o cadastro.');
        setQr({ id: data.id, svg: data.totp.qr_code, secret: data.totp.secret });
      }}>Ativar segundo fator</button>}
      {qr && <div style={{ display: 'grid', gap: 12, marginTop: 12, maxWidth: 320 }}>
        <img src={qr.svg} alt="QR code para o aplicativo autenticador" width={200} height={200} style={{ background: '#fff', borderRadius: 8 }} />
        <span className="mono subtle">{qr.secret}</span>
        <Field label="Código gerado">{(p) => <input {...p} className="input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />}</Field>
        <button className="btn btn-primary" onClick={async () => {
          const { error } = await supabase!.auth.mfa.challengeAndVerify({ factorId: qr.id, code });
          if (error) return setMsg('Código inválido.');
          setQr(null); setMsg('Segundo fator ativado.'); factors.reload();
        }}>Confirmar</button>
      </div>}
      {msg && <p style={{ marginTop: 8 }}>{msg}</p>}
    </details>
  );
}
