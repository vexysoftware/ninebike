import { BusinessDate } from '../components/BusinessDate';
import { Photo } from './Inventory';
// Venda rápida de balcão, caixa do dia e recebimentos do pedido.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, describeError, fieldOf } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Icon, Dialog, Empty, ErrorBox, Field, Loading, Status, centsToInput, formatCents, formatDateOnly, formatInstant, formatPhone, parseMoneyInput, useLoad, Select } from '../components/ui';
import { useSession } from '../session';

export const METHODS: Record<string, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT: 'Débito', CREDIT: 'Crédito', TRANSFER: 'Transferência', BOLETO: 'Boleto', OTHER: 'Outro' };
const KINDS: Record<string, string> = { SALE: 'Venda', RECEIPT: 'Recebimento', SUPPLY: 'Suprimento', WITHDRAWAL: 'Sangria', EXPENSE: 'Despesa', OTHER: 'Outro' };
const toCents = (s: string) => parseMoneyInput(s) ?? '0';
const sum = (xs: string[]) => xs.reduce((a, b) => a + BigInt(b || '0'), 0n);

type Product = { id: string; name: string; sku: string; type: string; sale_price_cents: string | null; primary_photo_id?: string | null; counts: { available: number | null; allow_negative?: boolean } };
type Contact = { id: string; name: string; mobile_phone: string | null };
type Line = { product: Product; price: string; quantity: number; discount: string };
type Pay = { method: string; amount: string; installments: number; received: boolean };
// Saldo inicial, que pode ser negativo, não impede a venda.
const sellable = (product: Product) => product.type === 'SERVICE' || product.counts.allow_negative ? 50 : product.counts.available ?? 0;
const canAddProduct = (product: Product) => Boolean(product.sale_price_cents && product.sale_price_cents !== '0' && sellable(product) > 0);

