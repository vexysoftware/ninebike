import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, pointerWithin, rectIntersection, useDroppable,
  useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api, describeError, fieldOf } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import {
  Avatar, Dialog, Empty, ErrorBox, Field, Icon, Loading, Status, centsToInput, formatCents, formatDateOnly, formatInstant, formatPhone,
  parseMoneyInput, useLoad, waLink, Select, Thumb, KarenChip } from '../components/ui';
import { useSession } from '../session';
import { KIND } from './Contacts';
import { LeadLookup, LEAD_SOURCES, manualSources } from './LeadFields';

type Card = {
  id: string; contact_id: string; contact_name: string; mobile_phone: string | null; stage_id: string; position: number; owner_id: string;
  owner_name: string; title: string; expected_value_cents: string | null; last_activity_at: string | null; next_contact_at: string | null;
  version: number; source: string; tags: string[]; expected_purchase_date: string | null; lost_reason: string | null;
};
type Stage = { id: string; name: string; kind: 'OPEN' | 'WON' | 'LOST'; position: number; version: number; cards_version: number; total: number; cards: Card[]; next_cursor: string | null };
type Move = { card: Card; from: Stage; to: Stage; before?: string; after?: string };

export function PipelinePage() {
  const { session } = useSession();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<'board' | 'list'>(() => (sessionStorage.getItem('nb-pipeline-view') as 'board' | 'list') || 'board');
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState({ q: '', owner_id: '' });
  const qs = new URLSearchParams({ limit: '100', ...(filters.q ? { q: filters.q } : {}), ...(filters.owner_id ? { owner_id: filters.owner_id } : {}) });
  const board = useLoad(() => api.get<Stage[]>(`/api/v1/pipeline-stages?${qs}`), [qs.toString()]);
  const users = useLoad(() => (session?.profile === 'OWNER' ? api.get<{ users: Array<{ id: string; name: string; active: boolean }> }>('/api/v1/admin/users') : Promise.resolve({ users: [] })), [session?.profile]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [loadingStage, setLoadingStage] = useState<string | null>(null);
  const loadingPage = useRef(false);
  const pageGeneration = useRef(0);
  const [pageError, setPageError] = useState<string | null>(null);
  const activeBoard = useRef(board.data);
  activeBoard.current = board.data;
  const currentQuery = useRef(qs.toString());
  currentQuery.current = qs.toString();
  const [pending, setPending] = useState<string | null>(null);
  const [lossFor, setLossFor] = useState<Move | null>(null);
  const [moveMenu, setMoveMenu] = useState<Card | null>(null);
  const [newLead, setNewLead] = useState(false);
  const [announce, setAnnounce] = useState('');
  const openId = params.get('abrir');
  const cmd = useCommand();
  useEffect(() => { if (board.data) setStages(board.data); }, [board.data]);
  useEffect(() => { try { sessionStorage.setItem('nb-pipeline-view', view); } catch { /* opcional */ } }, [view]);

  async function loadStage(stage: Stage) {
    if (!stage.next_cursor || loadingPage.current || pending || board.loading) return;
    const snapshot = activeBoard.current;
    const generation = pageGeneration.current;
    setPageError(null);
    const query = currentQuery.current;
    loadingPage.current = true;
    setLoadingStage(stage.id);
    try {
      const search = new URLSearchParams(query);
      search.set('cursor', stage.next_cursor);
      const result = await api.page<Card>(`/api/v1/pipeline-stages/${stage.id}/opportunities?${search}`);
      if (generation !== pageGeneration.current || snapshot !== activeBoard.current || query !== currentQuery.current) return;
      setStages((current) => current.map((item) => item.id !== stage.id || item.next_cursor !== stage.next_cursor
        ? item : {
          ...item,
          cards: [...item.cards, ...result.data.filter((card) => !item.cards.some((loaded) => loaded.id === card.id))],
          next_cursor: result.page.next_cursor,
        }));
    } catch (error) {
      if (generation === pageGeneration.current && query === currentQuery.current && snapshot === activeBoard.current) setPageError(describeError(error));
    } finally {
      loadingPage.current = false;
      setLoadingStage(null);
    }
  }

  async function commit(m: Move, lossReason?: string) {
    const body: Record<string, unknown> = {
      expected_version: m.card.version, stage_id: m.to.id, expected_stage_version: m.to.version,
      expected_source_cards_version: m.from.cards_version, expected_target_cards_version: m.to.cards_version,
      ...(m.before ? { before_opportunity_id: m.before } : m.after ? { after_opportunity_id: m.after } : {}),
      ...(lossReason ? { loss_reason: lossReason } : {}),
    };
    // Antecipação visual com pendência até o commit; erro conclusivo volta à ordem confirmada do servidor.
    pageGeneration.current += 1;
    setStages((cur) => applyLocal(cur, m));
    setPending(m.card.id);
    const r = await cmd.run('POST', `/api/v1/opportunities/${m.card.id}/moves`, body);
    setPending(null);
    // Sucesso anuncia; conflito/erro já avisou via toast. Em ambos os casos relê a ordem confirmada.
    if (r) setAnnounce(`${m.card.title} movido para ${m.to.name}.`);
    board.reload();
  }
  function requestMove(m: Move) {
    if (m.to.kind === 'LOST' && m.from.kind !== 'LOST') setLossFor(m);
    else void commit(m);
  }

  // Busca enquanto digita, com pausa curta para não disparar uma consulta por tecla.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === q.trim() ? f : { ...f, q: q.trim() })), 350);
    return () => clearTimeout(t);
  }, [q]);
  const open = stages.filter((s) => s.kind === 'OPEN');
  const partial = open.some((stage) => stage.cards.length < stage.total);
  const openCount = open.reduce((a, s) => a + s.total, 0);
  const potential = open.flatMap((s) => s.cards).reduce((a, c) => (c.expected_value_cents ? a + BigInt(c.expected_value_cents) : a), 0n);
  const late = open.flatMap((s) => s.cards).filter((c) => c.next_contact_at && Date.parse(c.next_contact_at) < Date.now()).length;

  return (
    <>
      <PageHead title="Negociações" subtitle="A Karen abre e move os cartões conforme a conversa. Venda registrada leva o cartão para “Comprou”.">
        <button className="btn btn-primary" onClick={() => setNewLead(true)}><Icon name="plus" /> Novo lead</button>
      </PageHead>
      <div className="board-toolbar">
        <div className="segmented" role="group" aria-label="Visualização">
          <Thumb />
          <button aria-pressed={view === 'board'} onClick={() => setView('board')}><Icon name="kanban" /> Quadro</button>
          <button aria-pressed={view === 'list'} onClick={() => setView('list')}><Icon name="list" /> Lista</button>
        </div>
        <form role="search" onSubmit={(e) => { e.preventDefault(); setFilters({ ...filters, q: q.trim() }); }}>
          <div className="search input-icon"><Icon name="search" /><label htmlFor="pq" className="visually-hidden">Buscar negociação</label>
            <input id="pq" type="search" className="input" placeholder="Buscar por nome ou celular" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {session?.profile === 'OWNER' && <>
            <label htmlFor="owner" className="visually-hidden">Vendedor</label>
            <Select id="owner" className="input" value={filters.owner_id} onChange={(e) => setFilters({ ...filters, owner_id: e.target.value })}>
              <option value="">Todos os vendedores</option>
              {users.data?.users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select></>}
        </form>
      </div>
      {stages.length > 0 && <p className="board-summary">
        <span><strong>{openCount}</strong> em aberto</span>
        {potential > 0n && <span>{partial ? 'Potencial exibido' : 'Potencial'} <strong>{formatCents(String(potential))}</strong></span>}
        {late > 0 && <span style={{ color: 'var(--danger)' }}><strong style={{ color: 'inherit' }}>{late}</strong> {late === 1 ? 'retorno atrasado' : 'retornos atrasados'}{partial ? ' nos cards exibidos' : ''}</span>}
      </p>}
      <div className="visually-hidden" aria-live="polite">{announce}</div>
      {pageError && <div className="alert alert-danger" role="alert">{pageError}</div>}
      {board.loading && !stages.length ? <Loading rows={4} /> : board.error ? <ErrorBox error={board.error} onRetry={board.reload} /> :
        view === 'board'
          ? <Board stages={stages} pending={pending} loadingStage={loadingStage} onLoadStage={loadStage} onMove={requestMove} onOpen={(id) => setParams({ abrir: id })} onMenu={setMoveMenu} />
          : <ListView stages={stages} loadingStage={loadingStage ?? pending} onLoadStage={loadStage} onOpen={(id) => setParams({ abrir: id })} onMenu={setMoveMenu} />}

      <LossDialog move={lossFor} onCancel={() => { setLossFor(null); }} onConfirm={(reason) => { const m = lossFor!; setLossFor(null); void commit(m, reason); }} />
      <MoveToDialog card={moveMenu} stages={stages} onClose={() => setMoveMenu(null)} onMove={(m) => { setMoveMenu(null); requestMove(m); }} />
      {newLead && <NewLeadFlow onClose={() => setNewLead(false)} onCreated={(id) => { setNewLead(false); board.reload(); setParams({ abrir: id }); }} />}
      {openId && <OpportunityDialog id={openId} onClose={() => { setParams({}); board.reload(); }} owners={users.data?.users ?? []} />}
    </>
  );
}

