import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { HistoryRecords } from '../components/HistoryRecords';
import { PageHead } from '../components/Shell';
import { Empty, ErrorBox, Field, Loading, Segmented, Status, formatCents, formatDateOnly, useLoad } from '../components/ui';

type HistoryOrder = {
  external_id: string;
  order_number: string;
  ordered_on: string;
  status: string;
  customer_name: string;
  seller_name: string | null;
  contact_id: string | null;
  total_cents: string | null;
  items: Array<{ description: string; quantity: string; unit_price_cents: string }>;
};

export function OrderHistoryPage() {
  const [tab, setTab] = useState<'orders' | 'QUOTE' | 'RETURN'>('orders');
  return <>
    <PageHead title="Histórico de vendas" subtitle="Pedidos, propostas e devoluções de antes do Ninebike.">
      <Link className="btn" to="/app/vendas">Vendas atuais</Link>
    </PageHead>
    <div className="filters"><Segmented label="Histórico de vendas" value={tab} onChange={setTab}
      options={[['orders', 'Pedidos'], ['QUOTE', 'Propostas'], ['RETURN', 'Devoluções']] as const} /></div>
    {tab === 'orders' ? <Orders /> : <HistoryRecords key={tab} kind={tab} />}
  </>;
}

function Orders() {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const params = new URLSearchParams({ q: query, ...(cursor ? { cursor } : {}) }).toString();
  const history = useLoad(() => api.page<HistoryOrder>('/api/v1/order-history?' + params), [params]);

  return <>
    <form className="toolbar" onSubmit={(event) => { event.preventDefault(); setCursor(null); setQuery(search.trim()); }}>
      <div className="search"><Field label="Número do pedido ou cliente">{(props) => <input {...props} className="input"
        type="search" value={search} maxLength={120} onChange={(event) => setSearch(event.target.value)} />}</Field></div>
      <button className="btn">Buscar</button>
    </form>
    {history.loading ? <Loading /> : history.error ? <ErrorBox error={history.error} onRetry={history.reload} />
      : !history.data?.data.length ? <Empty title={query ? 'Nenhum pedido encontrado.' : 'Nenhum pedido importado.'} />
      : <ul className="order-history" aria-label="Pedidos importados">
        {history.data.data.map((order) => <li key={order.external_id}>
          <div className="order-history-meta">
            <strong>#{order.order_number}</strong>
            <span>{formatDateOnly(order.ordered_on)}</span>
            {order.contact_id ? <Link to={`/app/contatos/${order.contact_id}`}>{order.customer_name}</Link> : <span>{order.customer_name}</span>}
            {order.seller_name && <span className="subtle">{order.seller_name}</span>}
            <Status tone="neutral">{order.status}</Status>
            <strong className="num">{order.total_cents === null ? 'Total a conferir' : formatCents(order.total_cents)}</strong>
          </div>
          {order.items.length > 0 && <details className="more">
            <summary>{order.items.length} {order.items.length === 1 ? 'item' : 'itens'} do pedido</summary>
            <ul>{order.items.map((item, index) => <li key={index}>{item.quantity} × {item.description} · {formatCents(item.unit_price_cents)}</li>)}</ul>
          </details>}
        </li>)}
      </ul>}
    {(cursor || history.data?.page.next_cursor) && <div className="pager">
      {cursor && <button className="btn btn-sm" onClick={() => setCursor(null)}>Primeira página</button>}
      {history.data?.page.next_cursor && <button className="btn btn-sm" onClick={() => setCursor(history.data!.page.next_cursor)}>Próxima página</button>}
    </div>}
  </>;
}
