// Vendas por mês: série única em barras, mês atual em destaque. A tabela traz os mesmos valores para leitor de tela.
import { useState } from 'react';
import { formatCents } from './ui';

export type SalesMonth = { month: string; orders: number; total_cents: string; without_total: number };
const short = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'short' });
const long = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const asDate = (m: SalesMonth) => new Date(`${m.month}-01T00:00:00Z`);
const axis = (reais: number) => reais === 0 ? 'R$ 0' : reais >= 1e6 ? `R$ ${(reais / 1e6).toLocaleString('pt-BR')} mi` : reais >= 1000 ? `R$ ${(reais / 1000).toLocaleString('pt-BR')} mil` : `R$ ${reais}`;
/** Passo "redondo" (1, 2 ou 5 × 10ⁿ) com até quatro divisões. */
function scale(max: number) {
  const raw = Math.max(max, 1) / 4;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((k) => k * base >= raw)! * base;
  return { step, top: Math.ceil(Math.max(max, 1) / step) * step };
}
// As barras crescem só na primeira abertura; ao voltar para o painel, os números já estão lá.
let grown = false;

export function MonthlySales({ months }: { months: SalesMonth[] }) {
  const [active, setActive] = useState<number | null>(null);
  const [grow] = useState(() => { const first = !grown; grown = true; return first; });
  const reais = months.map((m) => Number(m.total_cents) / 100);
  const { step, top } = scale(Math.max(...reais));
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).reverse();
  const shown = active ?? months.length - 1;
  const m = months[shown];
  return (
    <figure className="monthly" onPointerLeave={() => setActive(null)}>
      <div className="monthly-plot" aria-hidden="true">
        <div className="monthly-axis">{ticks.map((t) => <span key={t}>{axis(t)}</span>)}</div>
        <div className="monthly-bars" data-grow={grow || undefined}>
          {ticks.map((t) => <i key={t} className="monthly-line" style={{ bottom: `${(t / top) * 100}%` }} />)}
          {months.map((x, i) => (
            <div key={x.month} className="monthly-slot" data-on={i === shown || undefined} onPointerEnter={() => setActive(i)}>
              <span className="bar-fill" style={{ height: `${(reais[i] / top) * 100}%`, animationDelay: `${i * 30}ms` }} />
            </div>))}
          <div className="monthly-tip" data-open={active !== null || undefined} data-side={shown > 7 ? 'left' : 'right'} style={{ left: `${((shown + 0.5) / months.length) * 100}%`, bottom: `${Math.min(72, (reais[shown] / top) * 100)}%` }}>
            <span>{long.format(asDate(m))}</span><strong>{formatCents(m.total_cents)}</strong>
            <span>{m.orders} {m.orders === 1 ? 'venda' : 'vendas'}{m.without_total > 0 && ` · ${m.without_total} sem total`}</span>
          </div>
        </div>
        <div className="monthly-labels">{months.map((x, i) => <span key={x.month} data-on={i === shown || undefined}>{short.format(asDate(x)).replace('.', '')}</span>)}</div>
      </div>
      <table className="visually-hidden"><caption>Vendas por mês</caption>
        <thead><tr><th>Mês</th><th>Vendas</th><th>Total</th></tr></thead>
        <tbody>{months.map((x) => <tr key={x.month}><td>{long.format(asDate(x))}</td><td>{x.orders}</td><td>{formatCents(x.total_cents)}</td></tr>)}</tbody></table>
    </figure>
  );
}
