// Ficha do cliente: visitas com horário confirmado pela Karen e histórico de atendimento do WhatsApp.
import { api } from '../api';
import { Empty, Loading, Status, formatCents, formatDateOnly, formatInstant, useLoad } from '../components/ui';

type Visit = { id: string; scheduled_at: string; state: 'SCHEDULED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED'; source: string; note: string | null; from_karen: boolean };
type Signal = { id: string; kind: 'PURCHASE_INTENT' | 'VISIT_INTENT' | 'WORKSHOP'; occurred_at: string; scheduled_at: string | null; product_interest: string | null;
  budget_cents: string | null; expected_purchase_date: string | null; note: string; visit_id: string | null };
const VSTATE = { SCHEDULED: ['info', 'Agendada'], ATTENDED: ['ok', 'Compareceu'], NO_SHOW: ['danger', 'Não veio'], CANCELLED: ['neutral', 'Cancelada'] } as const;

export function KarenCard({ contactId }: { contactId: string }) {
  const w = useLoad(() => api.get<{ shared_number: boolean; visits: Visit[]; history: Signal[] }>(`/api/v1/contacts/${contactId}/whatsapp`), [contactId]);
  if (w.loading) return <section className="card"><Loading /></section>;
  if (!w.data) return null;
  const { visits, history, shared_number } = w.data;
  if (!visits.length && !history.length && !shared_number) return null;
  return (
    <section className="card">
      <div className="card-head"><h2>Visitas e atendimento da Karen</h2></div>
      {shared_number && <div className="alert" style={{ marginBottom: 12 }}>Este celular está em mais de um cadastro. Por isso, os atendimentos da Karen não são vinculados automaticamente a este cliente.</div>}
      <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Visitas</h3>
      {!visits.length ? <Empty title="Nenhuma visita com horário confirmado." /> : (
        <ul className="timeline">{visits.map((v) => (
          <li key={v.id}><span className="dot" /><div>
            <strong>{formatInstant(v.scheduled_at)}</strong> <span className="subtle">(horário de Brasília)</span>{' '}
            <Status tone={VSTATE[v.state][0]}>{VSTATE[v.state][1]}</Status>{' '}
            <span className="subtle">{v.from_karen || v.source === 'whatsapp_ai' ? '· confirmada pela Karen' : '· marcada na loja'}</span>
            {v.note && <div className="subtle">{v.note}</div>}
          </div></li>))}</ul>)}
      <h3 style={{ fontSize: 14, margin: '16px 0 8px' }}>Histórico de atendimento</h3>
      {!history.length ? <Empty title="Sem registros da Karen." /> : (
        <ul className="timeline">{history.map((h) => (
          <li key={h.id}><span className="dot" /><div>
            <div>{h.kind === 'WORKSHOP' ? 'Atendimento de oficina' : h.kind === 'VISIT_INTENT'
              ? (h.scheduled_at ? `Visita confirmada para ${formatInstant(h.scheduled_at)}` : 'Quer visitar a loja (sem horário definido)') : 'Interesse de compra'}
              {h.product_interest && ` · ${h.product_interest}`}{h.budget_cents && ` · até ${formatCents(h.budget_cents)}`}
              {h.expected_purchase_date && ` · compra prevista ${formatDateOnly(h.expected_purchase_date)}`}</div>
            <div className="subtle" style={{ whiteSpace: 'pre-wrap' }}>{h.note}</div>
            <div className="subtle">{formatInstant(h.occurred_at)}</div>
          </div></li>))}</ul>)}
    </section>
  );
}
