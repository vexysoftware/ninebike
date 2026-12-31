import { createPortal } from 'react-dom';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// ---------------------------------------------------------------- ícones (traço 1,6 numa grade de 24px, cantos arredondados)
const paths: Record<string, ReactNode> = {
  home: <><path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" /></>,
  users: <><circle cx="9.5" cy="8.5" r="3.25" /><path d="M3.75 19.5c.6-3.1 2.9-4.75 5.75-4.75s5.15 1.65 5.75 4.75" /><path d="M15.5 5.6a3.1 3.1 0 0 1 0 5.8M17.5 14.9c1.6.6 2.6 2.1 2.9 4.6" /></>,
  user: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.7-3.4 3.4-5.25 7-5.25S18.3 16.6 19 20" /></>,
  kanban: <><rect x="3.75" y="4" width="16.5" height="16" rx="2.5" /><path d="M9.25 4v16M14.75 4v16" /><path d="M6.25 7.5h.5M11.75 7.5h.5M17.25 7.5h.5" /></>,
  bike: <><circle cx="6" cy="15.5" r="3.75" /><circle cx="18" cy="15.5" r="3.75" /><path d="m6 15.5 3.5-6.75h6.25L18 15.5M9.5 8.75 12 15.5h1.5l2.25-6.75M8 6.25h3M14.5 6.25h2l-.75 2.5" /></>,
  cake: <><path d="M4.5 20.25h15v-6.5a1.75 1.75 0 0 0-1.75-1.75H6.25A1.75 1.75 0 0 0 4.5 13.75z" /><path d="M4.5 15.75c1.6 1.2 3.15 1.2 4.75 0s3.15-1.2 4.75 0 3.15 1.2 5 0M12 12V8.75" /><path d="M12 6.75c-.85-.7-.9-1.8 0-3 .9 1.2.85 2.3 0 3z" /></>,
  truck: <><path d="M3.25 6.75A1.75 1.75 0 0 1 5 5h8.25v10.5h-10zM13.25 9h3.6l3.9 3.9v2.6h-7.5" /><circle cx="7.25" cy="17.25" r="1.75" /><circle cx="17" cy="17.25" r="1.75" /></>,
  settings: <><path d="M10.3 3.6a1.75 1.75 0 0 1 3.4 0l.2.8a1.75 1.75 0 0 0 2.5 1.1l.7-.4a1.75 1.75 0 0 1 2.4 2.4l-.4.7a1.75 1.75 0 0 0 1.1 2.5l.8.2a1.75 1.75 0 0 1 0 3.4l-.8.2a1.75 1.75 0 0 0-1.1 2.5l.4.7a1.75 1.75 0 0 1-2.4 2.4l-.7-.4a1.75 1.75 0 0 0-2.5 1.1l-.2.8a1.75 1.75 0 0 1-3.4 0l-.2-.8a1.75 1.75 0 0 0-2.5-1.1l-.7.4a1.75 1.75 0 0 1-2.4-2.4l.4-.7a1.75 1.75 0 0 0-1.1-2.5l-.8-.2a1.75 1.75 0 0 1 0-3.4l.8-.2a1.75 1.75 0 0 0 1.1-2.5l-.4-.7a1.75 1.75 0 0 1 2.4-2.4l.7.4a1.75 1.75 0 0 0 2.5-1.1z" /><circle cx="12" cy="12" r="2.75" /></>,
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  search: <><circle cx="11" cy="11" r="6.25" /><path d="m19.5 19.5-3.9-3.9" /></>,
  grip: <><circle cx="9" cy="6.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="6.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="9" cy="17.5" r="1.1" fill="currentColor" stroke="none" /><circle cx="15" cy="17.5" r="1.1" fill="currentColor" stroke="none" /></>,
  more: <><circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  chevron: <path d="m9.5 6 6 6-6 6" />,
  chevronDown: <path d="m6 9.5 6 6 6-6" />,
  chevronLeft: <path d="m14.5 6-6 6 6 6" />,
  updown: <path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4" />,
  menu: <path d="M4.5 7h15M4.5 12h15M4.5 17h9" />,
  sidebar: <><rect x="3.75" y="4.5" width="16.5" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>,
  sun: <><circle cx="12" cy="12" r="3.75" /><path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1" /></>,
  moon: <path d="M19.5 14.6A7.75 7.75 0 0 1 9.4 4.5a7.75 7.75 0 1 0 10.1 10.1z" />,
  arrowUp: <path d="M12 19V5.5M6 11.5l6-6 6 6" />,
  arrowDown: <path d="M12 5v13.5M18 12.5l-6 6-6-6" />,
  arrowRight: <path d="M5 12h13.5M12.5 6l6 6-6 6" />,
  arrowUpRight: <path d="M7.5 16.5 16.5 7.5M9 7.5h7.5V15" />,
  trendUp: <path d="m3.75 16.5 5.5-5.5 3.5 3.5 7.5-7.5M15 7h5.25v5.25" />,
  trendDown: <path d="m3.75 7.5 5.5 5.5 3.5-3.5 7.5 7.5M15 17h5.25v-5.25" />,
  phone: <path d="M6.5 4h2.6l1.6 4.1-2 1.3a10.5 10.5 0 0 0 5.9 5.9l1.3-2 4.1 1.6v2.6A2.5 2.5 0 0 1 17.5 20 13.5 13.5 0 0 1 4 6.5 2.5 2.5 0 0 1 6.5 4z" />,
  chat: <path d="M12 3.75a8.25 8.25 0 0 0-7.2 12.3l-1.05 4.2 4.3-1.1A8.25 8.25 0 1 0 12 3.75zM8.5 10.5h7M8.5 13.75h4.5" />,
  logout: <path d="M14 4.5h3.75a1.75 1.75 0 0 1 1.75 1.75v11.5a1.75 1.75 0 0 1-1.75 1.75H14M10 16.5 5.5 12 10 7.5M5.5 12H15" />,
  list: <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  checkCircle: <><circle cx="12" cy="12" r="8.25" /><path d="m8.5 12.25 2.4 2.4 4.6-5" /></>,
  alert: <><path d="M10.4 4.6a1.85 1.85 0 0 1 3.2 0l6.9 12a1.85 1.85 0 0 1-1.6 2.8H5.1a1.85 1.85 0 0 1-1.6-2.8z" /><path d="M12 9.5v4M12 16.5h.01" /></>,
  clock: <><circle cx="12" cy="12" r="8.25" /><path d="M12 7.5V12l3 2" /></>,
  calendar: <><rect x="3.75" y="5.25" width="16.5" height="15" rx="2.5" /><path d="M3.75 10h16.5M8.25 3.25v3.5M15.75 3.25v3.5" /></>,
  spark: <path d="M12 3.5c.4 3.9 2.6 6.1 6.5 6.5-3.9.4-6.1 2.6-6.5 6.5-.4-3.9-2.6-6.1-6.5-6.5 3.9-.4 6.1-2.6 6.5-6.5zM18.5 15.5c.2 1.5 1 2.3 2.5 2.5-1.5.2-2.3 1-2.5 2.5-.2-1.5-1-2.3-2.5-2.5 1.5-.2 2.3-1 2.5-2.5z" />,
  send: <path d="M20.25 3.75 10.5 13.5M20.25 3.75 14 20.25l-3.5-6.75-6.75-3.5z" />,
  money: <><rect x="2.75" y="6" width="18.5" height="12" rx="2.25" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9.5v.01M18 14.5v.01" /></>,
  wallet: <><path d="M4 7.25A2.25 2.25 0 0 1 6.25 5h10.5v3" /><path d="M4 7.25v10.5A2.25 2.25 0 0 0 6.25 20h12.5a1.25 1.25 0 0 0 1.25-1.25V9.25A1.25 1.25 0 0 0 18.75 8H6.25A2.25 2.25 0 0 1 4 7.25z" /><path d="M16.25 14h.01" /></>,
  receipt: <path d="M6 3.75h12v16.5l-2.4-1.5-2.4 1.5-2.4-1.5-2.4 1.5L6 20.25zM9.25 8.5h5.5M9.25 12h5.5M9.25 15.5h3" />,
  cart: <><path d="M3.5 4.5h2l2.1 10.25a1.5 1.5 0 0 0 1.5 1.25h7.8a1.5 1.5 0 0 0 1.45-1.1L20 8H6.4" /><circle cx="9.5" cy="19.5" r="1.15" /><circle cx="17" cy="19.5" r="1.15" /></>,
  bolt: <path d="M13.25 3.5 5.5 13.25h6l-.75 7.25 7.75-9.75h-6z" />,
  box: <><path d="M12 3.5 19.75 7.6v8.8L12 20.5l-7.75-4.1V7.6z" /><path d="M4.25 7.6 12 11.75l7.75-4.15M12 11.75v8.75" /></>,
  tag: <><path d="M3.75 4.75v6.1a1.75 1.75 0 0 0 .5 1.25l7.4 7.4a1.75 1.75 0 0 0 2.5 0l5.1-5.1a1.75 1.75 0 0 0 0-2.5l-7.4-7.4a1.75 1.75 0 0 0-1.25-.5h-6.1a.75.75 0 0 0-.75.75z" /><circle cx="8" cy="8.5" r="1.25" /></>,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  sort: <path d="M7 4.5v15M3.75 16.25 7 19.5l3.25-3.25M17 19.5v-15M13.75 7.75 17 4.5l3.25 3.25" />,
  copy: <><rect x="8.25" y="8.25" width="11.5" height="11.5" rx="2.25" /><path d="M15.75 8.25V6A1.75 1.75 0 0 0 14 4.25H6A1.75 1.75 0 0 0 4.25 6v8A1.75 1.75 0 0 0 6 15.75h2.25" /></>,
  edit: <path d="M14.5 5.5 18.5 9.5M4.5 19.5l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L9 18.5z" />,
  archive: <><rect x="3.5" y="4.5" width="17" height="4.25" rx="1.25" /><path d="M5 8.75v9.5A1.75 1.75 0 0 0 6.75 20h10.5A1.75 1.75 0 0 0 19 18.25v-9.5M10 12.5h4" /></>,
  refresh: <path d="M19.5 12a7.5 7.5 0 0 1-13.1 5M4.5 12a7.5 7.5 0 0 1 13.1-5M17.75 3.5v3.75H14M6.25 20.5v-3.75H10" />,
  pin: <><path d="M12 20.5s-6.5-5.4-6.5-10.75a6.5 6.5 0 0 1 13 0C18.5 15.1 12 20.5 12 20.5z" /><circle cx="12" cy="9.75" r="2.25" /></>,
  store: <><path d="M4.25 9.5V19a1 1 0 0 0 1 1h13.5a1 1 0 0 0 1-1V9.5" /><path d="M3.5 5.25A1.25 1.25 0 0 1 4.75 4h14.5a1.25 1.25 0 0 1 1.25 1.25V7.5a2.5 2.5 0 0 1-4.25 1.8 2.5 2.5 0 0 1-4.25 0 2.5 2.5 0 0 1-4.25 0A2.5 2.5 0 0 1 3.5 7.5zM9.75 20v-5h4.5v5" /></>,
  chart: <><path d="M4 4.5v13.75A1.75 1.75 0 0 0 5.75 20H20" /><path d="M8 15.5V12M12 15.5V8.5M16 15.5v-5" /></>,
  inbox: <><path d="M4 13.5 6.4 6a1.5 1.5 0 0 1 1.45-1h8.3A1.5 1.5 0 0 1 17.6 6L20 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M4 13.5h4.25l1.25 2.25h5l1.25-2.25H20" /></>,
  upload: <path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" />,
  shield: <path d="M12 3.5 19 6.25v5.25c0 4.4-2.9 7.6-7 9-4.1-1.4-7-4.6-7-9V6.25z" />,
  eye: <><path d="M2.75 12S6 5.5 12 5.5 21.25 12 21.25 12 18 18.5 12 18.5 2.75 12 2.75 12z" /><circle cx="12" cy="12" r="2.75" /></>,
  print: <><path d="M7 8.5V4h10v4.5M7 16.5H5.25A1.75 1.75 0 0 1 3.5 14.75v-4.5a1.75 1.75 0 0 1 1.75-1.75h13.5a1.75 1.75 0 0 1 1.75 1.75v4.5a1.75 1.75 0 0 1-1.75 1.75H17" /><path d="M7 13.5h10V20H7z" /></>,
};
export function Icon({ name, label }: { name: keyof typeof paths | string; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      {paths[name]}
    </svg>
  );
}

