// Cupom da venda (não fiscal) para impressora térmica 80 mm / 58 mm. Abre o diálogo de impressão sozinho com ?auto=1.
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { ErrorBox, Field, Loading, formatCents, formatPhone, useLoad, Select } from '../components/ui';
import { useCommand } from '../components/Shell';

type R = {
  store: { trade_name: string; legal_name: string | null; document: string | null; address_line: string | null; city_line: string | null; phone: string | null;
    instagram: string | null; receipt_footer: string | null; paper_width_mm: 58 | 80 };
  order: { id: string; number: number; confirmed_at: string; state: string; seller: string; customer_name: string; customer_phone: string | null; customer_cpf: string | null; fiscal_state: string };
  items: Array<{ description: string; quantity: number; unit_price_cents: string; discount_cents: string; total_cents: string; serial: string | null }>;
  subtotal_cents: string; discount_cents: string; freight_cents: string; total_cents: string;
  payments: Array<{ method: string; installments: number | null; amount_cents: string; due_date: string }>; received_cents: string;
};
const PAY: Record<string, string> = { PIX: 'Pix', CASH: 'Dinheiro', CARD: 'Cartão', TRANSFER: 'Transferência', BOLETO: 'Boleto', KOIN_APP_PIX: 'Pix parcelado' };
const fmtDoc = (d: string | null) => (d && /^\d{14}$/.test(d) ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d ?? '');
const fmtCpf = (d: string | null) => (d && /^\d{11}$/.test(d) ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : '');
const money = (c: string) => formatCents(c).replace('R$', '').trim();

export function ReceiptPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const r = useLoad(() => api.get<R>(`/api/v1/orders/${id}/receipt`), [id]);
  useEffect(() => {
    if (r.data && sp.get('auto') === '1') { const t = setTimeout(() => window.print(), 300); return () => clearTimeout(t); }
  }, [r.data, sp]);
  useEffect(() => { document.title = r.data ? `Cupom #${r.data.order.number}` : 'Cupom'; }, [r.data]);
  if (r.loading) return <div style={{ padding: 24 }}><Loading /></div>;
  if (r.error || !r.data) return <div style={{ padding: 24 }}><ErrorBox error={r.error ?? ''} onRetry={r.reload} /></div>;
  const d = r.data; const s = d.store; const dt = new Date(d.order.confirmed_at);
  const open = BigInt(d.total_cents) - BigInt(d.received_cents);
  return (
    <div className="receipt-screen">
      <div className="no-print receipt-actions">
        <button className="btn btn-primary" onClick={() => window.print()}>Imprimir cupom</button>
        <Link className="btn" to="/app/venda-rapida">Nova venda</Link>
        <Link className="btn" to={`/app/vendas/${d.order.id}`}>Ver venda</Link>
        <Link className="btn" to="/app/vendas">Vendas / emitir nota</Link>
      </div>
      <article className={`receipt w${s.paper_width_mm}`}>
        <header className="c">
          <div className="b big">{s.trade_name}</div>
          {s.legal_name && s.legal_name !== s.trade_name && <div>{s.legal_name}</div>}
          {s.document && <div>CNPJ {fmtDoc(s.document)}</div>}
          {s.address_line && <div>{s.address_line}</div>}
          {s.city_line && <div>{s.city_line}</div>}
          {(s.phone || s.instagram) && <div>{[s.phone, s.instagram].filter(Boolean).join(' · ')}</div>}
        </header>
        <hr />
        <div className="c b">CUPOM DE VENDA Nº {d.order.number}</div>
        <div className="c">NÃO É DOCUMENTO FISCAL</div>
        {d.order.state === 'CANCELLED' && <div className="c b">*** VENDA CANCELADA ***</div>}
        <hr />
        <div className="row"><span>{dt.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} {dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })}</span><span>Vend.: {d.order.seller}</span></div>
        <div>Cliente: {d.order.customer_name}</div>
        {(d.order.customer_cpf || d.order.customer_phone) && <div>{[d.order.customer_cpf && `CPF ${fmtCpf(d.order.customer_cpf)}`, d.order.customer_phone && formatPhone(d.order.customer_phone)].filter(Boolean).join(' · ')}</div>}
        <hr />
        <div className="row b"><span>ITEM</span><span>TOTAL</span></div>
        {d.items.map((i, k) => (
          <div key={k} className="item">
            <div>{k + 1}. {i.description}</div>
            {i.serial && <div className="sm">  Série/código: {i.serial}</div>}
            <div className="row"><span>  {i.quantity} x {money(i.unit_price_cents)}{i.discount_cents !== '0' ? ` - desc ${money(i.discount_cents)}` : ''}</span><span>{money(i.total_cents)}</span></div>
          </div>))}
        <hr />
        <div className="row"><span>Subtotal</span><span>{money(d.subtotal_cents)}</span></div>
        {d.discount_cents !== '0' && <div className="row"><span>Descontos</span><span>-{money(d.discount_cents)}</span></div>}
        {d.freight_cents !== '0' && <div className="row"><span>Frete</span><span>{money(d.freight_cents)}</span></div>}
        <div className="row b big"><span>TOTAL</span><span>R$ {money(d.total_cents)}</span></div>
        <hr />
        <div className="b">PAGAMENTO</div>
        {d.payments.map((p, k) => (
          <div key={k} className="row"><span>{PAY[p.method] ?? p.method}{p.installments && p.installments > 1 ? ` ${p.installments}x de ${money(String(BigInt(p.amount_cents) / BigInt(p.installments)))}` : ''}</span><span>{money(p.amount_cents)}</span></div>))}
        {open > 0n && <div className="row"><span>A receber</span><span>{money(open.toString())}</span></div>}
        <hr />
        {s.receipt_footer && <div className="c">{s.receipt_footer}</div>}
        <div className="c sm" style={{ marginTop: 6 }}>{d.order.fiscal_state === 'AUTHORIZED_EXTERNAL' ? 'Nota fiscal emitida para esta venda.' : 'A nota fiscal, quando emitida, é enviada separadamente.'}</div>
        <div className="c sm">.</div>
      </article>
    </div>
  );
}

