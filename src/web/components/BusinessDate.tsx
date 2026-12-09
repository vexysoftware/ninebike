import { useState } from 'react';
import { Dialog, Icon, formatDateOnly } from './ui';

const monthLabel = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const iso = (day: Date) => day.toISOString().slice(0, 10);
const first = (value: string) => new Date(value.slice(0, 7) + '-01T00:00:00Z');
const offset = (month: Date, delta: number) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + delta, 1));

export function BusinessDate({ value, today, onChange }: { value: string; today: string; onChange: (day: string) => void }) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => first(value));
  const begin = month.getTime() - month.getUTCDay() * 86400000;
  function select(value: string) { onChange(value); setOpen(false); }

  return <>
    <button type="button" className="btn cash-date" aria-label={'Data do caixa, ' + formatDateOnly(value)} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setMonth(first(value)); setOpen(true); }}><Icon name="calendar" />{formatDateOnly(value)}<Icon name="chevronDown" /></button>
    {open && <Dialog open title="Data do caixa" onClose={() => setOpen(false)} footer={<>
      <button className="btn" onClick={() => select(today)}>Hoje</button>
    </>}>
      <div className="calendar">
        <div className="calendar-head">
          <button type="button" className="btn btn-ghost icon-btn" aria-label="Mês anterior" onClick={() => setMonth(offset(month, -1))}><Icon name="chevronLeft" /></button>
          <strong aria-live="polite">{monthLabel.format(month)}</strong>
          <button type="button" className="btn btn-ghost icon-btn" aria-label="Próximo mês" disabled={iso(offset(month, 1)) > today}
            onClick={() => setMonth(offset(month, 1))}><Icon name="chevron" /></button>
        </div>
        <div className="calendar-grid" role="group" aria-label="Dias do mês">
          {weekdays.map((label) => <span key={label} aria-hidden="true">{label}</span>)}
          {Array.from({ length: 42 }, (_, i) => {
            const day = new Date(begin + i * 86400000);
            const key = iso(day);
            return <button key={key} type="button" className="calendar-day" aria-label={formatDateOnly(key)}
              aria-pressed={key === value} aria-current={key === today ? 'date' : undefined}
              data-outside={day.getUTCMonth() !== month.getUTCMonth() || undefined} data-dialog-autofocus={key === value || undefined}
              disabled={key > today} onClick={() => select(key)}>{day.getUTCDate()}</button>;
          })}
        </div>
      </div>
    </Dialog>}
  </>;
}
