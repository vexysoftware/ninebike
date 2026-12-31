import { splash } from './water';

export type ThemePref = 'light' | 'dark';
const KEY = 'nb-theme';
let memory: ThemePref = 'dark';

export function getThemePref(): ThemePref {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    if (saved === 'system') return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  } catch {
    // O armazenamento pode estar indisponível em navegação privada.
  }
  return memory;
}

export function applyTheme(pref: ThemePref) {
  const apply = () => {
    memory = pref;
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      /* preferência fica só na sessão atual */
    }
    document.documentElement.dataset.theme = pref;
  };
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }
  splash(apply);
}