// ---------------------------------------------------------------- avatar com iniciais e tom estável por nome
const AVATAR_TONES = 6;
export function initials(name: string | null | undefined) {
  return (name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
}
export function Avatar({ name, size = 'md' }: { name: string | null | undefined; size?: 'sm' | 'md' | 'lg' }) {
  let h = 0;
  for (const ch of name ?? '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return <span className={`avatar avatar-${size}`} data-tone={h % AVATAR_TONES} aria-hidden="true">{initials(name)}</span>;
}

// ---------------------------------------------------------------- popover ancorado: posição fixa para não ser cortado por rolagem/diálogo
function usePopoverPosition(open: boolean, anchor: React.RefObject<HTMLElement | null>, align: 'start' | 'end' = 'start') {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = anchor.current;
      if (!trigger) return;
      const r = trigger.getBoundingClientRect();
      const body = trigger.closest('.dialog-body')?.getBoundingClientRect();
      const vh = window.innerHeight;
      const below = Math.min(vh, body?.bottom ?? vh) - r.bottom - 12;
      const above = r.top - Math.max(0, body?.top ?? 0) - 12;
      const up = below < 220 && above > below;
      const width = Math.min(window.innerWidth - 16, Math.max(r.width, 200));
      const left = Math.max(8, Math.min(align === 'end' ? r.right - width : r.left, window.innerWidth - width - 8));
      setPos(up ? { bottom: vh - r.top + 6, left, width, maxHeight: Math.max(0, Math.min(320, above)) }
        : { top: r.bottom + 6, left, width, maxHeight: Math.max(0, Math.min(320, below)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, anchor, align]);
  return pos;
}
function useDismiss(open: boolean, refs: Array<React.RefObject<HTMLElement | null>>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!refs.some((r) => r.current?.contains(e.target as Node))) close(); };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------------------------------------------------------------- seletor padrão: mesmo contrato do <select>, lista própria com teclado
type Opt = { value: string; label: string; disabled: boolean };
const setNativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
/**
 * Substitui `<select>` sem mudar quem usa: o select nativo continua no DOM (valor, onChange, required, formulário),
 * oculto; o botão mostra o valor e abre uma lista com setas, Home/End, Enter/Espaço, Escape, Tab e busca por letra.
 */
export function Select({ children, className, style, id, disabled, 'aria-label': ariaLabel, 'aria-describedby': describedBy,
  'aria-invalid': invalid, ...native }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const auto = useId();
  const triggerId = id ?? `${auto}-trigger`;
  const listId = `${auto}-list`;
  const nativeRef = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [selected, setSelected] = useState(-1);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef({ text: '', at: 0 });
  const pos = usePopoverPosition(open, trigger);
  useDismiss(open, [trigger, list], () => setOpen(false));
  // Lê as opções renderizadas pelo próprio select (aceita <option> soltas, mapas e componentes que devolvem options).
  useLayoutEffect(() => {
    const el = nativeRef.current;
    if (!el) return;
    const next = Array.from(el.options, (o) => ({ value: o.value, label: o.text, disabled: o.disabled }));
    setOpts((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    setSelected(el.selectedIndex);
  });
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [open, active]);
  function choose(i: number) {
    const el = nativeRef.current;
    const o = opts[i];
    setOpen(false);
    trigger.current?.focus();
    if (!el || !o || o.disabled || i === el.selectedIndex) return;
    setNativeValue.call(el, o.value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < opts.length; i += dir) if (!opts[i].disabled) return i;
    return from;
  };
  function openAt(i: number) { setActive(Math.max(0, i)); setOpen(true); }
  function onKey(e: React.KeyboardEvent) {
    if (disabled) return;
    const k = e.key;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); openAt(selected < 0 ? step(-1, 1) : selected); }
      else if (k.length === 1 && /\S/.test(k)) typeahead(k, false);
      return;
    }
    if (k === 'ArrowDown') { e.preventDefault(); setActive((a) => step(a, 1)); }
    else if (k === 'ArrowUp') { e.preventDefault(); setActive((a) => step(a, -1)); }
    else if (k === 'Home') { e.preventDefault(); setActive(step(-1, 1)); }
    else if (k === 'End') { e.preventDefault(); setActive(step(opts.length, -1)); }
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); choose(active); }
    else if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (k === 'Tab') setOpen(false);
    else if (k.length === 1 && /\S/.test(k)) typeahead(k, true);
  }
  function typeahead(ch: string, moveOnly: boolean) {
    const now = Date.now();
    typed.current = { text: (now - typed.current.at > 700 ? '' : typed.current.text) + ch.toLowerCase(), at: now };
    const start = moveOnly ? active : selected;
    const order = [...opts.keys()].slice(start + 1).concat([...opts.keys()].slice(0, start + 1));
    const hit = order.find((i) => !opts[i].disabled && opts[i].label.toLowerCase().startsWith(typed.current.text));
    if (hit === undefined) return;
    if (moveOnly) setActive(hit); else choose(hit);
  }
  const current = opts[selected];
  return (
    <div className={`select ${className?.replace(/\binput\b/, '').trim() ?? ''}`} style={style} data-open={open || undefined}>
      <select ref={nativeRef} {...native} disabled={disabled} tabIndex={-1} aria-hidden="true" className="select-native">{children}</select>
      <button ref={trigger} type="button" id={triggerId} className="input select-trigger" disabled={disabled}
        role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined} aria-label={ariaLabel}
        aria-describedby={describedBy} aria-invalid={invalid}
        onClick={() => (open ? setOpen(false) : openAt(selected))} onKeyDown={onKey}>
        <span className="select-value">{current?.label ?? ' '}</span>
        <Icon name="updown" />
      </button>
      {open && pos && createPortal(
        <ul ref={list} id={listId} role="listbox" className="popover select-list" aria-labelledby={triggerId} tabIndex={-1}
          style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width, maxHeight: pos.maxHeight, transformOrigin: pos.bottom === undefined ? 'top' : 'bottom' }}>
          {opts.map((o, i) => (
            <li key={`${o.value}-${i}`} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={i === selected} aria-disabled={o.disabled || undefined}
              data-active={i === active || undefined} onPointerMove={() => !o.disabled && setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => choose(i)}>
              <span>{o.label}</span>{i === selected && <Icon name="check" />}
            </li>))}
        </ul>, trigger.current?.closest('dialog') ?? document.body,
      )}
    </div>
  );
}

