// Registros do Olist, para consulta, dentro da área a que pertencem.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Empty, ErrorBox, Field, Loading, formatCents, formatDateOnly, useLoad } from './ui';

export type OlistKind = 'RECEIVABLE' | 'CASH' | 'COMMISSION' | 'INVOICE' | 'PURCHASE_INVOICE' | 'RETURN' | 'QUOTE' | 'CRM';
type Row = { external_id: string; number: string | null; happened_on: string | null; due_on: string | null; party_name: string | null;
  description: string | null; status: string | null; amount_cents: string | null; contact_id: string | null };
type Page = { data: Row[]; page: { next_cursor: string | null }; count: number; total_cents: string };

const TEXT: Record<OlistKind, { title: string; person: string; due?: boolean; note: string }> = {
  RECEIVABLE: { title: 'Contas a receber do Olist', person: 'Cliente', due: true,
    note: 'Como estão no Olist, onde a loja não dava baixa nos títulos: “Em aberto” aqui não quer dizer que o cliente deve.' },
  CASH: { title: 'Caixa do Olist', person: 'Cliente ou vendedor', note: 'Lançamentos do caixa do Olist. Não entram no caixa do dia.' },
  COMMISSION: { title: 'Comissões do Olist', person: 'Vendedor', note: 'Saldo de cada vendedor no Olist.' },
  INVOICE: { title: 'Notas de saída do Olist', person: 'Cliente', note: 'Notas registradas no Olist. Consulta apenas.' },
  PURCHASE_INVOICE: { title: 'Notas de entrada do Olist', person: 'Fornecedor', note: 'Notas de compra registradas no Olist. Consulta apenas.' },
  RETURN: { title: 'Devoluções do Olist', person: 'Cliente', note: 'Devoluções registradas no Olist. Consulta apenas.' },
  QUOTE: { title: 'Propostas do Olist', person: 'Cliente', note: 'Propostas registradas no Olist. Para vender, crie uma proposta nova.' },
  CRM: { title: 'Assuntos do CRM do Olist', person: 'Cliente', note: 'Assuntos registrados no Olist. Consulta apenas.' },
};

export function OlistRecords({ kind }: { kind: OlistKind }) {
  const text = TEXT[kind];
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const params = new URLSearchParams({ kind, ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) }).toString();
  const list = useLoad(() => api.page<Row>(`/api/v1/olist-records?${params}`) as unknown as Promise<Page>, [params]);
  const rows = list.data?.data ?? [];
  const next = list.data?.page.next_cursor;
  if (!query && list.data?.count === 0) return null;
  return <section className="card" aria-label={text.title}>
    <div className="card-head"><h2>{text.title}</h2>
      {list.data && <span className="subtle num">{list.data.count.toLocaleString('pt-BR')} {list.data.count === 1 ? 'registro' : 'registros'} · {formatCents(list.data.total_cents)}</span>}</div>
    <p className="muted">{text.note}</p>
    <form className="toolbar" style={{ margin: '16px 0' }} onSubmit={(event) => { event.preventDefault(); setCursors([]); setQuery(search.trim()); }}>
      <div className="search"><Field label="Número, nome ou descrição">{(props) => <input {...props} className="input" type="search"
        value={search} maxLength={120} onChange={(event) => setSearch(event.target.value)} />}</Field></div>
      <button className="btn" aria-label={`Buscar em ${text.title}`}>Buscar</button>
    </form>
    {list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} />
      : !rows.length ? <Empty title="Nenhum registro encontrado." />
      : <div className="table-wrap" style={{ border: 0 }}><table className="table">
        <thead><tr><th>Data</th>{text.due && <th>Vencimento</th>}<th>{text.person}</th><th>Descrição</th><th>Situação</th><th className="num">Valor</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.external_id}>
          <td>{row.happened_on ? formatDateOnly(row.happened_on) : '—'}</td>
          {text.due && <td>{row.due_on ? formatDateOnly(row.due_on) : '—'}</td>}
          <td>{row.contact_id ? <Link to={`/app/contatos/${row.contact_id}`}>{row.party_name}</Link> : row.party_name ?? '—'}</td>
          <td>{[row.number && `#${row.number}`, row.description].filter(Boolean).join(' · ') || '—'}</td>
          <td>{row.status ?? '—'}</td>
          <td className="num">{row.amount_cents === null ? '—' : formatCents(row.amount_cents)}</td>
        </tr>)}</tbody>
      </table></div>}
    {(cursors.length > 0 || next) && <div className="pager">
      {cursors.length > 0 && <button className="btn btn-sm" onClick={() => setCursors(cursors.slice(0, -1))}>Página anterior</button>}
      {next && <button className="btn btn-sm" onClick={() => setCursors([...cursors, next])}>Próxima página</button>}
    </div>}
  </section>;
}
