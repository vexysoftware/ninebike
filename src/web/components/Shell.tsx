import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { HttpError, api, describeError, newKey } from '../api';
import { PROFILE_LABEL, useSession } from '../session';
import { Icon, useToast } from './ui';
import { applyTheme, getThemePref, type ThemePref } from '../theme';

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
  const isOwner = session?.profile === 'OWNER';
  const initials = session?.name.trim().split(/\s+/).slice(0, 2).map((name) => name[0]).join('').toUpperCase();
  const inService = /^\/app\/(pipeline|visitas|aniversariantes|importar)(?:\/|$)/.test(loc.pathname);
  const inManagement = /^\/app\/(comissoes|notas|fornecedores|ia|financeiro|configuracoes)(?:\/|$)/.test(loc.pathname);
  return (
    <div className="shell" data-nav-open={open} onPointerMove={(e) => {
      if (e.pointerType !== 'mouse') return;
      const style = e.currentTarget.style;
      style.setProperty('--pointer-x', `${e.clientX}px`);
      style.setProperty('--pointer-y', `${e.clientY}px`);
    }} onPointerLeave={(e) => e.currentTarget.style.removeProperty('--pointer-x')}>
      {open && <div className="scrim" onClick={closeMenu} />}
      <aside id="sidebar" className="sidebar" aria-label="Navegação principal">
        <div className="brand">
          <img src="/favicon.svg" alt="" className="brand-mark" /> Ninebike
          <button ref={closeButton} className="btn btn-ghost icon-btn menu-close" type="button" aria-label="Fechar menu" onClick={closeMenu}><Icon name="close" /></button>
        </div>
        <nav className="nav">
          <NavLink to="/app" end><Icon name="home" /> Visão geral</NavLink>
          <div className="nav-section">Balcão</div>
          <NavLink to="/app/venda-rapida"><Icon name="plus" /> Venda rápida</NavLink>
          <NavLink to="/app/caixa"><Icon name="money" /> Caixa do dia</NavLink>
          <NavLink to="/app/vendas"><Icon name="list" /> Vendas</NavLink>
          <NavLink to="/app/contatos"><Icon name="users" /> Clientes</NavLink>
          <NavLink to="/app/estoque"><Icon name="bike" /> Catálogo e estoque</NavLink>
          <details key={`customers:${inService}`} open={inService || undefined}>
            <summary><Icon name="kanban" /> <span>Atendimento</span> <Icon name="chevron" /></summary>
            <NavLink to="/app/pipeline"><Icon name="kanban" /> Negociações</NavLink>
            <NavLink to="/app/visitas"><Icon name="calendar" /> Visitas</NavLink>
            <NavLink to="/app/aniversariantes"><Icon name="cake" /> Aniversariantes</NavLink>
            {can('crm.manage') && <NavLink to="/app/importar"><Icon name="arrowUp" /> Importar contatos</NavLink>}
          </details>
          <details key={`management:${inManagement}`} open={inManagement || undefined}>
            <summary><Icon name="settings" /> <span>Gestão</span> <Icon name="chevron" /></summary>
            <NavLink to="/app/comissoes"><Icon name="users" /> Comissões</NavLink>
            <NavLink to="/app/notas"><Icon name="receipt" /> Notas fiscais</NavLink>
            {can('suppliers.read') && <NavLink to="/app/fornecedores"><Icon name="truck" /> Fornecedores</NavLink>}
            {isOwner && <NavLink to="/app/ia"><Icon name="phone" /> Resultados do WhatsApp</NavLink>}
            {can('finance.read') && <NavLink to="/app/financeiro"><Icon name="money" /> Financeiro</NavLink>}
            {can('pipeline.manage') && <NavLink to="/app/configuracoes"><Icon name="settings" /> Configurações</NavLink>}
          </details>
        </nav>
        <div className="sidebar-foot">
          <div className="profile-avatar" aria-hidden="true">{initials}</div>
          <div className="profile-text"><strong title={session?.name}>{session?.name}</strong><span>{session && PROFILE_LABEL[session.profile]}</span></div>
          <button className="btn btn-ghost icon-btn" type="button" aria-label="Sair da conta" title="Sair da conta" onClick={() => void signOut()}>
            <Icon name="logout" />
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button ref={menuButton} className="btn btn-ghost icon-btn menu-toggle" type="button" aria-label="Abrir menu" aria-controls="sidebar" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="menu" /></button>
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
  if (host === 'localhost' || host === '127.0.0.1') return <span className="env-badge">Ambiente local · dados de teste</span>;
  if (host.includes('staging')) return <span className="env-badge">Homologação</span>;
  return null;
}

export function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const next = pref === 'dark' ? 'light' : 'dark';
  const label = pref === 'dark' ? 'Escuro' : 'Claro';
  return (
    <button className="btn btn-ghost btn-sm" onClick={() => { applyTheme(next); setPref(next); }} aria-label={`Tema ${label.toLowerCase()}. Alternar tema`}>
      <Icon name={pref === 'dark' ? 'moon' : 'sun'} /> <span>{label}</span>
    </button>
  );
}

export function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Ninebike`; }, [title]);
  return (
    <div className="page-head">
      <div className="grow"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {children}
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