// ---------------------------------------------------------------- período: atalhos + intervalo personalizado ("até" exibido inclusivo)
export type Period = { from: string; to: string }; // `to` exclusivo, como a API espera; vazio = sem limite
const spToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
export const addDaysIso = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export function monthPeriod(offset = 0): Period {
  const [y, m] = spToday().split('-').map(Number);
  const iso = (mm: number) => new Date(Date.UTC(y, mm, 1)).toISOString().slice(0, 10);
  return { from: iso(m - 1 + offset), to: iso(m + offset) };
}
const PRESETS: Array<[string, string, () => Period]> = [
  ['month', 'Este mês', () => monthPeriod(0)],
  ['last', 'Mês passado', () => monthPeriod(-1)],
  ['30d', '30 dias', () => ({ from: addDaysIso(spToday(), -29), to: addDaysIso(spToday(), 1) })],
];
const rangeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: 'numeric', month: 'short' });
export function PeriodFilter({ value, onChange, allowAll }: { value: Period; onChange: (p: Period) => void; allowAll?: boolean }) {
  const hit = allowAll && !value.from && !value.to ? 'all' : PRESETS.find(([, , f]) => { const p = f(); return p.from === value.from && p.to === value.to; })?.[0];
  const [custom, setCustom] = useState(!hit);
  const active = custom ? 'custom' : hit ?? 'custom';
  const options: Array<[string, string]> = [...(allowAll ? [['all', 'Tudo'] as [string, string]] : []), ...PRESETS.map(([k, l]) => [k, l] as [string, string]), ['custom', 'Personalizado']];
  const last = value.to ? addDaysIso(value.to, -1) : '';
  const label = value.from && value.to ? `${rangeFmt.format(new Date(`${value.from}T00:00:00Z`))} – ${rangeFmt.format(new Date(`${last}T00:00:00Z`))}`.replace(/\./g, '') : 'Todo o período';
  return (
    <div className="period">
      <div className="segmented" role="group" aria-label="Período">
        <Thumb />
        {options.map(([k, l]) => (
          <button key={k} type="button" aria-pressed={active === k} onClick={() => {
            if (k === 'custom') { setCustom(true); return; }
            setCustom(false);
            onChange(k === 'all' ? { from: '', to: '' } : PRESETS.find(([id]) => id === k)![2]());
          }}>{l}</button>))}
      </div>
      {active === 'custom' ? (
        <div className="period-range">
          <Icon name="calendar" />
          <input type="date" aria-label="Data inicial" value={value.from} max={last || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          <span aria-hidden="true">até</span>
          <input type="date" aria-label="Data final" value={last} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value ? addDaysIso(e.target.value, 1) : '' })} />
        </div>
      ) : <span className="period-label"><Icon name="calendar" />{label}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- destaque que desliza entre as opções de um .segmented
export function Thumb() {
  const ref = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const thumb = ref.current;
    const box = thumb?.parentElement;
    if (!thumb || !box) return;
    const place = (slide: boolean) => {
      const on = box.querySelector<HTMLElement>('button[aria-pressed="true"]');
      thumb.toggleAttribute('data-ready', Boolean(on));
      if (!on) return;
      thumb.toggleAttribute('data-moving', slide && placed.current);
      thumb.style.width = `${on.offsetWidth}px`;
      thumb.style.height = `${on.offsetHeight}px`;
      thumb.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
      placed.current = true;
    };
    place(true);
    // A primeira chamada do observador vem logo após observar; ela cancelaria o deslize.
    let first = true;
    const observer = new ResizeObserver(() => { if (first) first = false; else place(false); });
    observer.observe(box);
    return () => observer.disconnect();
  });
  return <span ref={ref} className="thumb-pill" aria-hidden="true" />;
}

