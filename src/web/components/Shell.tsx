import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { HttpError, api, describeError, newKey } from '../api';
import { PROFILE_LABEL, useSession } from '../session';
import { Avatar, Dialog, Icon, useToast } from './ui';
import { QuickFind, type Page } from './QuickFind';
import { applyTheme, getThemePref, type ThemePref } from '../theme';

type Item = Page & { show?: boolean };

/** Grupo recolhível do menu: abre sozinho quando a rota atual está dentro dele; anima altura e opacidade. */
function NavGroup({ id, icon, label, items, current, start = false }: { id: string; icon: string; label: string; items: Item[]; current: boolean; start?: boolean }) {
  const [open, setOpen] = useState(current || start);
  useEffect(() => { if (current) setOpen(true); }, [current]);
  // Quem só enxerga uma tela do grupo vai direto nela, sem abrir nada.
  if (items.length < 2) return items.map((i) => <NavItem key={i.to} {...i} />);
  return (
    <div className="nav-group">
      <button type="button" className="nav-group-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name={icon} /> <span>{label}</span> <span className="chev"><Icon name="chevron" /></span>
      </button>
      <div className="nav-group-panel" id={id} data-open={open}>
        <div>{items.map((i) => <NavItem key={i.to} {...i} tabIndex={open ? undefined : -1} />)}</div>
      </div>
    </div>
  );
}

function NavItem({ to, icon, label, tabIndex }: Page & { tabIndex?: number }) {
  return <NavLink to={to} end={to === '/app'} tabIndex={tabIndex}><Icon name={icon} /><span className="label">{label}</span></NavLink>;
}

/** Destaque único do item atual: mede o link ativo e desliza até ele. */
function NavPill({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const pill = ref.current;
    const nav = pill?.parentElement;
    if (!pill || !nav) return;
    const place = () => {
      const link = nav.querySelector<HTMLElement>('a[aria-current="page"]');
      const hidden = !link || link.closest('.nav-group-panel')?.getAttribute('data-open') === 'false';
      pill.style.opacity = hidden ? '0' : '1';
      if (!link || hidden) return;
      pill.style.height = `${link.offsetHeight}px`;
      pill.style.width = `${link.offsetWidth}px`;
      pill.style.transform = `translate(${link.offsetLeft}px, ${link.offsetTop}px)`;
    };
    place();
    // A primeira posição aparece pronta; só as seguintes deslizam.
    const frame = requestAnimationFrame(() => pill.setAttribute('data-ready', ''));
    const observer = new ResizeObserver(place);
    nav.querySelectorAll('.nav-group').forEach((group) => observer.observe(group));
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [path]);
  return <span ref={ref} className="nav-pill" aria-hidden="true" />;
}

const CLOSED = 0, MIN = 184, MAX = 380, DEFAULT = 200, SIDEBAR_KEY = 'nb-menu';
const clampSidebar = (px: number) => (px < MIN / 2 ? CLOSED : Math.round(Math.min(MAX, Math.max(MIN, px))));
function useSidebarWidth() {
  const [width, setWidth] = useState(() => {
    try { return clampSidebar(Number(localStorage.getItem(SIDEBAR_KEY) ?? DEFAULT)); } catch { return DEFAULT; }
  });
  useEffect(() => { try { localStorage.setItem(SIDEBAR_KEY, String(width)); } catch { /* a largura vale só nesta sessão */ } }, [width]);
  return [width, (px: number) => setWidth(clampSidebar(px))] as const;
}