function applyLocal(stages: Stage[], m: Move): Stage[] {
  return stages.map((s) => {
    let cards = s.cards.filter((c) => c.id !== m.card.id);
    if (s.id === m.to.id) {
      const idx = m.before ? cards.findIndex((c) => c.id === m.before) : m.after ? cards.findIndex((c) => c.id === m.after) + 1 : cards.length;
      cards = [...cards.slice(0, idx < 0 ? cards.length : idx), { ...m.card, stage_id: m.to.id }, ...cards.slice(idx < 0 ? cards.length : idx)];
    }
    const total = s.total + (s.id === m.to.id && m.from.id !== m.to.id ? 1 : 0) - (s.id === m.from.id && m.from.id !== m.to.id ? 1 : 0);
    return { ...s, cards, total };
  });
}

function Board({ stages, pending, loadingStage, onLoadStage, onMove, onOpen, onMenu }: { stages: Stage[]; pending: string | null; loadingStage: string | null; onLoadStage: (s: Stage) => void; onMove: (m: Move) => void; onOpen: (id: string) => void; onMenu: (c: Card) => void }) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: (event, args) => {
      // Setas navegam entre cartões; etapa vazia é alcançada pelo menu “Mover para”.
      const all = args.context.droppableContainers;
      const cardsOnly = new Proxy(all, {
        get(target, prop) {
          if (prop === 'getEnabled') return () => target.getEnabled().filter((c) => !stageIdsRef.current.has(String(c.id)));
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableContainers: cardsOnly } });
    } }),
  );
  const [active, setActive] = useState<Card | null>(null);
  const stageIdsRef = useRef(new Set<string>());
  stageIdsRef.current = new Set(stages.map((s) => s.id));
  const byCard = useMemo(() => new Map(stages.flatMap((s) => s.cards.map((c) => [c.id, s] as const))), [stages]);
  // Primeiro decide a coluna (ponteiro ou retângulo do cartão no teclado); depois o cartão mais próximo dentro dela.
  const collision: CollisionDetection = (args) => {
    const ids = new Set(stages.map((s) => s.id));
    const cols = args.droppableContainers.filter((c) => ids.has(String(c.id)));
    const byPointer = pointerWithin({ ...args, droppableContainers: cols });
    const colHits = byPointer.length ? byPointer : rectIntersection({ ...args, droppableContainers: cols });
    const col = colHits[0]?.id;
    if (!col) return [];
    const cards = args.droppableContainers.filter((c) => byCard.get(String(c.id))?.id === col);
    const cardHits = closestCenter({ ...args, droppableContainers: cards });
    return cardHits.length ? cardHits : colHits;
  };
  function end(e: DragEndEvent) {
    setActive(null);
    const card = e.active.data.current?.card as Card | undefined;
    if (!card || !e.over) return;
    const from = byCard.get(card.id)!;
    const overId = String(e.over.id);
    const to = stages.find((s) => s.id === overId) ?? byCard.get(overId);
    if (!to) return;
    let next: Card[];
    if (from.id === to.id) {
      const oldIdx = from.cards.findIndex((c) => c.id === card.id);
      const newIdx = overId === to.id ? from.cards.length - 1 : from.cards.findIndex((c) => c.id === overId);
      if (oldIdx === newIdx) return;
      next = arrayMove(from.cards, oldIdx, newIdx);
    } else {
      let i = overId === to.id ? to.cards.length : Math.max(0, to.cards.findIndex((c) => c.id === overId));
      const a = e.active.rect.current.translated;
      if (overId !== to.id && a && a.top + a.height / 2 > e.over.rect.top + e.over.rect.height / 2) i += 1;
      next = [...to.cards.slice(0, i), card, ...to.cards.slice(i)];
    }
    const pos = next.findIndex((c) => c.id === card.id);
    const before = next[pos + 1]?.id;
    onMove({ card, from, to, ...(before ? { before } : next[pos - 1] ? { after: next[pos - 1].id } : {}) });
  }
  if (!stages.length) return <Empty title="Nenhuma etapa ativa." />;
  return (
    <DndContext sensors={sensors} collisionDetection={collision}
      onDragStart={(e: DragStartEvent) => setActive((e.active.data.current?.card as Card) ?? null)} onDragEnd={end} onDragCancel={() => setActive(null)}
      accessibility={{ announcements: {
        onDragStart: ({ active: a }) => `Movendo ${(a.data.current?.card as Card)?.title}.`,
        onDragOver: ({ over }) => {
          if (!over) return 'Fora das etapas.';
          const stage = stages.find((s) => s.id === over.id) ?? byCard.get(String(over.id));
          if (!stage) return 'Fora das etapas.';
          const card = stage.cards.find((c) => c.id === over.id);
          return card ? `Sobre ${card.title}, etapa ${stage.name}.` : `Sobre a etapa ${stage.name}.`;
        },
        onDragEnd: ({ over }) => (over ? 'Solto. Salvando.' : 'Cancelado.'),
        onDragCancel: () => 'Movimento cancelado.',
      }, screenReaderInstructions: { draggable: 'Pressione espaço para pegar, setas para mover, espaço para soltar e Escape para cancelar. Também é possível usar o menu Mover para.' } }}>
      <div className="board">
        {stages.map((s, i) => <Column key={s.id} stage={s} tone={i % 6} pending={pending} loadingStage={loadingStage} onLoadStage={onLoadStage} onOpen={onOpen} onMenu={onMenu} />)}
      </div>
      <DragOverlay>{active ? <div className="opp-card drag-overlay"><span className="opp-client">{active.contact_name}</span><span className="title">{active.title}</span></div> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ stage, tone, pending, loadingStage, onLoadStage, onOpen, onMenu }: { stage: Stage; tone: number; pending: string | null; loadingStage: string | null; onLoadStage: (s: Stage) => void; onOpen: (id: string) => void; onMenu: (c: Card) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  const sum = stage.cards.reduce((a, c) => (c.expected_value_cents ? a + BigInt(c.expected_value_cents) : a), 0n);
  return (
    <section className={`column column-kind-${stage.kind}`} data-tone={tone} data-over={isOver} aria-labelledby={`col-${stage.id}`}>
      <div className="column-head">
        <h2 id={`col-${stage.id}`}><span>{stage.name}</span></h2>
        <span className="count" title="Total no seu escopo">{stage.total}</span>
      </div>
      <p className="column-value">{sum > 0n ? formatCents(String(sum)) : 'Sem valor previsto'}{stage.cards.length < stage.total ? ' · parcial' : ''}</p>
      <SortableContext items={stage.cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="column-body" role="group" aria-labelledby={`col-${stage.id}`} tabIndex={stage.cards.length ? 0 : undefined}>
          {stage.cards.map((c) => <OppCard key={c.id} card={c} pending={pending === c.id} onOpen={onOpen} onMenu={onMenu} />)}
          {stage.cards.length === 0 && <p className="column-note column-empty">Nenhum cartão nesta etapa</p>}
          {stage.cards.length < stage.total && stage.next_cursor && <button className="btn btn-sm column-more" disabled={Boolean(loadingStage) || Boolean(pending)}
            onClick={() => onLoadStage(stage)}>{loadingStage === stage.id ? 'Carregando…' : `Carregar mais · ${stage.total - stage.cards.length} restantes`}</button>}
        </div>
      </SortableContext>
    </section>
  );
}

const shortWhen = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short' });

function OppCard({ card, pending, onOpen, onMenu }: { card: Card; pending: boolean; onOpen: (id: string) => void; onMenu: (c: Card) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, setActivatorNodeRef } = useSortable({ id: card.id, data: { card }, disabled: { draggable: card.source === 'whatsapp_ai' } });
  const auto = card.source === 'whatsapp_ai';
  const late = card.next_contact_at ? Date.parse(card.next_contact_at) < Date.now() : false;
  return (
    <article ref={setNodeRef} className="opp-card" data-dragging={isDragging} data-pending={pending} aria-busy={pending}
      style={{ transform: CSS.Transform.toString(transform), transition }}>
      <div className="opp-top">
        <div className="opp-title-wrap">
          <span className="opp-client">{card.contact_name}{card.mobile_phone && <> · {formatPhone(card.mobile_phone)}</>}</span>
          <a className="title" href={`?abrir=${card.id}`} onClick={(e) => { e.preventDefault(); onOpen(card.id); }}>{card.title}</a>
        </div>
        {!auto && <><button ref={setActivatorNodeRef} className="handle" {...attributes} {...listeners} aria-label={`Arrastar ${card.title}`}><Icon name="grip" /></button>
        <button className="btn btn-ghost btn-sm icon-btn menu" aria-label={`Mover ${card.title} para…`} onClick={() => onMenu(card)}><Icon name="more" /></button></>}
      </div>
      {(card.source === 'whatsapp_ai' || card.tags.length > 0) && <div className="opp-tags">{card.source === 'whatsapp_ai' && <KarenChip />}{card.tags.slice(0, 3).map((t) => <span key={t} className="chip">{t}</span>)}</div>}
      <div className="opp-foot">
        <Avatar name={card.owner_name} size="sm" />
        {card.expected_value_cents ? <span className="val">{formatCents(card.expected_value_cents)}</span> : <span>Sem valor</span>}
        {card.next_contact_at && <span className="due" data-late={late || undefined} title={`Retorno ${formatInstant(card.next_contact_at)}`}>
          <Icon name="clock" />{late ? 'Atrasado' : shortWhen.format(new Date(card.next_contact_at)).replace('.', '')}</span>}
      </div>
      {pending && <span className="opp-saving" role="status">Salvando…</span>}
    </article>
  );
}

function ListView({ stages, loadingStage, onLoadStage, onOpen, onMenu }: { stages: Stage[]; loadingStage: string | null; onLoadStage: (s: Stage) => void; onOpen: (id: string) => void; onMenu: (c: Card) => void }) {
  const rows = stages.flatMap((s) => s.cards.map((c) => ({ c, s })));
  if (!rows.length) return <Empty icon="search" title="Nenhuma oportunidade no filtro." />;
  return (
    <><div className="table-wrap"><table className="table">
      <thead><tr><th>Oportunidade</th><th>Etapa</th><th>Responsável</th><th className="num">Potencial</th><th>Retorno</th><th><span className="visually-hidden">Ações</span></th></tr></thead>
      <tbody>{rows.map(({ c, s }) => (
        <tr key={c.id}>
          <td><div className="cell-flex"><Avatar name={c.contact_name} /><div>
            <a className="row-link" href={`?abrir=${c.id}`} onClick={(e) => { e.preventDefault(); onOpen(c.id); }}>{c.title}</a>
            <div className="subtle">{c.contact_name} · {formatPhone(c.mobile_phone)}</div></div>{c.source === 'whatsapp_ai' && <KarenChip />}</div></td>
          <td><Status tone={s.kind === 'WON' ? 'ok' : s.kind === 'LOST' ? 'danger' : 'neutral'}>{s.name}</Status></td>
          <td><div className="cell-flex"><Avatar name={c.owner_name} size="sm" />{c.owner_name}</div></td>
          <td className="num">{c.expected_value_cents ? formatCents(c.expected_value_cents) : '—'}</td>
          <td className="subtle">{formatInstant(c.next_contact_at)}</td>
          <td className="num">{c.source !== 'whatsapp_ai' && <button className="btn btn-sm" onClick={() => onMenu(c)}>Mover para…</button>}</td>
        </tr>))}</tbody>
    </table></div>
    {stages.some((stage) => stage.next_cursor && stage.cards.length < stage.total) && <div className="board-toolbar">
      {stages.filter((stage) => stage.next_cursor && stage.cards.length < stage.total).map((stage) =>
        <button key={stage.id} className="btn btn-sm" disabled={Boolean(loadingStage)} onClick={() => onLoadStage(stage)}>
          {loadingStage === stage.id ? 'Carregando…' : `Carregar mais em ${stage.name}`}
        </button>)}
    </div>}
    </>
  );
}

function MoveToDialog({ card, stages, onClose, onMove }: { card: Card | null; stages: Stage[]; onClose: () => void; onMove: (m: Move) => void }) {
  const from = card ? stages.find((s) => s.id === card.stage_id) ?? stages.find((s) => s.cards.some((c) => c.id === card.id)) : undefined;
  const [to, setTo] = useState('');
  const [where, setWhere] = useState<'end' | 'start'>('end');
  useEffect(() => { if (from) setTo(from.id); }, [card?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!card || !from) return <Dialog open={false} title="" onClose={onClose}>{null}</Dialog>;
  const target = stages.find((s) => s.id === to) ?? from;
  return (
    <Dialog open title={`Mover “${card.title}”`} onClose={onClose}
      footer={<div className="form-actions"><button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn btn-primary" onClick={() => {
          const rest = target.cards.filter((c) => c.id !== card.id);
          const anchor = rest.length === 0 ? {} : where === 'start' ? { before: rest[0].id } : {};
          onMove({ card, from, to: target, ...anchor });
        }}>Mover</button></div>}>
      <Field label="Etapa">{(p) => <Select {...p} className="input" value={to} onChange={(e) => setTo(e.target.value)}>
        {stages.map((s) => <option key={s.id} value={s.id}>{s.name}{s.id === from.id ? ' (atual)' : ''}</option>)}</Select>}</Field>
      <Field label="Posição">{(p) => <Select {...p} className="input" value={where} onChange={(e) => setWhere(e.target.value as 'end' | 'start')}>
        <option value="start">No início da etapa</option><option value="end">No fim da etapa</option></Select>}</Field>
    </Dialog>
  );
}

function LossDialog({ move, onCancel, onConfirm }: { move: Move | null; onCancel: () => void; onConfirm: (r: string) => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open={!!move} title="Motivo da perda" onClose={onCancel}
      footer={<div className="form-actions"><button className="btn" onClick={onCancel}>Cancelar</button>
        <button className="btn btn-primary" onClick={() => { if (!reason.trim()) { setErr('Informe o motivo.'); return; } setErr(null); onConfirm(reason.trim()); setReason(''); }}>Registrar perda</button></div>}>
      <p>Por que “{move?.card.title}” foi perdida? O motivo fica no histórico.</p>
      <Field label="Motivo" error={err}>{(p) => <input {...p} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: comprou em outra loja" autoFocus />}</Field>
    </Dialog>
  );
}

const fromLocalReturn = (value: string) => new Date(`${value}:00-03:00`).toISOString().replace('.000Z', 'Z');

function LeadSourceField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Field label="Origem do atendimento">{(props) => <Select {...props} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
    {manualSources.map((source) => <option key={source} value={source}>{LEAD_SOURCES[source]}</option>)}
  </Select>}</Field>;
}

function NewLeadFlow({ onClose, onCreated }: { onClose: () => void; onCreated: (oppId: string) => void }) {
  const [existing, setExisting] = useState(false);
  const [client, setClient] = useState<{ id: string; name: string } | null>(null);
  const [product, setProduct] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState({ name: '', mobile_phone: '', email: '', cpf: '', source: 'manual', value: '', date: '', next: '', note: '' });
  const [valueError, setValueError] = useState<string | null>(null);
  const formId = useId();
  const cmd = useCommand();
  const set = (key: keyof typeof f, value: string) => setF((prev) => ({ ...prev, [key]: value }));
  const fieldError = (key: string) => fieldOf(cmd.error) === key ? describeError(cmd.error) : null;
  async function submit(e: FormEvent) {
    e.preventDefault();
    const cents = parseMoneyInput(f.value);
    if (cents === undefined) { setValueError('Informe um valor no formato 12.900,00.'); return; }
    setValueError(null);
    if (existing && !client) return;
    const body = {
      ...(existing ? { contact_id: client?.id } : { contact: {
        name: f.name, mobile_phone: f.mobile_phone, ...(f.email.trim() ? { email: f.email } : {}), ...(f.cpf.trim() ? { cpf: f.cpf } : {}),
      } }),
      source: f.source, interest_product_id: product?.id ?? null, expected_value_cents: cents,
      expected_purchase_date: f.date || null, next_contact_at: f.next ? fromLocalReturn(f.next) : null, note: f.note,
    };
    const r = await cmd.run<{ id: string }>('POST', '/api/v1/leads', body, { success: 'Lead cadastrado.' });
    if (r) onCreated(r.id);
  }
  return <Dialog open wide title="Novo lead" onClose={onClose} footer={<div className="form-actions">
    <button type="button" className="btn" onClick={onClose}>Cancelar</button>
    <button type="submit" form={formId} className="btn btn-primary" disabled={cmd.busy || (existing && !client)}>{cmd.busy ? 'Salvando…' : 'Salvar lead'}</button>
  </div>}>
    <form id={formId} onSubmit={submit} className="lead-form">
      <div className="segmented" role="group" aria-label="Cadastro do cliente"><Thumb />
        <button type="button" aria-pressed={!existing} onClick={() => setExisting(false)}>Novo cliente</button>
        <button type="button" aria-pressed={existing} onClick={() => setExisting(true)}>Cliente existente</button>
      </div>
      {existing ? <LeadLookup kind="contact" selected={client} onSelect={setClient} /> : <div className="form-grid">
        <Field label="Nome" error={fieldError('name')}>{(p) => <input {...p} className="input" autoFocus maxLength={200} value={f.name} onChange={(e) => set('name', e.target.value)} />}</Field>
        <Field label="Celular" error={fieldError('mobile_phone')}>{(p) => <input {...p} className="input" type="tel" maxLength={30} value={f.mobile_phone} onChange={(e) => set('mobile_phone', e.target.value)} />}</Field>
        <Field label="E-mail" optional error={fieldError('email')}>{(p) => <input {...p} className="input" type="email" maxLength={254} value={f.email} onChange={(e) => set('email', e.target.value)} />}</Field>
        <Field label="CPF" optional error={fieldError('cpf')}>{(p) => <input {...p} className="input" inputMode="numeric" maxLength={20} value={f.cpf} onChange={(e) => set('cpf', e.target.value)} />}</Field>
      </div>}
      <section className="lead-form" aria-label="Dados do atendimento">
        <h3>Atendimento</h3>
        <div className="form-grid">
          <LeadSourceField value={f.source} onChange={(v) => set('source', v)} />
          <Field label="Valor estimado (R$)" optional error={valueError}>{(p) => <input {...p} className="input" inputMode="decimal" value={f.value} onChange={(e) => set('value', e.target.value)} />}</Field>
          <Field label="Previsão de compra" optional>{(p) => <input {...p} className="input" type="date" value={f.date} onChange={(e) => set('date', e.target.value)} />}</Field>
          <Field label="Próximo contato" optional help="Horário de Brasília">{(p) => <input {...p} className="input" type="datetime-local" value={f.next} onChange={(e) => set('next', e.target.value)} />}</Field>
        </div>
        <LeadLookup kind="product" selected={product} onSelect={setProduct} />
        <Field label="Resumo do atendimento" optional>{(p) => <textarea {...p} className="input" rows={3} maxLength={5000} value={f.note} onChange={(e) => set('note', e.target.value)} />}</Field>
      </section>
      {cmd.error != null && !['name', 'mobile_phone', 'email', 'cpf'].includes(fieldOf(cmd.error) ?? '') && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
    </form>
  </Dialog>;
}

type OppDetail = Card & {
  stage: { id: string; name: string; kind: string }; interest_product_id: string | null; interest_product_name?: string | null;
  activities: Array<{ id: string; kind: string; body: string; due_at: string | null; completed_at: string | null; author_name: string; created_at: string }>;
  history: Array<{ action: string; occurred_at: string; actor_name: string | null; details: Record<string, unknown> }>;
};

function OpportunityDialog({ id, onClose, owners }: { id: string; onClose: () => void; owners: Array<{ id: string; name: string; active: boolean }> }) {
  const o = useLoad(() => api.get<OppDetail>(`/api/v1/opportunities/${id}`), [id]);
  const { session } = useSession();
  const [f, setF] = useState({ title: '', value: '', date: '', owner_id: '', source: '' });
  const [product, setProduct] = useState<{ id: string; name: string } | null>(null);
  const [act, setAct] = useState({ kind: 'NOTE', body: '', due: '' });
  const [valErr, setValErr] = useState<string | null>(null);
  const save = useCommand();
  const add = useCommand();
  const done = useCommand();
  useEffect(() => {
    if (!o.data) return;
    const item = o.data;
    setF({ title: item.title, value: centsToInput(item.expected_value_cents), date: item.expected_purchase_date ?? '', owner_id: item.owner_id,
      source: item.source });
    setProduct(item.interest_product_id ? { id: item.interest_product_id, name: item.interest_product_name ?? 'Produto do catálogo' } : null);
  }, [o.data]);
  const d = o.data;
  // O resumo mais recente da Karen abre a ficha; os anteriores seguem na lista de atividades.
  const karen = d?.activities.filter((a) => a.body.startsWith('Karen: ')).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!d) return;
    const cents = parseMoneyInput(f.value);
    if (cents === undefined) { setValErr('Use o formato 12.900,00.'); return; }
    setValErr(null);
    const body: Record<string, unknown> = { expected_version: d.version };
    if (f.title !== d.title) body.title = f.title;
    if (cents !== d.expected_value_cents) body.expected_value_cents = cents;
    if ((f.date || null) !== d.expected_purchase_date) body.expected_purchase_date = f.date || null;
    if (f.source !== d.source && manualSources.includes(f.source)) body.source = f.source;
    if ((product?.id ?? null) !== d.interest_product_id) body.interest_product_id = product?.id ?? null;
    if (session?.profile === 'OWNER' && f.owner_id !== d.owner_id) body.owner_id = f.owner_id;
    if (Object.keys(body).length > 1 && (await save.run('PATCH', `/api/v1/opportunities/${d.id}`, body, { success: 'Oportunidade salva.' }))) o.reload();
  }
  async function addActivity(e: FormEvent) {
    e.preventDefault();
    if (!d) return;
    const body: Record<string, unknown> = { kind: act.kind, body: act.body };
    if (act.due) body.due_at = new Date(act.due).toISOString().replace(/\.\d{3}Z$/, 'Z');
    if (await add.run('POST', `/api/v1/opportunities/${d.id}/activities`, body, { success: 'Atividade registrada.' })) { setAct({ kind: 'NOTE', body: '', due: '' }); o.reload(); }
  }
  return (
    <Dialog open title={d?.title ?? 'Oportunidade'} onClose={onClose} wide>
      {o.loading && !d ? <Loading rows={4} /> : o.error || !d ? <ErrorBox error={o.error ?? ''} onRetry={o.reload} /> : (
        <>
          <div className="unit-row">
            <Status tone={d.stage.kind === 'WON' ? 'ok' : d.stage.kind === 'LOST' ? 'danger' : 'info'}>{d.stage.name}</Status>
            <Link to={`/app/contatos/${d.contact_id}`}>{d.contact_name}</Link>
            {d.mobile_phone && <a className="btn btn-sm" href={waLink(d.mobile_phone)} target="_blank" rel="noreferrer"><Icon name="phone" /> {formatPhone(d.mobile_phone)}</a>}
            <span className="subtle">Origem: {LEAD_SOURCES[d.source] ?? 'Integração'}</span>
            <Link className="btn btn-sm btn-primary" to={`/app/propostas/nova?contato=${d.contact_id}&oportunidade=${d.id}`}>Criar proposta</Link>
          </div>
          {karen && <section className="karen-note" aria-label="Resumo da Karen"><KarenChip /><p>{karen.body.slice('Karen: '.length)}</p><span className="subtle">{formatInstant(karen.created_at)}</span></section>}
          {d.lost_reason && <div className="alert alert-danger"><strong>Motivo da perda</strong>{d.lost_reason}</div>}
          <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
            <div className="form-grid">
              <Field label="Título">{(p) => <input {...p} className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />}</Field>
              <Field label="Valor potencial" optional help="Não é faturamento." error={valErr ?? (fieldOf(save.error) === 'expected_value_cents' ? describeError(save.error) : null)}>
                {(p) => <input {...p} className="input" inputMode="decimal" placeholder="12.900,00" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} />}</Field>
              <Field label="Previsão de compra" optional>{(p) => <input {...p} type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />}</Field>
              {manualSources.includes(f.source) && <LeadSourceField value={f.source} onChange={(source) => setF({ ...f, source })} />}
              {session?.profile === 'OWNER' && <Field label="Responsável">{(p) => <Select {...p} className="input" value={f.owner_id} onChange={(e) => setF({ ...f, owner_id: e.target.value })}>
                {owners.filter((u) => u.active || u.id === d.owner_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>}
            </div>
            <LeadLookup kind="product" selected={product} onSelect={setProduct} />
            {save.error != null && <div className="alert alert-danger" role="alert">{describeError(save.error)}</div>}
            <div className="form-actions"><button className="btn btn-primary" disabled={save.busy}>Salvar oportunidade</button></div>
          </form>
          <div className="grid-2">
            <section>
              <h3 style={{ marginBottom: 12 }}>Atividades</h3>
              <form onSubmit={addActivity} style={{ display: 'grid', gap: 12, marginBottom: 16 }}>
                <div className="form-grid">
                  <Field label="Tipo">{(p) => <Select {...p} className="input" value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })}>
                    <option value="NOTE">Anotação</option><option value="CALL">Contato registrado</option><option value="TASK">Tarefa</option></Select>}</Field>
                  <Field label="Retorno em" optional>{(p) => <input {...p} type="datetime-local" className="input" value={act.due} onChange={(e) => setAct({ ...act, due: e.target.value })} />}</Field>
                </div>
                <Field label="Descrição" error={fieldOf(add.error) === 'body' ? describeError(add.error) : null}>{(p) => <textarea {...p} className="input" value={act.body} onChange={(e) => setAct({ ...act, body: e.target.value })} />}</Field>
                <div className="form-actions"><button className="btn" disabled={add.busy}>Registrar atividade</button></div>
              </form>
              <ul className="timeline">{d.activities.filter((a) => a !== karen).map((a) => (
                <li key={a.id}><span className="dot" /><div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{a.body}</div>
                  <div className="subtle">{KIND[a.kind]} · {a.author_name} · {formatInstant(a.created_at)}</div>
                  {a.due_at && <div className="unit-row" style={{ marginTop: 4 }}>
                    {a.completed_at ? <Status tone="ok">Concluída</Status> : <Status tone="warn">Retorno {formatInstant(a.due_at)}</Status>}
                    {!a.completed_at && <button className="btn btn-sm" disabled={done.busy} onClick={async () => { if (await done.run('POST', `/api/v1/activities/${a.id}/complete`, undefined)) o.reload(); }}>Concluir</button>}
                  </div>}
                </div></li>))}</ul>
            </section>
            <section>
              <h3 style={{ marginBottom: 12 }}>Histórico</h3>
              <ul className="timeline">{d.history.map((h, i) => (
                <li key={i}><span className="dot" /><div>{HISTORY[h.action]?.(h.details) ?? h.action}
                  <div className="subtle">{h.actor_name ?? (h.details?.by === 'KAREN' ? 'Karen' : 'Sistema')} · {formatInstant(h.occurred_at)}</div></div></li>))}</ul>
              {d.expected_purchase_date && <p className="subtle" style={{ marginTop: 12 }}>Previsão: {formatDateOnly(d.expected_purchase_date)}</p>}
            </section>
          </div>
        </>
      )}
    </Dialog>
  );
}

const HISTORY: Record<string, (d: Record<string, unknown>) => string> = {
  'opportunity.created': (d) => `Criada em ${d.stage}`,
  'opportunity.moved': (d) => `Movida de ${d.from} para ${d.to}${d.loss_reason ? ` — ${d.loss_reason}` : ''}`,
  'opportunity.updated': () => 'Dados atualizados',
};