// ---------------------------------------------------------------- alternador de seções (substitui botões soltos com btn-primary)
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      <Thumb />
      {options.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

// ---------------------------------------------------------------- menu de ações secundárias (botão "Mais ações")
export type MenuItem = { label: string; icon?: string; onSelect: () => void; danger?: boolean; disabled?: boolean };
export function Menu({ label, items, icon = 'more', text }: { label: string; items: MenuItem[]; icon?: string; text?: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const auto = useId();
  const pos = usePopoverPosition(open, trigger, 'end');
  useDismiss(open, [trigger, list], () => setOpen(false));
  useEffect(() => { if (open) list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[active]?.focus(); }, [open, active]);
  const visible = items.filter((i) => !i.disabled);
  if (!visible.length) return null;
  const close = () => { setOpen(false); trigger.current?.focus(); };
  function onKey(e: React.KeyboardEvent) {
    const n = visible.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + n) % n); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(n - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') setOpen(false);
  }
  return (
    <>
      <button ref={trigger} type="button" className={`btn ${text ? '' : 'icon-btn'}`} aria-label={text ? undefined : label} title={text ? undefined : label}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? auto : undefined}
        onClick={() => { setActive(0); setOpen(!open); }} onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setActive(0); setOpen(true); } }}>
        <Icon name={icon} />{text && <span>{text}</span>}
      </button>
      {open && pos && createPortal(
        <div ref={list} id={auto} role="menu" aria-label={label} className="popover menu-list" onKeyDown={onKey}
          style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width, maxHeight: pos.maxHeight }}>
          {visible.map((it, i) => (
            <button key={it.label} type="button" role="menuitem" tabIndex={i === active ? 0 : -1} className={it.danger ? 'danger' : undefined}
              onPointerMove={() => setActive(i)} onClick={() => { setOpen(false); it.onSelect(); }}>
              {it.icon && <Icon name={it.icon} />}<span>{it.label}</span>
            </button>))}
        </div>, trigger.current?.closest('dialog') ?? document.body,
      )}
    </>
  );
}