const TITLES: Array<[RegExp, string, string?]> = [
  [/^\/app\/perfil/, 'Meu perfil'], [/^\/app\/pipeline/, 'Negociações'], [/^\/app\/contatos\/./, 'Ficha de contato', '/app/contatos'], [/^\/app\/contatos/, 'Contatos'],
  [/^\/app\/estoque\/./, 'Produto', '/app/estoque'], [/^\/app\/estoque/, 'Catálogo e estoque'],
  [/^\/app\/vendas\/historico$/, 'Histórico de vendas', '/app/vendas'], [/^\/app\/vendas\/./, 'Pedido', '/app/vendas'],
  [/^\/app\/vendas/, 'Vendas'], [/^\/app\/venda-rapida/, 'Venda rápida'], [/^\/app\/caixa/, 'Caixa do dia'], [/^\/app\/propostas/, 'Proposta'],
  [/^\/app\/aniversariantes/, 'Aniversariantes'], [/^\/app\/importar/, 'Importar contatos'],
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
  const [finding, setFinding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [width, setWidth] = useSidebarWidth();
  const [resizing, setResizing] = useState(false);
  const wide = useRef(width || DEFAULT);
  const shell = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const loc = useLocation();
  const closed = width === CLOSED;
  if (!closed) wide.current = width;
  // Abre ou recolhe e leva o foco para o botão que desfaz.
  const toggleMenu = () => {
    setWidth(closed ? wide.current : CLOSED);
    requestAnimationFrame(() => shell.current?.querySelector<HTMLElement>(closed ? '.sidebar .sidebar-collapse' : '.topbar .sidebar-collapse')?.focus());
  };
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      // Com outro diálogo aberto, o atalho não empilha a busca por cima.
      if (!document.querySelector('dialog[open]')) setFinding(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  function closeMenu() {
    setOpen(false);
    menuButton.current?.focus();
  }
  const allowed = (items: Item[]) => items.filter((i) => i.show !== false);
  const home: Page = { to: '/app', icon: 'home', label: 'Visão geral' };
  const settings: Page = { to: '/app/configuracoes', icon: 'settings', label: 'Configurações' };
  const selling = allowed([
    { to: '/app/venda-rapida', icon: 'bolt', label: 'Venda rápida' },
    { to: '/app/pipeline', icon: 'kanban', label: 'Negociações' },
    { to: '/app/ia', icon: 'spark', label: 'Vendas IA', show: can('ai.manage') },
    { to: '/app/vendas', icon: 'cart', label: 'Todas as vendas' },
    { to: '/app/caixa', icon: 'wallet', label: 'Caixa do dia' },
  ]);
  const people = allowed([
    { to: '/app/contatos', icon: 'users', label: 'Contatos' },
    { to: '/app/aniversariantes', icon: 'cake', label: 'Aniversariantes' },
    { to: '/app/importar', icon: 'upload', label: 'Importar contatos', show: can('crm.manage') },
  ]);
  const stock = allowed([
    { to: '/app/estoque', icon: 'box', label: 'Produtos' },
    { to: '/app/fornecedores', icon: 'truck', label: 'Fornecedores', show: can('suppliers.read') },
  ]);
  const workshop: Page = { to: '/app/oficina', icon: 'list', label: 'Ordens de serviço' };
  const management = allowed([
    { to: '/app/financeiro', icon: 'chart', label: 'Financeiro', show: can('finance.read') },
    { to: '/app/comissoes', icon: 'money', label: 'Comissões' },
    { to: '/app/notas', icon: 'receipt', label: 'Notas fiscais' },
  ]);
  const inside = (items: Item[]) => items.some((i) => loc.pathname === i.to || loc.pathname.startsWith(`${i.to}/`));
  return (
    <div ref={shell} className="shell" data-nav-open={open} data-closed={closed || undefined} data-resizing={resizing || undefined} style={{ '--sidebar': `${width}px` } as CSSProperties}>
      {open && <div className="scrim" onClick={closeMenu} />}
      <aside id="sidebar" className="sidebar" aria-label="Navegação principal">
        <div className="sidebar-top">
          <div className="brand">
            <img src="/logo.svg" alt="" className="brand-mark" width="34" height="34" />
            <span className="brand-text">Ninebike</span>
            <button className="btn btn-ghost icon-btn btn-sm sidebar-collapse" type="button" aria-label="Recolher menu" title="Recolher menu" onClick={toggleMenu}><Icon name="sidebar" /></button>
            <button ref={closeButton} className="btn btn-ghost icon-btn btn-sm menu-close" type="button" aria-label="Fechar menu" onClick={closeMenu}><Icon name="close" /></button>
          </div>
        </div>
        <nav className="nav">
          <NavPill path={loc.pathname} />
          <NavItem {...home} />
          <NavGroup id="nav-vendas" icon="cart" label="Vendas" current={inside(selling)} items={selling} start />
          <NavGroup id="nav-clientes" icon="users" label="Clientes" current={inside(people)} items={people} />
          <NavGroup id="nav-estoque" icon="box" label="Estoque" current={inside(stock)} items={stock} />
          <NavItem {...workshop} />
          <NavGroup id="nav-gestao" icon="chart" label="Gestão" current={inside(management)} items={management} />
          <NavItem {...settings} />
        </nav>
        <div className="sidebar-foot">
          <Link className="sidebar-profile" to="/app/perfil" aria-label="Editar meu perfil">
            {session?.avatar ? <img alt="" className="avatar avatar-md" src={'data:image/webp;base64,' + session.avatar} /> : <Avatar name={session?.name} />}
            <div className="profile-text"><strong title={session?.name}>{session?.name}</strong><span>{session && PROFILE_LABEL[session.profile]}</span></div>
          </Link>
          <button className="sidebar-exit" type="button" aria-label="Sair da conta" title="Sair da conta" onClick={() => setLeaving(true)}>
            <Icon name="logout" />
          </button>
        </div>
        <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Largura do menu" aria-controls="sidebar" tabIndex={0}
          aria-valuemin={CLOSED} aria-valuemax={MAX} aria-valuenow={width} title="Arraste para ajustar. Duplo clique volta ao padrão."
          onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setResizing(true); } }}
          onPointerMove={(e) => { if (resizing) setWidth(e.clientX); }}
          onPointerUp={() => setResizing(false)} onLostPointerCapture={() => setResizing(false)}
          onDoubleClick={() => setWidth(DEFAULT)}
          onKeyDown={(e) => {
            const next = e.key === 'ArrowRight' ? (closed ? MIN : width + 16) : e.key === 'ArrowLeft' ? (width <= MIN ? CLOSED : width - 16) : e.key === 'Home' ? CLOSED : e.key === 'End' ? MAX : null;
            if (next !== null) { e.preventDefault(); setWidth(next); }
          }} />
      </aside>
      <div className="main">
        <header className="topbar">
          <button ref={menuButton} className="btn btn-ghost icon-btn menu-toggle" type="button" aria-label="Abrir menu" aria-controls="sidebar" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="sidebar" /></button>
          {closed && <button className="btn btn-ghost icon-btn btn-sm sidebar-collapse" type="button" aria-label="Expandir menu" title="Expandir menu" onClick={toggleMenu}><Icon name="sidebar" /></button>}
          <Crumbs path={loc.pathname} />
          <div className="spacer" />
          <EnvBadge />
          <button type="button" className="quick-find" aria-label="Busca rápida" aria-keyshortcuts="Control+K" onClick={() => setFinding(true)}><Icon name="search" /><span>Buscar…</span><kbd>Ctrl K</kbd></button>
          <ThemeToggle />
        </header>
        <main className="content" id="conteudo"><div className="page" key={loc.pathname}><Outlet /></div></main>
      </div>
      <QuickFind open={finding} onClose={() => setFinding(false)} pages={[home, ...selling, ...people, ...stock, workshop, ...management, settings]} />
      <Dialog open={leaving} title="Sair da conta?" onClose={() => setLeaving(false)}
        footer={<><button className="btn" type="button" data-dialog-autofocus onClick={() => setLeaving(false)}>Continuar aqui</button>
          <button className="btn btn-danger" type="button" onClick={() => void signOut()}>Sair</button></>}>
        <p>Você vai precisar entrar de novo com seu e-mail e senha.</p>
      </Dialog>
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
