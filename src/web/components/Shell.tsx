import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { HttpError, api, describeError, newKey } from '../api';
import { PROFILE_LABEL, useSession } from '../session';
import { Avatar, Icon, useToast } from './ui';
import { applyTheme, getThemePref, type ThemePref } from '../theme';

type Item = { to: string; icon: string; label: string; show?: boolean; end?: boolean };

/** Grupo recolhível do menu: abre sozinho quando a rota atual está dentro dele; anima altura e opacidade. */
function NavGroup({ id, icon, label, items, current }: { id: string; icon: string; label: string; items: Item[]; current: boolean }) {
  const [open, setOpen] = useState(current);
  useEffect(() => { if (current) setOpen(true); }, [current]);
  const visible = items.filter((i) => i.show !== false);
  if (!visible.length) return null;
  return (
    <div className="nav-group">
      <button type="button" className="nav-group-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name={icon} /> <span>{label}</span> <span className="chev"><Icon name="chevron" /></span>
      </button>
      <div className="nav-group-panel" id={id} data-open={open}>
        <div>{visible.map((i) => <NavLink key={i.to} to={i.to} tabIndex={open ? undefined : -1}><Icon name={i.icon} /> {i.label}</NavLink>)}</div>
      </div>
    </div>
  );
}

const TITLES: Array<[RegExp, string, string?]> = [
  [/^\/app\/perfil/, 'Meu perfil'], [/^\/app\/pipeline/, 'Negociações'], [/^\/app\/contatos\/./, 'Ficha de contato', '/app/contatos'], [/^\/app\/contatos/, 'Contatos'],
  [/^\/app\/estoque\/./, 'Produto', '/app/estoque'], [/^\/app\/estoque/, 'Catálogo e estoque'],
  [/^\/app\/vendas\/historico$/, 'Histórico de pedidos', '/app/vendas'], [/^\/app\/vendas\/./, 'Pedido', '/app/vendas'],
  [/^\/app\/vendas/, 'Vendas'], [/^\/app\/venda-rapida/, 'Venda rápida'], [/^\/app\/caixa/, 'Caixa do dia'], [/^\/app\/propostas/, 'Proposta'],
  [/^\/app\/visitas/, 'Visitas'], [/^\/app\/aniversariantes/, 'Aniversariantes'], [/^\/app\/importar/, 'Importar contatos'],
  [/^\/app\/oficina\/./, 'Ordem de serviço', '/app/oficina'], [/^\/app\/oficina/, 'Ordens de serviço'],
  [/^\/app\/comissoes/, 'Comissões'], [/^\/app\/notas/, 'Notas fiscais'], [/^\/app\/fornecedores/, 'Fornecedores'],
  [/^\/app\/ia/, 'Vendas IA'], [/^\/app\/financeiro/, 'Financeiro'], [/^\/app\/configuracoes/, 'Configurações'],
];
const PARENT: Record<string, string> = { '/app/contatos': 'Contatos', '/app/estoque': 'Catálogo e estoque', '/app/vendas': 'Vendas', '/app/oficina': 'Ordens de serviço' };

function Crumbs({ path }: { path: string }) {
  const hit = TITLES.find(([re]) => re.test(path));
  return (
    <nav className="crumbs" aria-label="Você está em">
      <Link to="/app" aria-label="Visão geral"><Icon name="home" /></Link>
      {hit?.[2] && <><Icon name="chevron" /><Link to={hit[2]}>{PARENT[hit[2]]}</Link></>}
      <Icon name="chevron" />
      <span aria-current="page">{hit?.[1] ?? 'Visão geral'}</span>
    </nav>
  );
}