export function QuickSalePage() {
  const nav = useNavigate();
  const cmd = useCommand();
  const { can } = useSession();
  const [cq, setCq] = useState('');
  const [contact, setContact] = useState<Contact | null>(null);
  const [newC, setNewC] = useState<{ name: string; phone: string; email: string } | null>(null);
  const [pq, setPq] = useState('');
  const productInput = useRef<HTMLInputElement>(null);
  const scan = useRef<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [freight, setFreight] = useState('');
  const [pays, setPays] = useState<Pay[]>([{ method: 'PIX', amount: '', installments: 1, received: false }]);
  const contacts = useLoad(() => (cq.trim().length >= 2 ? api.page<Contact>(`/api/v1/contacts?q=${encodeURIComponent(cq)}&limit=8&role=CUSTOMER`).then((r) => r.data) : Promise.resolve([])), [cq]);
  const productQuery = pq.trim();
  const products = useLoad(async () => {
    if (productQuery.length < 2) return null;
    const path = `/api/v1/catalog/products?q=${encodeURIComponent(productQuery)}&limit=8`;
    const active = await api.page<Product>(path);
    const pending = active.data.length ? [] : (await api.page<Product>(`${path}&catalog_status=PENDING`)).data;
    return { query: productQuery, active: active.data, pending };
  }, [productQuery]);
  const productResults = !products.loading && products.data?.query === productQuery ? products.data : null;
  const addProduct = useCallback((product: Product) => {
    scan.current = null;
    setLines((current) => current.some((line) => line.product.id === product.id)
      ? current.map((line) => line.product.id === product.id
        ? { ...line, quantity: Math.min(line.quantity + 1, 50, sellable(product)) } : line)
      : [...current, { product, price: centsToInput(product.sale_price_cents), quantity: 1, discount: '' }]);
    setPq('');
    productInput.current?.focus();
  }, []);

  useEffect(() => {
    if (!productResults || scan.current !== productResults.query) return;
    scan.current = null;
    const [product] = productResults.active;
    if (productResults.active.length === 1 && canAddProduct(product)) addProduct(product);
  }, [productResults, addProduct]);

  const total = useMemo(() => lines.reduce((a, l) => a + BigInt(toCents(l.price)) * BigInt(l.quantity) - BigInt(toCents(l.discount)), 0n) + BigInt(toCents(freight)), [lines, freight]);
  const paymentLines = pays.length === 1 ? [{ ...pays[0], amount: centsToInput(total.toString()) }] : pays;
  const paid = sum(paymentLines.map((p) => toCents(p.amount)));
  const missing = total - paid;
  const invalidCart = parseMoneyInput(freight) === undefined || lines.some((l) =>
    toCents(l.price) === '0' || toCents(l.price).length > 15 || !Number.isSafeInteger(l.quantity) || l.quantity < 1 || l.quantity > Math.min(50, sellable(l.product))
    || parseMoneyInput(l.discount) === undefined || BigInt(toCents(l.discount)) > BigInt(toCents(l.price)) * BigInt(l.quantity));
  const invalidPayment = paymentLines.some((p) => BigInt(toCents(p.amount)) <= 0n
    || (p.method === 'CREDIT' && (!Number.isInteger(p.installments) || p.installments < 1 || p.installments > 24)));

  async function createContact() {
    if (!newC) return;
    const r = await cmd.run<{ id: string }>('POST', '/api/v1/contacts', { name: newC.name, mobile_phone: newC.phone, ...(newC.email.trim() ? { email: newC.email.trim().toLowerCase() } : {}) });
    if (r) { setContact({ id: r.id, name: newC.name, mobile_phone: newC.phone }); setNewC(null); }
  }
  async function finish() {
    if (!contact || !lines.length || invalidCart || invalidPayment || missing !== 0n || cmd.busy) return;
    const body = { contact_id: contact.id, items: lines.map((l) => ({ product_id: l.product.id, quantity: l.quantity,
      ...(toCents(l.price) !== l.product.sale_price_cents ? { unit_price_cents: toCents(l.price) } : {}), ...(toCents(l.discount) !== '0' ? { discount_cents: toCents(l.discount) } : {}) })),
      ...(toCents(freight) !== '0' ? { freight_cents: toCents(freight) } : {}),
      payments: paymentLines.map((p) => ({ method: p.method, amount_cents: toCents(p.amount), received: p.received, ...(p.method === 'CREDIT' ? { installments: p.installments } : {}) })) };
    const r = await cmd.run<{ id: string; display_number: number }>('POST', '/api/v1/quick-sales', body, { success: 'Venda registrada.' });
    if (r) nav(`/app/vendas/${r.id}`);
  }

  return (
    <>
      <PageHead title="Venda rápida" />
      <div className="pdv-layout">
      <div className="pdv-cart">
        <section className="card pdv-client">
          <div className="card-head"><h2>Cliente</h2></div>
          {contact ? (
            <div className="unit-row"><strong style={{ flex: 1 }}>{contact.name} <span className="subtle">{formatPhone(contact.mobile_phone)}</span></strong>
              <button className="btn btn-sm" onClick={() => setContact(null)}>Trocar</button></div>
          ) : newC ? (
            <div className="form-grid">
              <Field label="Nome">{(p) => <input {...p} className="input" value={newC.name} onChange={(e) => setNewC({ ...newC, name: e.target.value })} />}</Field>
              <Field label="Celular">{(p) => <input {...p} className="input" inputMode="tel" value={newC.phone} onChange={(e) => setNewC({ ...newC, phone: e.target.value })} placeholder="(11) 99999-9999" />}</Field>
              <Field label="E-mail" optional>{(p) => <input {...p} className="input" type="email" value={newC.email} onChange={(e) => setNewC({ ...newC, email: e.target.value })} />}</Field>
              <div className="form-actions"><button className="btn" onClick={() => setNewC(null)}>Cancelar</button><button className="btn btn-primary" disabled={cmd.busy} onClick={() => void createContact()}>Cadastrar</button></div>
            </div>
          ) : (<>
            <Field label="Buscar por nome ou celular">{(p) => <input {...p} className="input" type="search" value={cq} onChange={(e) => setCq(e.target.value)} />}</Field>
            <ul className="lead-options">{!contacts.loading && cq.trim().length >= 2 && contacts.data?.map((c) => (
              <li key={c.id}><button className="btn" onClick={() => setContact(c)}><span>{c.name}</span><small>{formatPhone(c.mobile_phone)}</small></button></li>))}</ul>
            {contacts.error && <ErrorBox error={contacts.error} onRetry={contacts.reload} />}
            <button className="btn btn-sm" onClick={() => setNewC({ name: cq, phone: '', email: '' })}>+ Cliente novo</button>
          </>)}
        </section>
        <section className="card">
          <div className="card-head"><h2>Produtos</h2></div>
          <Field label="Buscar produto">{(p) => <input {...p} ref={productInput} className="input" value={pq} onChange={(e) => {
            scan.current = null;
            setPq(e.target.value);
          }} onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing || productQuery.length < 2) return;
            e.preventDefault();
            if (!productResults) { scan.current = productQuery; return; }
            const [product] = productResults.active;
            if (productResults.active.length === 1 && canAddProduct(product)) addProduct(product);
          }} type="search" autoFocus placeholder="Nome, SKU ou código de barras" />}</Field>
          {productQuery.length >= 2 && (products.loading ? <Loading rows={1} /> : products.error && <ErrorBox error={products.error} onRetry={products.reload} />)}
          {productResults && !productResults.active.length && !productResults.pending.length && <Empty title="Nenhum produto encontrado." />}
          {productResults && (productResults.active.length > 0 || productResults.pending.length > 0) && <ul className="pdv-results">
            {[...productResults.active, ...productResults.pending].map((p) => {
              const pending = productResults.pending.includes(p);
              const details = !p.sale_price_cents || p.sale_price_cents === '0' ? 'Sem preço de venda' : formatCents(p.sale_price_cents);
              const available = p.type === 'SERVICE' ? 'Serviço' : p.counts.available == null ? 'Estoque a conferir' : p.counts.allow_negative ? `Saldo ${p.counts.available}` : p.counts.available === 0 ? 'Sem estoque' : `${p.counts.available} disponíveis`;
              return <li key={p.id} className="pdv-result">
                <Photo id={p.primary_photo_id ?? null} size={44} />
                <div className="pdv-result-name"><strong>{p.name}</strong><span className="subtle">{details} · {available}</span></div>
                {pending ? can('inventory.manage') && <Link className="btn btn-sm" to={`/app/estoque/${p.id}`} aria-label={`Conferir estoque de ${p.name}`}><Icon name="box" />Conferir estoque</Link>
                  : <button className="btn btn-sm" aria-label={`Adicionar ${p.name}`} disabled={!canAddProduct(p)} onClick={() => addProduct(p)}><Icon name="plus" />Adicionar</button>}
              </li>;
            })}
          </ul>}
        </section>
      <section className="card">
        <div className="card-head"><h2>Itens</h2><Status tone="neutral">{lines.length} {lines.length === 1 ? 'produto' : 'produtos'}</Status></div>
        {!lines.length ? <Empty title="Adicione produtos." /> : (
          <div className="table-wrap" style={{ border: 0 }}><table className="table">
            <thead><tr><th>Produto</th><th>Preço unitário (R$)</th><th>Qtd.</th><th>Desconto (R$)</th><th /></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.product.id}><td>{l.product.name}</td>
                <td><input aria-label={`Preço unitário de ${l.product.name}`} className="input" style={{ width: 126 }} inputMode="decimal"
                  value={l.price} onFocus={(e) => e.currentTarget.select()} aria-invalid={toCents(l.price) === '0' || toCents(l.price).length > 15}
                  onChange={(e) => { const n = [...lines]; n[i] = { ...l, price: e.target.value }; setLines(n); }} /></td>
                <td><input aria-label={`Quantidade de ${l.product.name}`} className="input" style={{ width: 70 }} type="number" min={1} max={Math.min(50, sellable(l.product))} value={l.quantity}
                  onChange={(e) => { const n = [...lines]; n[i] = { ...l, quantity: Math.max(1, Math.min(51, Math.trunc(Number(e.target.value)) || 1)) }; setLines(n); }} /></td>
                <td><input aria-label={`Desconto de ${l.product.name}`} className="input" style={{ width: 120 }} inputMode="decimal" value={l.discount} onChange={(e) => { const n = [...lines]; n[i] = { ...l, discount: e.target.value }; setLines(n); }} /></td>
                <td><button className="btn btn-ghost btn-sm" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remover</button></td></tr>))}</tbody>
          </table></div>)}
        <details className="more"><summary>Cobrar frete</summary><Field label="Valor do frete (R$)" optional>{(p) => <input {...p} className="input" inputMode="decimal" value={freight} onChange={(e) => setFreight(e.target.value)} />}</Field></details>
      </section>
      </div>
      <section className="card pdv-checkout">
        <div className="card-head"><h2>Pagamento</h2>
          {missing !== 0n && lines.length > 0 && <Status tone={missing > 0n ? 'warn' : 'danger'}>{missing > 0n ? `Falta ${formatCents(missing.toString())}` : `Passou ${formatCents((-missing).toString())}`}</Status>}</div>
        <div className="pdv-total"><span>Total da venda</span><strong>{formatCents(total.toString())}</strong></div>
        {invalidCart && <p className="error" role="status">Informe um preço unitário maior que zero. Confira estoque, quantidade, desconto e frete.</p>}
        {!contact && <p className="subtle">Selecione o cliente para confirmar.</p>}
        {lines.length > 0 && paymentLines.map((p, i) => (
          <div className="pdv-payment" key={i}>
            <Field label="Forma">{(x) => <Select {...x} className="input" value={p.method} onChange={(e) => { const n = [...pays]; n[i] = { ...p, method: e.target.value }; setPays(n); }}>
              {['PIX', 'CASH', 'DEBIT', 'CREDIT', 'TRANSFER', 'BOLETO'].map((m) => <option key={m} value={m}>{METHODS[m]}</option>)}</Select>}</Field>
            <Field label="Valor (R$)">{(x) => <input {...x} className="input" readOnly={pays.length === 1} inputMode="decimal" value={p.amount} onChange={(e) => { const n = [...pays]; n[i] = { ...p, amount: e.target.value }; setPays(n); }} />}</Field>
            {p.method === 'CREDIT' && <Field label="Parcelas">{(x) => <input {...x} className="input" type="number" min={1} max={24} value={p.installments} onChange={(e) => { const n = [...pays]; n[i] = { ...p, installments: Number(e.target.value) }; setPays(n); }} />}</Field>}
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', alignSelf: 'end' }}><input type="checkbox" checked={p.received} onChange={(e) => { const n = [...pays]; n[i] = { ...p, received: e.target.checked }; setPays(n); }} /> Recebido no caixa da loja</label>
            {pays.length > 1 && <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'end' }} onClick={() => setPays(pays.filter((_, j) => j !== i))}>Remover</button>}
          </div>))}
        {lines.length > 0 && pays.length < 6 && <button className="btn btn-sm" onClick={() => setPays([...paymentLines, {
          method: 'CASH', amount: missing > 0n ? centsToInput(missing.toString()) : '', installments: 1, received: false,
        }])}>Dividir pagamento</button>}
        {lines.length > 0 && !paymentLines.some((p) => p.received) && <p className="subtle">Depois de confirmar, registre no pedido o que já foi recebido fora do caixa.</p>}
        <div className="form-actions" style={{ marginTop: 16 }}>
          <button className="btn btn-primary" disabled={!contact || !lines.length || invalidCart || invalidPayment || missing !== 0n || cmd.busy} onClick={() => void finish()}>
            {cmd.busy ? 'Registrando…' : `Confirmar venda de ${formatCents(total.toString())}`}</button>
        </div>
        {cmd.error != null && <div className="alert alert-danger" role="alert" style={{ marginTop: 12 }}>{describeError(cmd.error)}</div>}
      </section>
      </div>
    </>
  );
}

