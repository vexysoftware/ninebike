import { useState } from 'react';
import { api, describeError } from '../api';
import { useCommand } from '../components/Shell';
import { Dialog, ErrorBox, Field, Loading, Select, Status, formatCents, formatInstant, useLoad } from '../components/ui';
import { useSession } from '../session';
import { METHODS } from './Cash';

type SoldItem = { position: number; description: string; quantity: number; serial_number: string | null; unit_code: string | null };
type ReturnRequest = {
  id: string; reason: string; created_at: string; created_by: string; cancelled_at: string | null;
  received_at: string | null; received_by: string | null; cancellation_reason: string | null;
  refund_value_cents: string | null;
  refund: { amount_cents: string; method: string; recorded_at: string; from_cash: boolean; reference: string | null } | null;
  items: Array<Pick<SoldItem, 'position' | 'description' | 'quantity' | 'serial_number'> & { disposition: 'AVAILABLE' | 'INSPECTION' | null }>;
};

export function ReturnsCard({ orderId, items, canRequest }: { orderId: string; items: SoldItem[]; canRequest: boolean }) {
  const { can } = useSession();
  const path = '/api/v1/orders/' + orderId + '/returns';
  const requests = useLoad(() => api.get<ReturnRequest[]>(path), [path]);
  const cmd = useCommand();
  const [action, setAction] = useState<null | 'create' | { cancel: string }>(null);
  const [receiving, setReceiving] = useState<ReturnRequest | null>(null);
  const [dispositions, setDispositions] = useState<Record<number, string>>({});
  const [refunding, setRefunding] = useState<ReturnRequest | null>(null);
  const [fromCash, setFromCash] = useState(false);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const available = items.map((item) => ({
    ...item, remaining: item.quantity - (requests.data ?? []).filter((r) => !r.cancelled_at)
      .reduce((sum, r) => sum + (r.items.find((i) => i.position === item.position)?.quantity ?? 0), 0),
  })).filter((item) => item.remaining > 0);
  const chosen = available.map(({ position, remaining }) => ({ position, quantity: Number(quantities[position] ?? 0), remaining }));
  const valid = chosen.some((i) => i.quantity > 0) && chosen.every((i) => Number.isInteger(i.quantity) && i.quantity >= 0 && i.quantity <= i.remaining);
  const submitPath = action && typeof action === 'object' ? path + '/' + action.cancel + '/cancellations' : path;

  return <section className="card">
    <div className="card-head"><h2>Devoluções</h2>
      {canRequest && can('orders.cancel') && !requests.loading && !requests.error && available.length > 0 &&
        <button className="btn" onClick={() => { cmd.reset(); setQuantities({}); setAction('create'); }}>Nova solicitação</button>}
    </div>
    {requests.loading ? <Loading rows={1} /> : requests.error ? <ErrorBox error={requests.error} onRetry={requests.reload} />
      : requests.data?.length ? <ul className="timeline">
        {requests.data.map((r) => <li key={r.id}>
          <span className="dot" />
          <div>
            <Status tone={r.cancelled_at ? 'neutral' : r.received_at ? 'ok' : 'warn'}>{r.cancelled_at ? 'Cancelada' : r.received_at ? 'Itens recebidos' : 'Em conferência'}</Status>
            <p className="subtle">{formatInstant(r.created_at)} · {r.created_by}</p>
            <p>{r.reason}</p>
            <p className="subtle">{r.items.map((i) => [i.quantity + ' × ' + i.description, i.serial_number].filter(Boolean).join(' · ')).join(', ')}</p>
            {r.received_at && <p className="subtle">Conferência em {formatInstant(r.received_at)} · {r.received_by}. {r.items.filter((i) => i.disposition === 'INSPECTION').reduce((n, i) => n + i.quantity, 0)} em inspeção.</p>}
            {r.refund && <p>Reembolso de {formatCents(r.refund.amount_cents)} · {METHODS[r.refund.method]} · {r.refund.from_cash ? 'Caixa' : r.refund.reference}</p>}
            {r.cancellation_reason && <p className="subtle">Motivo do cancelamento: {r.cancellation_reason}</p>}
          </div>
          {!r.cancelled_at && !r.received_at && can('orders.cancel') && <div className="unit-row">
            {can('inventory.manage') && <button className="btn btn-primary btn-sm" onClick={() => { cmd.reset(); setDispositions({}); setReceiving(r); }}>Conferir itens</button>}
            <button className="btn btn-sm" onClick={() => { cmd.reset(); setAction({ cancel: r.id }); }}>Cancelar solicitação</button>
          </div>}
          {r.received_at && !r.refund && r.refund_value_cents && r.refund_value_cents !== '0' && can('finance.manage') &&
            <button className="btn btn-sm" onClick={() => { cmd.reset(); setFromCash(false); setRefunding(r); }}>Registrar reembolso</button>}
        </li>)}
      </ul> : <p className="muted">Nenhuma devolução solicitada para este pedido.</p>}
    {action && <Dialog open title={action === 'create' ? 'Solicitar devolução' : 'Cancelar solicitação'} onClose={() => setAction(null)}
      footer={<><button type="button" className="btn" onClick={() => setAction(null)}>Voltar</button>
        <button form="order-return" className="btn btn-primary" disabled={cmd.busy || (action === 'create' && !valid)}>
          {action === 'create' ? 'Registrar solicitação' : 'Confirmar cancelamento'}</button></>}>
      <form id="order-return" className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        if (cmd.busy || (action === 'create' && !valid)) return;
        const reason = String(new FormData(e.currentTarget).get('reason') ?? '').trim();
        const body = action === 'create' ? { reason, items: chosen.filter((i) => i.quantity > 0).map(({ position, quantity }) => ({ position, quantity })) } : { reason };
        if (await cmd.run('POST', submitPath, body, { success: action === 'create' ? 'Devolução registrada para conferência.' : 'Solicitação cancelada.' })) {
          setAction(null); requests.reload();
        }
      }}>
        {action === 'create' && <>
          <p className="muted field-span">Registre os itens para conferência. Estoque, pagamento e nota fiscal são tratados depois.</p>
          {available.map((i) => <Field key={i.position} label={[i.description, i.serial_number ?? i.unit_code].filter(Boolean).join(' · ')} help={i.remaining + ' disponível para solicitar'}>
            {(props) => <input {...props} className="input" type="number" min={0} max={i.remaining} value={quantities[i.position] ?? ''} placeholder="0"
              onChange={(e) => setQuantities({ ...quantities, [i.position]: e.target.value })} />}</Field>)}
        </>}
        <div className="field-span"><Field label="Motivo">{(props) => <textarea {...props} name="reason" className="input" required maxLength={300} />}</Field></div>
        {cmd.error != null && <p className="alert alert-danger field-span" role="alert">{describeError(cmd.error)}</p>}
      </form>
    </Dialog>}
    {refunding && <Dialog open title="Registrar reembolso" onClose={() => { if (!cmd.busy) setRefunding(null); }}
      footer={<><button type="button" className="btn" disabled={cmd.busy} onClick={() => setRefunding(null)}>Voltar</button>
        <button form="refund-return" className="btn btn-primary" disabled={cmd.busy}>Confirmar registro</button></>}>
      <form id="refund-return" className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        if (cmd.busy) return;
        const form = new FormData(e.currentTarget);
        const body = { from_cash: fromCash, method: fromCash ? 'CASH' : form.get('method'), reference: form.get('reference') };
        if (await cmd.run('POST', path + '/' + refunding.id + '/refund', body, { success: 'Reembolso registrado.' })) {
          setRefunding(null); requests.reload();
        }
      }}>
        <p className="field-span"><strong>{formatCents(refunding.refund_value_cents)}</strong> · valor dos itens recebidos. Registre aqui o valor já devolvido ao cliente.</p>
        <Field label="Onde devolveu o valor?">{(props) => <Select {...props} className="input" value={fromCash ? 'cash' : 'external'} onChange={(e) => setFromCash(e.target.value === 'cash')}>
          <option value="external">Fora do caixa</option><option value="cash">Em dinheiro no caixa</option>
        </Select>}</Field>
        {!fromCash && <>
          <Field label="Forma do reembolso">{(props) => <Select {...props} className="input" name="method" defaultValue="PIX">
            {Object.entries(METHODS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>}</Field>
          <Field label="Referência do reembolso">{(props) => <input {...props} className="input" name="reference" maxLength={200} required />}</Field>
        </>}
        {cmd.error != null && <p className="alert alert-danger field-span" role="alert">{describeError(cmd.error)}</p>}
      </form>
    </Dialog>}
    {receiving && <Dialog open title="Conferir devolução" onClose={() => { if (!cmd.busy) setReceiving(null); }}
      footer={<><button type="button" className="btn" disabled={cmd.busy} onClick={() => setReceiving(null)}>Voltar</button>
        <button form="receive-return" className="btn btn-primary" disabled={cmd.busy || receiving.items.some((i) => !dispositions[i.position])}>Registrar entrada</button></>}>
      <form id="receive-return" className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        if (cmd.busy || receiving.items.some((i) => !dispositions[i.position])) return;
        const items = receiving.items.map(({ position }) => ({ position, disposition: dispositions[position] }));
        if (await cmd.run('POST', path + '/' + receiving.id + '/receipt', { items }, { success: 'Devolução registrada no estoque.' })) {
          setReceiving(null); requests.reload();
        }
      }}>
        {receiving.items.map((i) => <Field key={i.position} label={[i.quantity + ' × ' + i.description, i.serial_number].filter(Boolean).join(' · ')}>
          {(props) => <Select {...props} className="input" value={dispositions[i.position] ?? ''} onChange={(e) => setDispositions({ ...dispositions, [i.position]: e.target.value })}>
            <option value="">Defina o destino</option><option value="AVAILABLE">Voltar para venda</option><option value="INSPECTION">Separar para inspeção</option>
          </Select>}
        </Field>)}
        {cmd.error != null && <p className="alert alert-danger field-span" role="alert">{describeError(cmd.error)}</p>}
      </form>
    </Dialog>}
  </section>;
}
