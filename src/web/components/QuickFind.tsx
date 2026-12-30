// Busca rápida (Ctrl K): telas, contatos e produtos num só lugar, toda pelo teclado.
import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Dialog, Icon, formatCents, formatPhone } from './ui';

export type Page = { to: string; icon: string; label: string };
type Hit = Page & { detail?: string };
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function QuickFind({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: Page[] }) {
  return <Dialog open={open} title="Busca rápida" onClose={onClose}>{open && <Finder onClose={onClose} pages={pages} />}</Dialog>;
}

function Finder({ onClose, pages }: { onClose: () => void; pages: Page[] }) {
  const nav = useNavigate();
  const listId = useId();
  const [q, setQ] = useState('');
  const [records, setRecords] = useState<{ query: string; hits: Hit[]; failed: boolean }>({ query: '', hits: [], failed: false });
  const [active, setActive] = useState(0);
  const query = q.trim();
  useEffect(() => {
    if (query.length < 2) return;
    let alive = true;
    const t = setTimeout(async () => {
      const search = encodeURIComponent(query);
      const [contacts, products] = await Promise.allSettled([
        api.page<{ id: string; name: string; mobile_phone: string | null }>(`/api/v1/contacts?limit=5&q=${search}`),
        api.page<{ id: string; name: string; sale_price_cents: string | null }>(`/api/v1/catalog/products?limit=5&catalog_status=ALL&q=${search}`),
      ]);
      if (!alive) return;
      setRecords({ query, failed: contacts.status === 'rejected' || products.status === 'rejected', hits: [
        ...(contacts.status === 'fulfilled' ? contacts.value.data.map((c) => ({ to: `/app/contatos/${c.id}`, icon: 'user', label: c.name, detail: c.mobile_phone ? formatPhone(c.mobile_phone) : 'Contato' })) : []),
        ...(products.status === 'fulfilled' ? products.value.data.map((p) => ({ to: `/app/estoque/${p.id}`, icon: 'box', label: p.name, detail: p.sale_price_cents ? formatCents(p.sale_price_cents) : 'Sem preço' })) : []),
      ] });
    }, 200);
    return () => { alive = false; clearTimeout(t); };
  }, [query]);
  const current = records.query === query;
  const hits: Hit[] = [...pages.filter((p) => plain(p.label).includes(plain(query))), ...(query.length >= 2 && current ? records.hits : [])];
  const index = Math.min(active, Math.max(0, hits.length - 1));
  const go = (hit: Hit | undefined) => { if (hit) { onClose(); nav(hit.to); } };
  useEffect(() => { document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' }); }, [index, listId]);
  return (
    <div className="finder">
      <div className="input-icon"><Icon name="search" />
        <input className="input" type="search" data-dialog-autofocus autoFocus role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={hits.length ? `${listId}-${index}` : undefined}
          aria-label="Buscar tela, contato ou produto" placeholder="Tela, contato ou produto" value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((index + 1) % Math.max(1, hits.length)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((index - 1 + hits.length) % Math.max(1, hits.length)); }
            else if (e.key === 'Enter') { e.preventDefault(); go(hits[index]); }
          }} /></div>
      <ul id={listId} role="listbox" aria-label="Resultados" className="select-list finder-list">
        {hits.map((h, i) => <li key={h.to} id={`${listId}-${i}`} role="option" aria-selected={i === index} data-active={i === index || undefined}
          onPointerMove={() => setActive(i)} onClick={() => go(h)}><Icon name={h.icon} /><span>{h.label}</span>{h.detail && <small>{h.detail}</small>}</li>)}
      </ul>
      <p className="subtle" role="status">{query.length >= 2 && !current ? 'Buscando…' : current && records.failed ? 'Parte da busca falhou. Tente de novo.' : !hits.length ? 'Nada encontrado. Tente outro nome.' : ''}</p>
    </div>
  );
}