type Entry = { id: string; direction: 'IN' | 'OUT'; kind: string; method: string; installments: number | null; amount_cents: string; description: string;
  order_id: string | null; by: string; created_at: string; reversed_at: string | null; reversed_reason: string | null };
type Day = { business_date: string; session: null | { opening_cents: string; opened_by: string; opened_at: string; closed_at: string | null; closed_by: string | null;
  counted_cents: string | null; expected_cash_cents: string | null; close_note: string | null };
  entries: Entry[]; by_method: Array<{ method: string; in_cents: string; out_cents: string }>; expected_cash_now_cents?: string };

export function CashPage() {
  const { can } = useSession();
  const canManageCash = can('finance.manage');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const [day, setDay] = useState(today);
  const d = useLoad(() => api.get<Day>(`/api/v1/cash?date=${day}`), [day]);
  const cmd = useCommand();
  const [dlg, setDlg] = useState<null | 'open' | 'entry' | 'close'>(null);
  const [f, setF] = useState({ amount: '', direction: 'OUT', kind: 'WITHDRAWAL', method: 'CASH', description: '', note: '' });
  const s = d.data?.session;
  const isToday = day === today;
  const done = async (r: unknown) => { if (r) { setDlg(null); setF({ ...f, amount: '', description: '', note: '' }); d.reload(); } };
  const totalIn = sum((d.data?.by_method ?? []).map((m) => m.in_cents));
  const totalOut = sum((d.data?.by_method ?? []).map((m) => m.out_cents));
  return (
    <>
      <PageHead title="Caixa do dia">
        {canManageCash && <BusinessDate value={day} today={today} onChange={setDay} />}
        {isToday && (!s ? <button className="btn btn-primary" onClick={() => setDlg('open')}><Icon name="wallet" />Abrir caixa</button>
          : !s.closed_at ? <><button className="btn" onClick={() => setDlg('entry')}><Icon name="money" />Sangria / suprimento</button><Link className="btn" to="/app/venda-rapida"><Icon name="bolt" />Venda rápida</Link>
            <button className="btn btn-primary" onClick={() => setDlg('close')}><Icon name="checkCircle" />Fechar caixa</button></>
          : canManageCash && <button className="btn" onClick={async () => done(await cmd.run('POST', '/api/v1/cash/reopen', {}, { success: 'Caixa reaberto.' }))}>Reabrir</button>)}
      </PageHead>
      {d.loading ? <Loading /> : !s ? <Empty title={isToday ? 'Caixa ainda não aberto hoje. A primeira venda abre automaticamente com troco zero.' : 'Sem caixa neste dia.'} /> : (<>
        <div className="stats">
          <div className="stat"><div className="k">Entradas</div><div className="v money">{formatCents(totalIn.toString())}</div></div>
          <div className="stat"><div className="k">Saídas</div><div className="v money">{formatCents(totalOut.toString())}</div></div>
          <div className="stat"><div className="k">Troco inicial</div><div className="v money">{formatCents(s.opening_cents)}</div><div className="subtle">{s.opened_by}</div></div>
          <div className="stat"><div className="k">Dinheiro na gaveta</div><div className="v money">{formatCents(s.closed_at ? s.expected_cash_cents : d.data!.expected_cash_now_cents)}</div><div className="subtle">esperado</div></div>
          {s.closed_at && <div className="stat"><div className="k">Fechamento</div><div className="v money">{formatCents(s.counted_cents)}</div>
            <div className="subtle">{(() => { const diff = BigInt(s.counted_cents ?? '0') - BigInt(s.expected_cash_cents ?? '0'); return diff === 0n ? 'Bateu ✔' : `${diff > 0n ? 'Sobra' : 'Falta'} ${formatCents((diff < 0n ? -diff : diff).toString())}`; })()} · {s.closed_by}</div></div>}
        </div>
        <section className="card">
          <div className="card-head"><h2>Por forma de pagamento</h2></div>
          {!d.data!.by_method.length ? <Empty title="Nenhum lançamento." /> : (
            <div className="table-wrap" style={{ border: 0 }}><table className="table"><thead><tr><th>Forma</th><th className="num">Entradas</th><th className="num">Saídas</th><th className="num">Saldo</th></tr></thead>
              <tbody>{d.data!.by_method.map((m) => <tr key={m.method}><td>{METHODS[m.method] ?? m.method}</td><td className="num">{formatCents(m.in_cents)}</td><td className="num">{formatCents(m.out_cents)}</td>
                <td className="num"><strong>{formatCents((BigInt(m.in_cents) - BigInt(m.out_cents)).toString())}</strong></td></tr>)}</tbody></table></div>)}
        </section>
        <section className="card">
          <div className="card-head"><h2>Lançamentos</h2></div>
          {!d.data!.entries.length ? <Empty title="Nenhum lançamento." /> : (
            <div className="table-wrap" style={{ border: 0 }}><table className="table"><thead><tr><th>Hora</th><th>Tipo</th><th>Descrição</th><th>Forma</th><th className="num">Valor</th><th>Por</th><th /></tr></thead>
              <tbody>{d.data!.entries.map((e) => (
                <tr key={e.id} style={e.reversed_at ? { opacity: 0.5, textDecoration: 'line-through' } : undefined}>
                  <td>{formatInstant(e.created_at).split(', ')[1] ?? formatInstant(e.created_at)}</td><td>{KINDS[e.kind] ?? e.kind}</td>
                  <td>{e.order_id ? <Link to={`/app/vendas/${e.order_id}`}>{e.description}</Link> : e.description}{e.reversed_reason && <div className="subtle">estornado: {e.reversed_reason}</div>}</td>
                  <td>{METHODS[e.method]}{e.installments && e.installments > 1 ? ` ${e.installments}x` : ''}</td>
                  <td className="num" style={{ color: e.direction === 'OUT' ? 'var(--danger, #e5484d)' : undefined }}>{e.direction === 'OUT' ? '−' : ''}{formatCents(e.amount_cents)}</td>
                  <td>{e.by}</td>
                  <td>{isToday && !s.closed_at && !e.reversed_at && <button className="btn btn-ghost btn-sm" onClick={async () => {
                    const reason = window.prompt('Motivo do estorno'); if (!reason) return;
                    await done(await cmd.run('POST', `/api/v1/cash/entries/${e.id}/reversal`, { reason }, { success: 'Lançamento estornado.' }));
                  }}>Estornar</button>}</td></tr>))}</tbody></table></div>)}
        </section>
      </>)}
      <Dialog open={dlg === 'open'} title="Abrir caixa" onClose={() => setDlg(null)} footer={<><button className="btn" onClick={() => setDlg(null)}>Cancelar</button>
        <button className="btn btn-primary" disabled={cmd.busy} onClick={async () => done(await cmd.run('POST', '/api/v1/cash/open', { opening_cents: toCents(f.amount) }, { success: 'Caixa aberto.' }))}>Abrir</button></>}>
        <Field label="Troco inicial na gaveta (R$)">{(p) => <input {...p} className="input" inputMode="decimal" data-dialog-autofocus value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="200,00" />}</Field>
      </Dialog>
      <Dialog open={dlg === 'entry'} title="Lançamento no caixa" onClose={() => setDlg(null)} footer={<><button className="btn" onClick={() => setDlg(null)}>Cancelar</button>
        <button className="btn btn-primary" disabled={cmd.busy || !f.description} onClick={async () => done(await cmd.run('POST', '/api/v1/cash/entries',
          { direction: f.kind === 'SUPPLY' ? 'IN' : f.kind === 'OTHER' ? f.direction : 'OUT', kind: f.kind, method: f.method, amount_cents: toCents(f.amount), description: f.description }, { success: 'Lançado.' }))}>Lançar</button></>}>
        <div className="form-grid">
          <Field label="Tipo">{(p) => <Select {...p} className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            <option value="WITHDRAWAL">Sangria (retirada)</option><option value="SUPPLY">Suprimento (reforço de troco)</option><option value="EXPENSE">Despesa paga no caixa</option><option value="OTHER">Outro</option></Select>}</Field>
          {f.kind === 'OTHER' && <Field label="Entrada ou saída">{(p) => <Select {...p} className="input" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="IN">Entrada</option><option value="OUT">Saída</option></Select>}</Field>}
          <Field label="Forma">{(p) => <Select {...p} className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            {['CASH', 'PIX', 'DEBIT', 'CREDIT', 'TRANSFER', 'OTHER'].map((m) => <option key={m} value={m}>{METHODS[m]}</option>)}</Select>}</Field>
          <Field label="Valor (R$)">{(p) => <input {...p} className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />}</Field>
          <Field label="Descrição">{(p) => <input {...p} className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Ex.: depósito no banco, café, motoboy" />}</Field>
        </div>
      </Dialog>
      <Dialog open={dlg === 'close'} title="Fechar caixa" onClose={() => setDlg(null)} footer={<><button className="btn" onClick={() => setDlg(null)}>Cancelar</button>
        <button className="btn btn-primary" disabled={cmd.busy || !f.amount} onClick={async () => done(await cmd.run('POST', '/api/v1/cash/close', { counted_cents: toCents(f.amount), ...(f.note ? { note: f.note } : {}) }, { success: 'Caixa fechado.' }))}>Fechar</button></>}>
        <p style={{ marginBottom: 12 }}>Conte o dinheiro da gaveta. Esperado: <strong>{formatCents(d.data?.expected_cash_now_cents)}</strong></p>
        <Field label="Dinheiro contado (R$)">{(p) => <input {...p} className="input" inputMode="decimal" autoFocus value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />}</Field>
        <Field label="Observação" optional>{(p) => <input {...p} className="input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
      </Dialog>
      {cmd.error != null && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </>
  );
}

/** Recebimentos do pedido (no detalhe da venda). */
type OrderReceipt = {
  id: string; method: string; installments: number | null; amount_cents: string; created_at: string;
  by: string; reversed_at: string | null; received_outside_cash?: boolean; received_on?: string | null; description?: string | null;
};

export function ReceiptsCard({ orderId, cancelled, readOnly, onChanged }: {
  orderId: string; cancelled?: boolean; readOnly?: boolean; onChanged?: () => void;
}) {
  const r = useLoad(() => api.get<{ total_cents: string; received_cents: string; scheduled: boolean; entries: OrderReceipt[] }>(`/api/v1/orders/${orderId}/receipts`), [orderId]);
  const [f, setF] = useState<{ method: string; amount: string; installments: number; outside: boolean; date: string; description: string } | null>(null);
  const [invalidAmount, setInvalidAmount] = useState(false);
  const [reverse, setReverse] = useState<OrderReceipt | null>(null);
  const [reason, setReason] = useState('');
  const cmd = useCommand();
  const undo = useCommand();
  const { can } = useSession();
  const open = r.data ? BigInt(r.data.total_cents) - BigInt(r.data.received_cents) : 0n;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  function changed() { r.reload(); onChanged?.(); }
  return (
    <section className="card">
      <div className="card-head"><h2>Recebimentos</h2>
        {r.data && (open > 0n ? <Status tone="warn">Em aberto {formatCents(open.toString())}</Status> : <Status tone="ok">Quitado</Status>)}</div>
      {r.loading && !r.data ? <Loading rows={2} /> : r.error ? <ErrorBox error={r.error} onRetry={r.reload} /> : r.data?.entries.length ? (
        <ul className="timeline">{r.data.entries.map((e) => (
          <li key={e.id}><span className="dot" /><div>
            <div className="unit-row"><strong>{formatCents(e.amount_cents)}</strong> <span>{METHODS[e.method]}{e.installments && e.installments > 1 ? ` em ${e.installments}x` : ''}</span>
              {e.reversed_at ? <Status tone="neutral">Estornado no sistema</Status> : e.received_outside_cash && <Status tone="neutral">Fora do caixa</Status>}
            </div>
            {e.received_on && <div className="subtle">Recebido em {formatDateOnly(e.received_on)}{e.description && ` · ${e.description}`}</div>}
            <div className="subtle">Registrado por {e.by} · {formatInstant(e.created_at)}</div>
            {!readOnly && e.received_outside_cash && !e.reversed_at && can('finance.manage') && <button className="btn btn-ghost btn-sm" onClick={() => { undo.reset(); setReason(''); setReverse(e); }}>Estornar registro</button>}
          </div></li>))}</ul>
      ) : <p className="subtle">Nenhum recebimento registrado.</p>}
      {r.data && <div className="toolbar" style={{ marginTop: 12 }}>
        {!readOnly && !cancelled && !r.data.scheduled && open > 0n && <button className="btn" onClick={() => {
          cmd.reset(); setInvalidAmount(false); setF({ method: 'PIX', amount: centsToInput(open.toString()), installments: 1, outside: true, date: today, description: '' });
        }}>Registrar recebimento</button>}
        {can('finance.read') && (r.data.scheduled || (!readOnly && !cancelled && r.data.received_cents === '0' && open > 0n)) &&
          <Link className="btn" to={`/app/financeiro?secao=receber&pedido=${orderId}`}>{r.data.scheduled ? 'Ver parcelas' : 'Agendar parcelas'}</Link>}
        {r.data.scheduled && !can('finance.read') && open > 0n && <span className="subtle">Parcelas acompanhadas pelo financeiro.</span>}
      </div>}
      {f && <Dialog open title="Registrar recebimento" onClose={() => setF(null)}>
        <form className="lead-form" onSubmit={async (event) => {
          event.preventDefault();
          const amount = parseMoneyInput(f.amount);
          if (!amount || amount === '0' || BigInt(amount) > open) { setInvalidAmount(true); return; }
          setInvalidAmount(false);
          const outside = f.outside;
          if (await cmd.run('POST', `/api/v1/orders/${orderId}/receipts`, {
            method: f.method, amount_cents: amount, ...(f.method === 'CREDIT' ? { installments: f.installments } : {}),
            ...(outside ? { received_outside_cash: true, received_on: f.date, description: f.description } : {}),
          }, { success: 'Recebimento registrado.' })) { setF(null); changed(); }
        }}>
          <Field label="Onde recebeu?">{(p) => <Select {...p} className="input" value={f.outside ? 'external' : 'cash'} onChange={(e) => setF({ ...f, outside: e.target.value === 'external' })}>
            <option value="external">Fora do caixa</option><option value="cash">No caixa da loja</option>
          </Select>}</Field>
          <div className="form-grid">
            <Field label="Forma de pagamento">{(p) => <Select {...p} className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
              {['PIX', 'CASH', 'DEBIT', 'CREDIT', 'TRANSFER', 'BOLETO'].map((m) => <option key={m} value={m}>{METHODS[m]}</option>)}</Select>}</Field>
            <Field label="Valor recebido (R$)" error={invalidAmount ? `Informe um valor maior que zero e até ${formatCents(open.toString())}.` : null}>{(p) => <input {...p} className="input" inputMode="decimal" value={f.amount} onChange={(e) => { setInvalidAmount(false); setF({ ...f, amount: e.target.value }); }} />}</Field>
            {f.method === 'CREDIT' && <Field label="Parcelas">{(p) => <input {...p} className="input" type="number" required min={1} max={24} value={f.installments} onChange={(e) => setF({ ...f, installments: Number(e.target.value) })} />}</Field>}
            {f.outside && <Field label="Data do recebimento" error={fieldOf(cmd.error) === 'received_on' ? describeError(cmd.error) : null}>{(p) => <input {...p} className="input" type="date" required max={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />}</Field>}
          </div>
          {f.outside && <Field label="Referência do pagamento" optional>{(p) => <input {...p} className="input" value={f.description} maxLength={200} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>}
          {cmd.error != null && fieldOf(cmd.error) !== 'received_on' && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
          <div className="form-actions"><button type="button" className="btn" onClick={() => setF(null)}>Cancelar</button>
            <button className="btn btn-primary" disabled={cmd.busy}>Salvar recebimento</button></div>
        </form>
      </Dialog>}
      {reverse && <Dialog open title="Estornar registro de recebimento" onClose={() => setReverse(null)}>
        <form className="lead-form" onSubmit={async (event) => {
          event.preventDefault();
          if (await undo.run('POST', `/api/v1/cash/entries/${reverse.id}/reversal`, { reason }, { success: 'Registro estornado.' })) { setReverse(null); changed(); }
        }}>
          <p>O estorno corrige o pedido. Qualquer devolução do dinheiro é feita pelo meio de pagamento usado.</p>
          <Field label="Motivo">{(p) => <input {...p} className="input" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          {undo.error != null && <div className="alert alert-danger" role="alert">{describeError(undo.error)}</div>}
          <div className="form-actions"><button type="button" className="btn" onClick={() => setReverse(null)}>Cancelar</button>
            <button className="btn btn-danger" disabled={!reason.trim() || undo.busy}>Estornar registro</button></div>
        </form>
      </Dialog>}
    </section>
  );
}
