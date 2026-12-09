import { useState } from 'react';
import { api, describeError } from '../api';
import { useCommand } from '../components/Shell';
import { Dialog, ErrorBox, Field, Loading, Status, formatInstant, useLoad } from '../components/ui';
import { useSession } from '../session';

type SoldItem = { position: number; description: string; quantity: number; serial_number: string | null; unit_code: string | null };
type ReturnRequest = {
  id: string; reason: string; created_at: string; created_by: string; cancelled_at: string | null;
  cancellation_reason: string | null; items: Array<Pick<SoldItem, 'position' | 'description' | 'quantity' | 'serial_number'>>;
};

export function ReturnsCard({ orderId, items, canRequest }: { orderId: string; items: SoldItem[]; canRequest: boolean }) {
  const { can } = useSession();
  const path = '/api/v1/orders/' + orderId + '/returns';
  const requests = useLoad(() => api.get<ReturnRequest[]>(path), [path]);
  const cmd = useCommand();
  const [action, setAction] = useState<null | 'create' | { cancel: string }>(null);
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
            <Status tone={r.cancelled_at ? 'neutral' : 'warn'}>{r.cancelled_at ? 'Cancelada' : 'Em conferência'}</Status>
            <p className="subtle">{formatInstant(r.created_at)} · {r.created_by}</p>
            <p>{r.reason}</p>
            <p className="subtle">{r.items.map((i) => [i.quantity + ' × ' + i.description, i.serial_number].filter(Boolean).join(' · ')).join(', ')}</p>
            {r.cancellation_reason && <p className="subtle">Motivo do cancelamento: {r.cancellation_reason}</p>}
          </div>
          {!r.cancelled_at && can('orders.cancel') && <button className="btn btn-sm" onClick={() => { cmd.reset(); setAction({ cancel: r.id }); }}>Cancelar solicitação</button>}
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
  </section>;
}