// ---------------------------------------------------------------- campo com rótulo persistente, ajuda e erro associados
export function Field({ label, optional, help, error, children, id: givenId }: {
  label: string; optional?: boolean; help?: string; error?: string | null; id?: string;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}) {
  const auto = useId();
  const id = givenId ?? auto;
  const describedBy = [help ? `${id}-help` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}{optional && <span className="opt"> (opcional)</span>}</label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {help && <span className="help" id={`${id}-help`}>{help}</span>}
      {error && <span className="error" id={`${id}-err`} role="alert">{error}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- diálogo nativo: foco contido, Escape fecha, foco volta ao acionador
export function Dialog({ open, title, onClose, children, footer, wide }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    const opener = document.activeElement;
    d.showModal();
    d.querySelector<HTMLElement>('[data-dialog-autofocus]')?.focus({ preventScroll: true });
    return () => {
      d.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onClose(); }}
      style={wide ? { width: 'min(860px, calc(100vw - 32px))' } : undefined}>
      {open && (
        <>
          <div className="dialog-head">
            <h2 id={titleId}>{title}</h2>
            <button className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Fechar"><Icon name="close" /></button>
          </div>
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

// ---------------------------------------------------------------- avisos discretos
type Toast = { id: number; text: string; kind: 'ok' | 'error'; leaving?: boolean };
const ToastCtx = createContext<(text: string, kind?: 'ok' | 'error') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, text, kind }]);
    const life = kind === 'error' ? 7000 : 3500;
    setTimeout(() => setItems((x) => x.map((t) => (t.id === id ? { ...t, leaving: true } : t))), life);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), life + 200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => <div key={t.id} data-leaving={t.leaving || undefined} className={`toast ${t.kind === 'error' ? 'toast-error' : ''}`}><Icon name={t.kind === 'error' ? 'alert' : 'checkCircle'} /><span>{t.text}</span></div>)}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function Status({ tone, children }: { tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral'; children: ReactNode }) {
  return <span className={`status status-${tone}`}>{children}</span>;
}

/** Origem do lead ou da venda: atendimento da Karen (IA) no WhatsApp ou no Instagram. */
export function KarenChip() {
  return <span className="chip chip-karen"><Icon name="spark" />Karen</span>;
}

export function Empty({ title, children, icon = 'inbox' }: { title: string; children?: ReactNode; icon?: string }) {
  return <div className="empty"><span className="empty-icon"><Icon name={icon} /></span><strong>{title}</strong>{children}</div>;
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando" style={{ display: 'grid', gap: 10 }}>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 44 }} />)}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="alert alert-danger" role="alert">
      <strong>Não foi possível carregar.</strong>{error}{' '}
      {onRetry && <button className="btn btn-sm" onClick={onRetry} style={{ marginLeft: 8 }}>Tentar de novo</button>}
    </div>
  );
}