/** Configurações → dados da loja impressos no cupom. */
export function StoreCard() {
  const st = useLoad(() => api.get<R['store'] & { version: number }>('/api/v1/store'), []);
  const [f, setF] = useState<Record<string, string> | null>(null);
  const cmd = useCommand();
  useEffect(() => {
    if (st.data && !f) {
      const d = st.data;
      setF({ trade_name: d.trade_name, document: d.document ?? '', address_line: d.address_line ?? '', city_line: d.city_line ?? '', phone: d.phone ?? '',
        instagram: d.instagram ?? '', receipt_footer: d.receipt_footer ?? '', paper_width_mm: String(d.paper_width_mm) });
    }
  }, [st.data, f]);
  if (!f || !st.data) return null;
  const input = (k: string, label: string, ph = '') => (
    <Field label={label} optional={k !== 'trade_name'}>{(p) => <input {...p} className="input" value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>);
  return (
    <section className="card">
      <div className="card-head"><h2>Dados da loja e cupom</h2></div>
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        const body = { expected_version: st.data!.version, ...Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'paper_width_mm')), paper_width_mm: Number(f.paper_width_mm) };
        if (await cmd.run('PATCH', '/api/v1/admin/store', body, { success: 'Dados da loja salvos.' })) { setF(null); st.reload(); }
      }}>
        {input('trade_name', 'Nome da loja', 'Ninebike')}
        {input('document', 'CNPJ', '00.000.000/0001-00')}
        {input('address_line', 'Endereço', 'Rua X, 123 - Bairro')}
        {input('city_line', 'Cidade / UF / CEP', 'São Paulo - SP - 01000-000')}
        {input('phone', 'Telefone / WhatsApp', '(11) 99999-9999')}
        {input('instagram', 'Instagram', '@ninebike')}
        {input('receipt_footer', 'Mensagem no fim do cupom')}
        <Field label="Largura do papel">{(p) => <Select {...p} className="input" value={f.paper_width_mm} onChange={(e) => setF({ ...f, paper_width_mm: e.target.value })}>
          <option value="80">80 mm (padrão)</option><option value="58">58 mm (mini)</option></Select>}</Field>
        <div className="form-actions" style={{ alignSelf: 'end' }}><button className="btn btn-primary" disabled={cmd.busy}>Salvar</button></div>
      </form>
    </section>
  );
}
