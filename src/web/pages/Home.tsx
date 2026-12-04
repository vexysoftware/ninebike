import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { HttpError, api, describeError, supabase } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Avatar, Dialog, Empty, ErrorBox, Field, Icon, Loading, Status, formatCents, formatPhone, useLoad, waLink, Select } from '../components/ui';
import { PROFILE_LABEL, useSession, type Session } from '../session';
import { MfaPrompt } from './Auth';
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
  const growth = d && d.previous_month.total_cents !== '0'
    ? Math.round((Number(d.month.total_cents) / Number(d.previous_month.total_cents) - 1) * 100) : null;
  const late = agenda.data?.filter((a) => Date.parse(a.due_at) < now).length ?? 0;
  const top = d?.ranking?.length ? Math.max(...d.ranking.map((r) => Number(r.total))) : 0;
  const Stat = ({ to, k, icon, v, sub }: { to?: string; k: string; icon: string; v: string | number; sub?: React.ReactNode }) => {
    const inner = <><div className="k"><Icon name={icon} />{k}</div><div className="v">{v}</div>{sub && <div className="subtle">{sub}</div>}</>;
    return to ? <Link to={to} className="stat stat-link">{inner}</Link> : <div className="stat">{inner}</div>;
  };
  return (
    <>
      <PageHead title={`${greeting()}, ${session?.name.split(' ')[0] ?? ''}`} subtitle={dayFmt.format(new Date()).replace(/^./, (c) => c.toUpperCase())}>
        <Link to="/app/propostas/nova" className="btn"><Icon name="receipt" /> Nova proposta</Link>
        <Link to="/app/venda-rapida" className="btn btn-primary"><Icon name="bolt" /> Venda rápida</Link>
      </PageHead>
      {dash.error && <ErrorBox error={dash.error} onRetry={dash.reload} />}
      {dash.loading && !d && <div className="stats">{[0, 1, 2, 3].map((i) => <div className="stat" key={i}><div className="skeleton" style={{ width: '50%' }} /><div className="skeleton" style={{ height: 28, width: '70%' }} /></div>)}</div>}
      {d && (
        <div className="stats">
          <Stat to="/app/vendas" icon="cart" k={storeScope ? 'Vendas no mês' : 'Minhas vendas'} v={formatCents(d.month.total_cents)}
            sub={<>{growth !== null && <span className={`delta ${growth >= 0 ? 'delta-up' : 'delta-down'}`}><Icon name={growth >= 0 ? 'trendUp' : 'trendDown'} />{growth > 0 ? '+' : ''}{growth}%</span>}
              {d.month.orders} {d.month.orders === 1 ? 'pedido' : 'pedidos'}{growth !== null && ' vs. mês anterior'}</>} />
          <Stat icon="tag" k="Ticket médio" v={formatCents(d.month.average_cents)} sub="Pedidos confirmados no mês" />
          <Stat to="/app/comissoes" icon="money" k="Minha comissão" v={d.commission_configured ? formatCents(d.my_commission_cents) : '—'}
            sub={d.commission_configured ? 'Prevista no mês' : 'Regra não configurada'} />
          <Stat to="/app/pipeline" icon="users" k="Novos leads" v={d.new_leads_7d} sub="Últimos 7 dias" />
          {storeScope && d.fiscal_pending_review ? <Stat to="/app/notas" icon="receipt" k="Notas para revisar" v={d.fiscal_pending_review} sub="Aguardando aprovação" />
            : <Stat icon="clock" k="Reservas ativas" v={d.active_reservations} sub="Unidades separadas" />}
        </div>)}
      <div className="home-grid">
        <div className="home-col">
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
  low_stock: Array<{ id: string; name: string; available: number; minimum: number }>; active_reservations: number; fiscal_pending_review: number | null; new_leads_7d: number };
type Profile = Session['profile'];
type Users = { users: Array<{ id: string; name: string; email: string; active: boolean; profile: Profile; version: number }>; invitations: Array<{ id: string; email: string; name: string; profile: Profile; created_at: string }> };
type StageRow = { id: string; name: string; kind: 'OPEN' | 'WON' | 'LOST'; position: number; version: number; total: number };