// ---------------------------------------------------------------- formatação sem ponto flutuante
const intFmt = new Intl.NumberFormat('pt-BR');
export function displaySku(value: string | null | undefined): string {
  return value && !/^(OLIST|IMP)-/i.test(value) ? value : '';
}

export function formatCents(c: string | null | undefined): string {
  if (c === null || c === undefined) return '—';
  const v = BigInt(c);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  return `${neg ? '−' : ''}R$ ${intFmt.format(abs / 100n)},${String(abs % 100n).padStart(2, '0')}`;
}
/** "12.900,5" → "1290050". Retorna null para vazio e undefined para inválido. */
export function parseMoneyInput(s: string): string | null | undefined {
  const t = s.trim().replace(/^R\$\s*/, '');
  if (t === '') return null;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(t)) return undefined;
  const [int, frac = ''] = t.replace(/\./g, '').split(',');
  return String(BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2)));
}
export const centsToInput = (c: string | null | undefined) => (c == null ? '' : formatCents(c).replace('R$ ', ''));
export function formatPhone(e164: string | null | undefined) {
  if (!e164) return '—';
  const m = /^\+55(\d{2})(\d{5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
const dtFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
const dFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
export const formatInstant = (s: string | null | undefined) => (s ? dtFmt.format(new Date(s)) : '—');
export const formatDateOnly = (s: string | null | undefined) => (s ? s.split('-').reverse().join('/') : '—');
export const formatDay = (s: string) => dFmt.format(new Date(s));
export function waLink(e164: string | null | undefined) {
  return e164 ? `https://wa.me/${e164.replace('+', '')}` : undefined;
}

// ---------------------------------------------------------------- carregamento assíncrono
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    fn().then((data) => alive && setState({ data, error: null, loading: false }),
      (e) => alive && setState({ data: null, error: e?.message ?? 'Erro', loading: false }));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1), setData: (d: T) => setState((s) => ({ ...s, data: d })) };
}