export function Shell() {
  const { session, signOut, can } = useSession();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  function closeMenu() {
    setOpen(false);
    menuButton.current?.focus();
  }
  const inService = /^\/app\/(visitas|oficina|aniversariantes|importar|ia)(?:\/|$)/.test(loc.pathname);
  const inManagement = /^\/app\/(comissoes|notas|fornecedores|financeiro)(?:\/|$)/.test(loc.pathname);
  return (
    <div className="shell" data-nav-open={open}>
      {open && <div className="scrim" onClick={closeMenu} />}
      <aside id="sidebar" className="sidebar" aria-label="Navegação principal">
        <div className="sidebar-top">
          <div className="brand">
            <img src="/favicon.svg" alt="" className="brand-mark" width="32" height="32" />
            <span className="brand-text">Ninebike</span>
            <button ref={closeButton} className="btn btn-ghost icon-btn btn-sm menu-close" type="button" aria-label="Fechar menu" onClick={closeMenu}><Icon name="close" /></button>
          </div>
        </div>
        <nav className="nav">
          <NavLink to="/app" end><Icon name="home" /> Visão geral</NavLink>
          <div className="nav-section">Balcão</div>
          <NavLink to="/app/venda-rapida"><Icon name="bolt" /> Venda rápida</NavLink>
          <NavLink to="/app/pipeline"><Icon name="kanban" /> Negociações</NavLink>
          <NavLink to="/app/contatos"><Icon name="users" /> Contatos</NavLink>
          <NavLink to="/app/estoque"><Icon name="box" /> Catálogo e estoque</NavLink>
          <NavLink to="/app/vendas"><Icon name="cart" /> Vendas</NavLink>
          <NavLink to="/app/caixa"><Icon name="wallet" /> Caixa do dia</NavLink>
          <div className="nav-section">Operação</div>
          <NavGroup id="nav-atendimento" icon="chat" label="Atendimento" current={inService} items={[
            { to: '/app/visitas', icon: 'calendar', label: 'Visitas' },
            { to: '/app/oficina', icon: 'list', label: 'Ordens de serviço' },
            { to: '/app/aniversariantes', icon: 'cake', label: 'Aniversariantes' },
            { to: '/app/ia', icon: 'chat', label: 'Vendas IA', show: can('ai.manage') },
            { to: '/app/importar', icon: 'upload', label: 'Importar contatos', show: can('crm.manage') },
          ]} />
          <NavGroup id="nav-gestao" icon="chart" label="Gestão" current={inManagement} items={[
            { to: '/app/comissoes', icon: 'money', label: 'Comissões' },
            { to: '/app/notas', icon: 'receipt', label: 'Notas fiscais' },
            { to: '/app/fornecedores', icon: 'truck', label: 'Fornecedores', show: can('suppliers.read') },
            { to: '/app/financeiro', icon: 'chart', label: 'Financeiro', show: can('finance.read') },
          ]} />
          <NavLink to="/app/configuracoes"><Icon name="settings" /> Configurações</NavLink>
        </nav>
        <div className="sidebar-foot">
          <Link className="sidebar-profile" to="/app/perfil" aria-label="Editar meu perfil">
            {session?.avatar ? <img alt="" className="avatar avatar-md" src={'data:image/webp;base64,' + session.avatar} /> : <Avatar name={session?.name} />}
            <div className="profile-text"><strong title={session?.name}>{session?.name}</strong><span>{session && PROFILE_LABEL[session.profile]}</span></div>
          </Link>
          <button className="btn btn-ghost icon-btn btn-sm" type="button" aria-label="Sair da conta" title="Sair da conta" onClick={() => void signOut()}>
            <Icon name="logout" />
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button ref={menuButton} className="btn btn-ghost icon-btn menu-toggle" type="button" aria-label="Abrir menu" aria-controls="sidebar" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="sidebar" /></button>
          <Crumbs path={loc.pathname} />
          <div className="spacer" />
          <EnvBadge />
          <ThemeToggle />
        </header>
        <main className="content" id="conteudo"><Outlet /></main>
      </div>
    </div>
  );
}

function EnvBadge() {
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') return <span className="env-badge" title="Ambiente local · dados de teste">Dados de teste</span>;
  if (host.includes('staging')) return <span className="env-badge">Homologação</span>;
  return null;
}

export function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const next = pref === 'dark' ? 'light' : 'dark';
  const label = pref === 'dark' ? 'Escuro' : 'Claro';
  return (
    <button className="btn btn-ghost icon-btn btn-sm" onClick={() => { applyTheme(next); setPref(next); }} aria-label={`Tema ${label.toLowerCase()}. Alternar tema`} title={`Tema ${label.toLowerCase()}`}>
      <Icon name={pref === 'dark' ? 'moon' : 'sun'} />
    </button>
  );
}

export function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Ninebike`; }, [title]);
  return (
    <div className="page-head">
      <div className="grow"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}

/** Comando com chave de idempotência estável por intenção; nova chave só após sucesso. */
export function useCommand() {
  const key = useRef(newKey());
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run<T>(method: 'POST' | 'PATCH', path: string, body: unknown, opts: { success?: string; onError?: (e: unknown) => void; quiet?: boolean } = {}): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      const r = await api.send<T>(method, path, body, key.current);
      key.current = newKey();
      if (opts.success) toast(opts.success);
      return r;
    } catch (e) {
      if (e instanceof HttpError && e.code === 'IDEMPOTENCY_CONFLICT') key.current = newKey();
      setError(e);
      opts.onError?.(e);
      if (!opts.quiet && !(e instanceof HttpError && e.code === 'VALIDATION_FAILED')) toast(describeError(e), 'error');
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, setError, reset: () => { key.current = newKey(); setError(null); } };
}