export function SettingsPage() {
  const { session, can } = useSession();
  const manageAccess = can('users.manage');
  const [params, setParams] = useSearchParams();
  const sections = [['equipe', 'Equipe e acesso'], ['loja', 'Operação da loja'], ['integracoes', 'Integrações']] as const;
  const section = manageAccess ? sections.find(([id]) => id === params.get('secao'))?.[0] ?? 'equipe' : 'loja';
  const users = useLoad(() => manageAccess ? api.get<Users>('/api/v1/admin/users') : Promise.resolve(null), [manageAccess]);
  const stages = useLoad(() => api.get<StageRow[]>('/api/v1/pipeline-stages?limit=1'), []);
  const settings = useLoad(() => manageAccess ? api.get<{ default_lead_owner_id: string | null; version: number }>('/api/v1/crm/settings') : Promise.resolve(null), [manageAccess]);
  const [invite, setInvite] = useState(false);
  const [mfaRetry, setMfaRetry] = useState<null | (() => Promise<unknown>)>(null);
  const [newStage, setNewStage] = useState('');
  const cmd = useCommand();

  // Ato sensível: se a API pedir MFA recente, pede o TOTP e repete a mesma intenção (mesma chave).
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
  async function renameStage(s: StageRow) {
    const name = window.prompt('Novo nome da etapa', s.name)?.trim();
    if (name && name !== s.name && (await cmd.run('PATCH', `/api/v1/pipeline-stages/${s.id}`, { expected_version: s.version, name }, { success: 'Etapa renomeada.' }))) stages.reload();
  }
  async function archiveStage(s: StageRow) {
    if (window.confirm(`Arquivar a etapa “${s.name}”? O histórico é preservado.`) && (await cmd.run('POST', `/api/v1/pipeline-stages/${s.id}/archive`, { expected_version: s.version }, { success: 'Etapa arquivada.' }))) stages.reload();
  }
  async function addStage(e: FormEvent) {
    e.preventDefault();
    const pos = Math.max(0, (stages.data ?? []).filter((s) => s.kind === 'OPEN').length);
    if (newStage.trim() && (await cmd.run('POST', '/api/v1/pipeline-stages', { name: newStage.trim(), position: pos, kind: 'OPEN' }, { success: 'Etapa criada.' }))) { setNewStage(''); stages.reload(); }
  }

  return (
    <>
      <PageHead title="Configurações" />
      {manageAccess && <div className="toolbar" role="group" aria-label="Seções de configurações">
        {sections.map(([id, label]) => <button key={id} type="button" aria-pressed={section === id} className={`btn ${section === id ? 'btn-primary' : ''}`} onClick={() => setParams({ secao: id }, { replace: true })}>{label}</button>)}
      </div>}
      {section === 'equipe' && <>
      <section className="card">
        <div className="card-head"><h2>Equipe</h2><button className="btn btn-primary" onClick={() => setInvite(true)}><Icon name="plus" /> Convidar pessoa</button></div>
        {users.loading ? <Loading /> : users.error ? <ErrorBox error={users.error} onRetry={users.reload} /> : (
          <div className="table-wrap" style={{ border: 0 }}><table className="table">
            <thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Situação</th><th /></tr></thead>
            <tbody>
              {users.data!.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}{u.id === session?.user_id && <span className="subtle"> (você)</span>}</td><td>{u.email}</td>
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
      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2>Etapas das negociações</h2></div>
          {stages.loading ? <Loading /> : stages.error ? <ErrorBox error={stages.error} onRetry={stages.reload} /> : (
            <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
              {stages.data?.map((s, i) => (
                <li key={s.id} className="unit-row" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
                  <span style={{ flex: 1 }}>{s.name} <span className="subtle">· {s.kind === 'OPEN' ? 'Em aberto' : s.kind === 'WON' ? 'Ganho' : 'Perdido'} · {s.total}</span></span>
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Subir ${s.name}`} disabled={i === 0 || cmd.busy} onClick={() => void moveStage(i, -1)}><Icon name="arrowUp" /></button>
                  <button className="btn btn-ghost btn-sm icon-btn" aria-label={`Descer ${s.name}`} disabled={i === stages.data!.length - 1 || cmd.busy} onClick={() => void moveStage(i, 1)}><Icon name="arrowDown" /></button>
                  <button className="btn btn-sm" onClick={() => void renameStage(s)}>Renomear</button>
                  <button className="btn btn-sm" disabled={s.total > 0} title={s.total > 0 ? 'Mova as oportunidades antes' : undefined} onClick={() => void archiveStage(s)}>Arquivar</button>
                </li>))}
            </ol>
          )}
          <form onSubmit={addStage} className="toolbar" style={{ marginTop: 16 }}>
            <div className="field search"><label htmlFor="ns">Nova etapa em aberto</label><input id="ns" className="input" value={newStage} onChange={(e) => setNewStage(e.target.value)} /></div>
            <button className="btn">Adicionar</button>
          </form>
        </section>
        {manageAccess && <section className="card">
          <div className="card-head"><h2>Entrada de novos clientes</h2></div>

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
      {manageAccess && <><StoreCard /><PolicyCard /><FiscalSettingsCard /></>}
      </>}
      {section === 'integracoes' && <>
      <AgentKeysCard />
      <WebhooksCard />
      </>}
      <InviteDialog open={invite} onClose={() => setInvite(false)} onDone={() => { setInvite(false); users.reload(); }} sensitive={sensitive} />
      <MfaPrompt open={!!mfaRetry} onCancel={() => setMfaRetry(null)} onDone={async () => { const fn = mfaRetry!; setMfaRetry(null); await sensitive(fn); }} />
      {cmd.error instanceof HttpError && cmd.error.code !== 'MFA_RECENCY_REQUIRED' && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </>
  );
}

function ProfileOptions() {
  return <>{Object.entries(PROFILE_LABEL).map(([role, label]) => <option key={role} value={role}>{label}</option>)}</>;
}

function InviteDialog({ open, onClose, onDone, sensitive }: { open: boolean; onClose: () => void; onDone: () => void; sensitive: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [f, setF] = useState({ name: '', email: '', profile: 'SELLER' });
  const cmd = useCommand();
  return (
    <Dialog open={open} title="Convidar pessoa" onClose={onClose}>
      <form style={{ display: 'grid', gap: 16 }} onSubmit={(e) => {
        e.preventDefault();
        void sensitive(async () => {
          let mfa = false;
          const r = await cmd.run('POST', '/api/v1/admin/invitations', f, { quiet: true, success: 'Convite enviado por e-mail.', onError: (er) => { mfa = er instanceof HttpError && er.code === 'MFA_RECENCY_REQUIRED'; } });
          if (r) { setF({ name: '', email: '', profile: 'SELLER' }); onDone(); }
          return mfa ? 'MFA' : r;
        });
      }}>

        <Field label="Nome">{(p) => <input {...p} required className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="E-mail">{(p) => <input {...p} required className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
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
    <section className="card">
      <div className="card-head"><h2>Segundo fator (TOTP)</h2>{verified && <Status tone="ok">Ativo</Status>}</div>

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
    </section>
  );
}

function PolicyCard() {
  const pol = useLoad(() => api.get<{ revision: number; reservation_minutes: number; quote_validity_minutes: number; seller_max_discount_bps: number } | null>('/api/v1/commercial-policy'), []);
  const [f, setF] = useState({ resH: '', valD: '', disc: '' });
  const cmd = useCommand();
  const p = pol.data;
  return (
    <section className="card">
      <div className="card-head"><h2>Política comercial</h2>{p ? <Status tone="ok">Revisão {p.revision}</Status> : <Status tone="warn">Não configurada</Status>}</div>

      {p && <p style={{ marginBottom: 12 }}>Reserva {p.reservation_minutes / 60} h · validade da proposta {p.quote_validity_minutes / 1440} dia(s) · desconto da vendedora até {p.seller_max_discount_bps / 100}%</p>}
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        const body = { expected_revision: p?.revision ?? 0, reservation_minutes: Math.round(Number(f.resH.replace(',', '.')) * 60),
          quote_validity_minutes: Math.round(Number(f.valD.replace(',', '.')) * 1440), seller_max_discount_bps: Math.round(Number(f.disc.replace(',', '.')) * 100) };
        if (await cmd.run('POST', '/api/v1/admin/policy-versions', body, { success: 'Política salva.' })) pol.reload();
      }}>
        <Field label="Prazo da reserva (horas)">{(x) => <input {...x} className="input" inputMode="decimal" value={f.resH} onChange={(e) => setF({ ...f, resH: e.target.value })} placeholder="48" />}</Field>
        <Field label="Validade da proposta (dias)">{(x) => <input {...x} className="input" inputMode="decimal" value={f.valD} onChange={(e) => setF({ ...f, valD: e.target.value })} placeholder="7" />}</Field>
        <Field label="Desconto máximo da vendedora (%)">{(x) => <input {...x} className="input" inputMode="decimal" value={f.disc} onChange={(e) => setF({ ...f, disc: e.target.value })} placeholder="5" />}</Field>
        <div className="form-actions" style={{ alignSelf: 'end' }}><button className="btn btn-primary" disabled={cmd.busy}>Salvar nova revisão</button></div>
      </form>
      {cmd.error != null && <div className="alert alert-danger" style={{ marginTop: 12 }}>{describeError(cmd.error)}</div>}
    </section>
  );
}
