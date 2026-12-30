import { useState } from 'react';
import { api } from '../api';
import { Field, displaySku, formatCents, formatPhone, useLoad } from '../components/ui';

export const LEAD_SOURCES: Record<string, string> = {
  manual: 'Cadastro manual', store: 'Loja', phone: 'Telefone', whatsapp_manual: 'WhatsApp da equipe',
  instagram: 'Instagram', referral: 'Indicação', other: 'Outro', landing: 'Site', whatsapp_ai: 'Karen (IA)',
};
export const manualSources = ['manual', 'store', 'phone', 'whatsapp_manual', 'instagram', 'referral', 'other'];

type Choice = { id: string; name: string; detail?: string };

export function LeadLookup({ kind, selected, onSelect }: {
  kind: 'contact' | 'product'; selected: Choice | null; onSelect: (choice: Choice | null) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim();
  const products = kind === 'product';
  const results = useLoad(async () => {
    if (selected || query.length < 2) return [];
    const params = new URLSearchParams({ limit: '8', q: query });
    if (products) params.set('catalog_status', 'ALL'); else params.set('role', 'CUSTOMER');
    const path = products ? 'catalog/products' : 'contacts';
    const r = await api.page<{ id: string; name: string; sku?: string; sale_price_cents?: string | null; mobile_phone?: string | null }>(`/api/v1/${path}?${params}`);
    return r.data.map((item) => ({ id: item.id, name: item.name, detail: products ? [displaySku(item.sku), item.sale_price_cents && formatCents(item.sale_price_cents)].filter(Boolean).join(' · ') : formatPhone(item.mobile_phone ?? null) }));
  }, [query, products, selected?.id]);

  if (selected) return <div className="unit-row"><span>{selected.name}</span>
    <button type="button" className="btn btn-sm" onClick={() => { setSearch(''); onSelect(null); }}>{products ? 'Remover produto' : 'Trocar cliente'}</button>
  </div>;
  return <div>
    <Field label={products ? 'Produto de interesse' : 'Buscar cliente por nome ou celular'} optional={products}>
      {(props) => <input {...props} type="search" className="input" value={search} onChange={(e) => setSearch(e.target.value)} />}
    </Field>
    {query.length >= 2 && (results.loading ? <p className="subtle" role="status">Buscando…</p> : results.error
      ? <p className="error" role="alert">{results.error} <button type="button" className="btn btn-sm" onClick={results.reload}>Tentar de novo</button></p>
      : results.data?.length ? <ul className="lead-options" aria-label={products ? 'Produtos encontrados' : 'Clientes encontrados'}>
        {results.data.map((item) => <li key={item.id}><button type="button" className="btn" onClick={() => onSelect(item)}>
          <span>{item.name}</span><small>{item.detail}</small></button></li>)}
      </ul> : <p className="subtle" role="status">{products ? 'Nenhum produto encontrado.' : 'Nenhum cliente encontrado.'}</p>)}
  </div>;
}
