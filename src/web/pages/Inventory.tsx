import { PhotoCrop } from '../components/PhotoCrop';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { HttpError, api, describeError, fieldOf } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { Dialog, Empty, ErrorBox, Field, Icon, Loading, Menu, Status, centsToInput, displaySku, formatCents, formatInstant, parseMoneyInput, useLoad, useToast, Select, Thumb } from '../components/ui';
import { useSession } from '../session';
import { OfferCard } from './SalesKit';

type Counts = { known: boolean; allow_negative?: boolean; physical_on_hand: number | null; available: number | null; reserved: number | null; committed: number | null; inspection_maintenance: number | null };
type Product = {
  id: string; name: string; sku: string; type: 'BIKE' | 'ACCESSORY' | 'SERVICE' | null; is_bike?: boolean; active: boolean; sale_price_cents: string | null;
  migration_pending: boolean; archived_reason: string | null;
  reference_cost_cents?: string | null; brand: string | null; category: string | null; size: string | null; color: string | null;
  location: string | null; minimum_stock: number | null; warranty_note: string | null; variant_description: string | null;
  primary_photo_id: string | null; counts: Counts; inventory_version: number; version: number; supplier_name?: string | null;
};
type Unit = { id: string; internal_code: string; serial_number: string | null; chassis_number: string | null; state: string; version: number; acquisition_cost_cents?: string | null };
type ProductDetail = Product & {
  technical_details?: TechnicalDetails;
  units: Unit[] | null; photos: Array<{ id: string }>;
  movements: Array<{ id: string; kind: string; quantity_delta: number; unit_code: string | null; reason: string; actor_name: string; created_at: string; cost_snapshot_cents: string | null }> | null;
};

const TECHNICAL_FIELDS = {
  gtin: ['Código de barras (GTIN)', '', 14],
  net_weight_kg: ['Peso sem embalagem', 'kg', 9],
  gross_weight_kg: ['Peso com embalagem', 'kg', 9],
  package_width_cm: ['Largura da embalagem', 'cm', 9],
  package_height_cm: ['Altura da embalagem', 'cm', 9],
  package_length_cm: ['Comprimento da embalagem', 'cm', 9],
  package_diameter_cm: ['Diâmetro da embalagem', 'cm', 9],
  description: ['Descrição complementar', '', 5000],
} as const;
type TechnicalField = keyof typeof TECHNICAL_FIELDS;
type TechnicalDetails = Partial<Record<TechnicalField, number | string>>;
type TechnicalDraft = Partial<Record<TechnicalField, string>>;
const technicalFields = Object.keys(TECHNICAL_FIELDS) as TechnicalField[];
const formatMeasure = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3, useGrouping: false });

function technicalChanges(draft: TechnicalDraft, current: TechnicalDetails = {}) {
  return Object.fromEntries(technicalFields.flatMap((key) => {
    const value = draft[key]?.trim() ?? '';
    const saved = current[key];
    return draft[key] === undefined || value === (typeof saved === 'number' ? formatMeasure.format(saved) : saved ?? '')
      ? [] : [[key, value || null]];
  }));
}

function ProductTechnicalFields({ draft, current = {}, onChange, error }: {
  draft: TechnicalDraft; current?: TechnicalDetails; onChange: (value: TechnicalDraft) => void; error: unknown;
}) {
  const section = useRef<HTMLDetailsElement>(null);
  const invalidField = fieldOf(error);
  useEffect(() => {
    if (!invalidField?.startsWith('technical_details.') || !section.current) return;
    section.current.open = true;
    section.current.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [error, invalidField]);

  return <details className="more product-details" ref={section}>
    <summary><Icon name="chevron" /> Ficha técnica <span className="subtle">(opcional)</span></summary>
    <div className="form-grid product-details-fields">
      {technicalFields.map((key) => {
        const [label, unit, limit] = TECHNICAL_FIELDS[key];
        const saved = current[key];
        const value = draft[key] ?? (typeof saved === 'number' ? formatMeasure.format(saved) : saved ?? '');
        const props = { className: 'input', value, maxLength: limit, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...draft, [key]: e.target.value }) };
        return <Field key={key} label={unit ? `${label} (${unit})` : label} error={invalidField === `technical_details.${key}` ? describeError(error) : null}>
          {(a) => key === 'description'
            ? <textarea {...a} {...props} rows={4} />
            : <input {...a} {...props} inputMode={unit ? 'decimal' : 'numeric'} />}
        </Field>;
      })}
    </div>
  </details>;
}

const UNIT_STATE: Record<string, [string, 'ok' | 'warn' | 'info' | 'neutral']> = {
  IN_STOCK: ['Disponível', 'ok'], RESERVED: ['Reservada', 'warn'], COMMITTED: ['Vendida (aguardando entrega)', 'info'],
  INSPECTION: ['Em inspeção', 'warn'], MAINTENANCE: ['Em manutenção', 'warn'],
};
const MOVE: Record<string, string> = { RECEIPT: 'Entrada', ADJUSTMENT_IN: 'Ajuste (+)', ADJUSTMENT_OUT: 'Baixa', RECOUNT_IN: 'Recontagem (+)', RECOUNT_OUT: 'Recontagem (−)', SALE_RETURN: 'Devolução de venda' };

function usePhotoUrl(id: string | null) {
  const [photo, setPhoto] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    let alive = true;
    if (id) api.get<{ url: string }>(`/api/v1/attachments/${id}/access`).then((r) => alive && setPhoto({ id, url: r.url }), () => {});
    return () => { alive = false; };
  }, [id]);
  return photo && photo.id === id ? photo.url : null;
}
export function Photo({ id, size = 40, type }: { id: string | null; size?: number; type?: Product['type'] }) {
  const url = usePhotoUrl(id);
  return <span className="thumb" style={{ width: size, height: size }}>{url ? <img src={url} alt="" /> : <Icon name={typeIcon(type)} />}</span>;
}

const typeLabel = (t: Product['type']) => (t === 'BIKE' ? 'Bike' : t === 'ACCESSORY' ? 'Acessório' : t === 'SERVICE' ? 'Serviço' : null);
// Bicicleta importada é controlada por quantidade, mas continua sendo bike na tela.
const shownType = (p: Product): Product['type'] => (p.is_bike ? 'BIKE' : p.type);
const typeIcon = (t?: Product['type']) => (t === 'ACCESSORY' ? 'box' : t === 'SERVICE' ? 'list' : 'bike');
function stockLevel(p: Product): ['ok' | 'low' | 'out' | 'unknown', string] {
  if (p.active && p.type === 'SERVICE') return ['ok', 'Sem controle de estoque'];
  if (!p.active || !p.counts.known || p.counts.available === null) return ['unknown', 'Não conferido'];
  if (p.counts.available < 0) return ['unknown', `Saldo ${p.counts.available}`];
  if (p.counts.available === 0) return ['out', 'Esgotado'];
  if (p.minimum_stock !== null && p.counts.available <= p.minimum_stock) return ['low', `${p.counts.available} un. · repor`];
  return ['ok', `${p.counts.available} disponíve${p.counts.available === 1 ? 'l' : 'is'}`];
}
function ProductStatus({ p }: { p: Product }) {
  return p.active && (p.counts.known || p.type === 'SERVICE') ? null : p.archived_reason ? <Status tone="neutral">Arquivado</Status> : <Status tone="warn">A conferir</Status>;
}

function ProductCard({ p }: { p: Product }) {
  const url = usePhotoUrl(p.primary_photo_id);
  const [level, text] = stockLevel(p);
  return (
    <article className="product-card">
      <div className="media">{url ? <img src={url} alt="" loading="lazy" /> : <span className="ph"><Icon name={typeIcon(shownType(p))} /><span>{p.category ?? typeLabel(shownType(p)) ?? 'Sem foto'}</span></span>}<ProductStatus p={p} /></div>
      <div className="body">
        <Link className="name" to={`/app/estoque/${p.id}`}>{p.name}</Link>
        <span className="meta">{[typeLabel(shownType(p)), p.brand, p.color].filter(Boolean).join(' · ') || displaySku(p.sku)}</span>
        <div className="foot">
          <span className="price">{p.sale_price_cents ? formatCents(p.sale_price_cents) : <Status tone="warn">Sem preço</Status>}</span>
          <span className="stock-pill" data-level={level}>{text}</span>
        </div>
      </div>
    </article>
  );
}

export function InventoryPage() {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('ALL');
  const [cursors, setCursors] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>(() => { try { return sessionStorage.getItem('nb-catalog-view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } });
  useEffect(() => { try { sessionStorage.setItem('nb-catalog-view', view); } catch { /* opcional */ } }, [view]);
  useEffect(() => {
    const t = setTimeout(() => { if (q.trim() !== query) { setQuery(q.trim()); setCursors([]); } }, 350);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const nav = useNavigate();
  const cursor = cursors.at(-1);
  const list = useLoad(() => api.page<Product>(`/api/v1/catalog/products?${new URLSearchParams({ limit: '40', catalog_status: status,
    ...(query ? { q: query } : {}), ...(type ? { type } : {}), ...(cursor ? { cursor } : {}) })}`), [query, type, status, cursor]);
  return (
    <>
      <PageHead title="Catálogo e estoque">
        {can('catalog.manage') && <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" /> Novo produto</button>}
      </PageHead>
      <form className="catalog-toolbar" role="search" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); setCursors([]); }}>
        <div className="search input-icon"><Icon name="search" /><label htmlFor="iq" className="visually-hidden">Buscar produto</label>
          <input id="iq" type="search" className="input" placeholder="Nome, SKU, marca ou código de barras" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Select className="input" aria-label="Situação" value={status} onChange={(e) => { setStatus(e.target.value); setCursors([]); }}>
          <option value="ALL">Todos no catálogo</option><option value="ACTIVE">Ativos</option>
          <option value="PENDING">A conferir</option><option value="ARCHIVED">Arquivados</option>
        </Select>
        <Select className="input" aria-label="Tipo" value={type} onChange={(e) => { setType(e.target.value); setCursors([]); }}>
          <option value="">Todos os tipos</option><option value="BIKE">Bikes</option><option value="ACCESSORY">Acessórios</option><option value="SERVICE">Serviços</option>
        </Select>
        <div className="segmented" role="group" aria-label="Visualização">
          <Thumb />
          <button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><Icon name="grid" /> Grade</button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><Icon name="list" /> Lista</button>
        </div>
      </form>
      {list.loading ? (view === 'grid'
        ? <div className="product-grid" aria-busy="true" aria-label="Carregando">{Array.from({ length: 8 }, (_, i) => <div key={i} className="product-card"><div className="media skeleton" style={{ borderRadius: 0 }} /><div className="body"><div className="skeleton" /><div className="skeleton" style={{ width: '60%' }} /></div></div>)}</div>
        : <Loading />)
        : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data?.data.length ? (
        <Empty icon="search" title="Nenhum produto nesta seleção." />
      ) : view === 'grid' ? (
        <div className="product-grid">{list.data.data.map((p) => <ProductCard key={p.id} p={p} />)}</div>
      ) : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Produto</th><th>SKU</th><th className="num">Preço</th><th>Estoque</th></tr></thead>
          <tbody>{list.data.data.map((p) => {
            const [level, text] = stockLevel(p);
            return (
              <tr key={p.id}>
                <td><div className="cell-flex"><Photo id={p.primary_photo_id} type={shownType(p)} /><div><Link className="row-link" to={`/app/estoque/${p.id}`}>{p.name}</Link>
                  <div className="subtle">{[typeLabel(shownType(p)), p.brand, p.size, p.color].filter(Boolean).join(' · ')}</div></div></div></td>
                <td className="mono subtle">{displaySku(p.sku) || "—"}</td>
                <td className="num">{p.sale_price_cents ? formatCents(p.sale_price_cents) : <Status tone="warn">Sem preço</Status>}</td>
                <td><div className="unit-row"><span className="stock-pill" data-level={level}>{text}</span><ProductStatus p={p} /></div></td>
              </tr>);
          })}</tbody>
        </table></div>
      )}
      {(cursors.length > 0 || list.data?.page.has_more) && <div className="pager" aria-label="Páginas do catálogo">
        <button className="btn btn-sm" type="button" disabled={list.loading || !cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}><Icon name="chevronLeft" /> Anterior</button>
        <span className="subtle">Página {cursors.length + 1}</span>
        <button className="btn btn-sm" type="button" disabled={list.loading || !list.data?.page.next_cursor} onClick={() => {
          const next = list.data?.page.next_cursor;
          if (next) setCursors([...cursors, next]);
        }}>Próxima <Icon name="chevron" /></button>
      </div>}
      <ProductCreateDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => nav(`/app/estoque/${id}`)} />
    </>
  );
}

function ProductCreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const { can } = useSession();
  const formId = useId();
  const empty = { name: '', type: 'BIKE', qty: '0', price: '', cost: '', serials: '', brand: '', category: '', size: '', color: '', location: '', minimum: '' };
  const [f, setF] = useState(empty);
  const [localErr, setLocalErr] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<TechnicalDraft>({});
  const cmd = useCommand();
  const fe = (k: string) => localErr[k] ?? (fieldOf(cmd.error)?.startsWith(k) ? describeError(cmd.error) : null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const qty = f.type === 'SERVICE' ? 0 : Number(f.qty);
    if (!Number.isInteger(qty) || qty < 0 || qty > 200) errs.initial_quantity = 'Informe um número inteiro de 0 a 200.';
    const price = parseMoneyInput(f.price);
    const cost = parseMoneyInput(f.cost);
    if (price === undefined) errs.sale_price_cents = 'Use o formato 12.900,00.';
    if (cost === undefined) errs.acquisition_cost_cents = 'Use o formato 8.500,00.';
    const serials = f.serials.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
    if (f.type === 'BIKE' && serials.length && serials.length !== qty) errs.initial_units = `Informe ${qty} séries (uma por bike) ou deixe em branco para preencher depois.`;
    setLocalErr(errs);
    if (Object.keys(errs).length) return;
    const body: Record<string, unknown> = { name: f.name, type: f.type, initial_quantity: qty };
    if (price) body.sale_price_cents = price;
    if (cost && qty > 0) body.acquisition_cost_cents = cost;
    if (serials.length && f.type === 'BIKE') body.initial_units = serials.map((s) => ({ serial_number: s }));
    for (const k of ['brand', 'category', 'size', 'color', 'location'] as const) if (f[k].trim()) body[k] = f[k];
    if (f.type !== 'SERVICE' && f.minimum.trim()) body.minimum_stock = Number(f.minimum);
    const technical = technicalChanges(details);
    if (Object.keys(technical).length) body.technical_details = technical;
    const r = await cmd.run<{ id: string }>('POST', '/api/v1/catalog/products', body, { success: 'Produto cadastrado.' });
    if (r) { setF(empty); setDetails({}); onClose(); onCreated(r.id); }
  }
  return (
    <Dialog open={open} title="Novo produto" onClose={onClose} footer={<div className="form-actions">
      <button type="button" className="btn" onClick={onClose}>Cancelar</button>
      <button type="submit" form={formId} className="btn btn-primary" disabled={cmd.busy}>{cmd.busy ? 'Salvando…' : 'Cadastrar produto'}</button>
    </div>}>
      <form id={formId} onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
        {cmd.error instanceof HttpError && !fieldOf(cmd.error) && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
        <Field label="Nome do modelo" error={fe('name')}>{(p) => <input {...p} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />}</Field>
        <div className="form-grid">
          <Field label="Tipo">{(p) => <Select {...p} className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="BIKE">Bike (unidade por peça)</option><option value="ACCESSORY">Acessório / peça (quantidade)</option><option value="SERVICE">Serviço (sem estoque)</option></Select>}</Field>
          {f.type !== 'SERVICE' && <Field label="Quantidade inicial" help="Gera entrada auditada. Zero não cria estoque." error={fe('initial_quantity')}>
            {(p) => <input {...p} className="input" inputMode="numeric" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} disabled={!can('inventory.manage')} />}</Field>}
          <Field label="Preço de venda" optional help="Necessário para gerar proposta." error={fe('sale_price_cents')}>{(p) => <input {...p} className="input" inputMode="decimal" placeholder="12.900,00" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />}</Field>
          {f.type !== 'SERVICE' && can('inventory.cost.read') && <Field label="Custo unitário desta entrada" optional help="Sem custo, a margem fica “não informada”." error={fe('acquisition_cost_cents')}>{(p) => <input {...p} className="input" inputMode="decimal" placeholder="8.500,00" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />}</Field>}
        </div>
        {f.type === 'BIKE' && Number(f.qty) > 0 && <Field label="Números de série" optional help="Um por linha, na mesma quantidade. Pode deixar em branco e preencher antes da entrega." error={fe('initial_units')}>
          {(p) => <textarea {...p} className="input mono" value={f.serials} onChange={(e) => setF({ ...f, serials: e.target.value })} />}</Field>}
        <details className="more product-details"><summary><Icon name="chevron" /> Marca, categoria e localização</summary>
          <div className="form-grid" style={{ marginTop: 12 }}>
            {(['brand', 'category', 'size', 'color', 'location'] as const).map((k) => (
              <Field key={k} label={{ brand: 'Marca', category: 'Categoria', size: 'Tamanho', color: 'Cor', location: 'Localização' }[k]} optional>
                {(p) => <input {...p} className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>))}
            {f.type !== 'SERVICE' && <Field label="Estoque mínimo" optional>{(p) => <input {...p} className="input" inputMode="numeric" value={f.minimum} onChange={(e) => setF({ ...f, minimum: e.target.value.replace(/\D/g, '') })} />}</Field>}
          </div>
        </details>
        <ProductTechnicalFields draft={details} onChange={setDetails} error={cmd.error} />
      </form>
    </Dialog>
  );
}

export function ProductDetailPage() {
  const { id } = useParams();
  const { can } = useSession();
  const p = useLoad(() => api.get<ProductDetail>(`/api/v1/catalog/products/${id}`), [id]);
  const [dlg, setDlg] = useState<null | 'receipt' | 'adjust' | 'recount' | 'edit' | 'archive' | 'restore' | 'opening' | { unit: Unit }>(null);
  const photoCmd = useCommand();
  if (p.loading && !p.data) return <Loading rows={5} />;
  if (p.error || !p.data) return <ErrorBox error={p.error ?? ''} onRetry={p.reload} />;
  const d = p.data;
  const manage = can('inventory.manage');
  const stocked = d.type !== 'SERVICE';
  const pending = d.migration_pending && !d.archived_reason;
  const editable = can('catalog.manage') && (d.active || pending);
  const specs = d.technical_details ?? {};
  const close = (reload = true) => { setDlg(null); if (reload) p.reload(); };
  return (
    <>
      <PageHead title={d.name} subtitle={[displaySku(d.sku), typeLabel(shownType(d)), d.brand].filter(Boolean).join(' · ')}>
        {editable && <button className="btn" onClick={() => setDlg('edit')}><Icon name="edit" /> Editar produto</button>}
        {stocked && (editable || (manage && d.active)) && <Menu label="Mais ações do produto" text="Mais ações" icon="more" items={[
          { label: 'Recontagem', icon: 'refresh', onSelect: () => setDlg('recount'), disabled: !(manage && d.active) },
          { label: 'Ajuste de estoque', icon: 'sort', onSelect: () => setDlg('adjust'), disabled: !(manage && d.active) },
        ]} />}
        {editable && (d.active || pending) && <button className="btn" onClick={() => setDlg('archive')}><Icon name="archive" /> Retirar do catálogo</button>}
        {editable && pending && manage && <button className="btn btn-primary" onClick={() => setDlg('opening')}><Icon name="checkCircle" /> Conferir estoque</button>}
        {stocked && manage && d.active && <button className="btn btn-primary" onClick={() => setDlg('receipt')}><Icon name="plus" /> Registrar entrada</button>}
      </PageHead>
      {!d.active && d.archived_reason && <div className="alert" role="status" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}><strong>Fora do catálogo.</strong> Motivo: {d.archived_reason}. Não aparece na busca nem na venda rápida; o histórico continua aqui.</div>
        {can('catalog.manage') && <button className="btn btn-sm" onClick={() => setDlg('restore')}>Restaurar ao catálogo</button>}
      </div>}
      {(stocked || pending) && !d.counts.known && <div className="alert alert-warn">{pending ? 'Produto importado. Confira a quantidade física antes de vender.' : 'Estoque ainda não conferido.'}</div>}
      {d.counts.known && <div className="stats">
        {([['Físico em loja', d.counts.physical_on_hand], ['Disponível', d.counts.available], ['Reservado', d.counts.reserved], ['Vendido p/ entrega', d.counts.committed], ['Inspeção/manutenção', d.counts.inspection_maintenance]] as const).map(([k, v]) => (
          <div className="stat" key={k}><div className="k">{k}</div><div className="v">{d.counts.known ? v : '—'}</div></div>))}
      </div>}
      {stocked && d.active && <OfferCard name={d.name} priceCents={d.sale_price_cents} available={d.counts.known ? d.counts.available : null} color={d.color} size={d.size} brand={d.brand} />}
      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2>Produto</h2></div>
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <Photo id={d.primary_photo_id} size={120} type={shownType(d)} />
            <dl className="kv" style={{ flex: 1 }}>
              <dt>Preço</dt><dd>{d.sale_price_cents ? formatCents(d.sale_price_cents) : 'Não definido'}</dd>
              {'reference_cost_cents' in d && <><dt>Custo de referência</dt><dd>{d.reference_cost_cents ? formatCents(d.reference_cost_cents) : 'Não informado'}</dd></>}
              {d.brand && <><dt>Marca</dt><dd>{d.brand}</dd></>}
              {d.size && <><dt>Tamanho</dt><dd>{d.size}</dd></>}
              {d.color && <><dt>Cor</dt><dd>{d.color}</dd></>}
              {d.location && <><dt>Localização</dt><dd>{d.location}</dd></>}
              {d.minimum_stock !== null && <><dt>Estoque mínimo</dt><dd>{d.minimum_stock}</dd></>}
            </dl>
          </div>
          {d.photos.some((photo) => photo.id !== d.primary_photo_id) && <div className="product-photos">
            {d.photos.filter((photo) => photo.id !== d.primary_photo_id).map((photo, index) => <div key={photo.id}>
              <Photo id={photo.id} size={80} type={shownType(d)} />
              {editable && <button className="btn btn-ghost btn-sm" disabled={photoCmd.busy} aria-label={`Usar foto ${index + 2} como capa`} onClick={async () => {
                if (await photoCmd.run('PATCH', `/api/v1/catalog/products/${d.id}`, { expected_version: d.version, photo_attachment_id: photo.id }, { success: 'Foto de capa atualizada.' })) p.reload();
              }}>Usar como capa</button>}
            </div>)}
          </div>}
          {editable && <PhotoUpload productId={d.id} onDone={p.reload} />}
          {Object.keys(specs).length > 0 && <details className="more product-details product-details-read">
            <summary><Icon name="chevron" /> Ficha técnica</summary>
            <dl className="product-details-grid">
              {technicalFields.map((key) => {
                const value = specs[key];
                if (value === undefined) return null;
                const [label, unit] = TECHNICAL_FIELDS[key];
                return <div key={key} className={key === 'description' ? 'product-description' : undefined}>
                  <dt>{label}</dt>
                  <dd>{typeof value === 'number' ? `${formatMeasure.format(value)} ${unit}` : value}</dd>
                </div>;
              })}
            </dl>
          </details>}
        </section>
        {d.units && (
          <section className="card">
            <div className="card-head"><h2>Unidades em loja</h2></div>
            {d.units.length === 0 ? <p className="muted">Nenhuma bike em loja.</p> : (
              <div className="table-wrap" style={{ border: 0 }}><table className="table">
                <thead><tr><th>Código</th><th>Série / chassi</th><th>Situação</th>{'acquisition_cost_cents' in (d.units[0] ?? {}) && <th className="num">Custo</th>}<th /></tr></thead>
                <tbody>{d.units.map((u) => (
                  <tr key={u.id}>
                    <td className="mono">{u.internal_code}</td>
                    <td className="mono">{u.serial_number ?? <span className="subtle">a preencher</span>}{u.chassis_number && ` / ${u.chassis_number}`}</td>
                    <td><Status tone={UNIT_STATE[u.state]?.[1] ?? 'neutral'}>{UNIT_STATE[u.state]?.[0] ?? u.state}</Status></td>
                    {'acquisition_cost_cents' in u && <td className="num">{u.acquisition_cost_cents ? formatCents(u.acquisition_cost_cents) : '—'}</td>}
                    <td>{manage && <button className="btn btn-sm" onClick={() => setDlg({ unit: u })}>Identificar</button>}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </section>
        )}
      </div>
      {stocked && d.movements && (
        <section className="card">
          <div className="card-head"><h2>Movimentos</h2><span className="subtle">Histórico imutável</span></div>
          {d.movements.length === 0 ? <p className="muted">Nenhum movimento.</p> : (
            <div className="table-wrap" style={{ border: 0 }}><table className="table">
              <thead><tr><th>Quando</th><th>Tipo</th><th className="num">Qtd.</th><th>Unidade</th><th>Motivo</th><th>Por</th><th className="num">Custo</th></tr></thead>
              <tbody>{d.movements.map((m) => (
                <tr key={m.id}><td className="subtle">{formatInstant(m.created_at)}</td><td>{MOVE[m.kind] ?? m.kind}</td>
                  <td className="num">{m.quantity_delta > 0 ? `+${m.quantity_delta}` : `−${-m.quantity_delta}`}</td>
                  <td className="mono">{m.unit_code ?? '—'}</td><td>{m.reason.replace(/^Saldo trazido do Olist/, 'Saldo inicial')}</td><td>{m.actor_name}</td>
                  <td className="num">{m.cost_snapshot_cents ? formatCents(m.cost_snapshot_cents) : '—'}</td></tr>))}</tbody>
            </table></div>
          )}
        </section>
      )}
      {dlg === 'receipt' && <ReceiptDialog p={d} onClose={close} />}
      {dlg === 'adjust' && <AdjustDialog p={d} onClose={close} />}
      {dlg === 'recount' && <RecountDialog p={d} onClose={close} />}
      {dlg === 'edit' && <EditProductDialog p={d} onClose={close} />}
      {dlg === 'archive' && <ArchiveDialog p={d} onClose={close} />}
      {dlg === 'restore' && <RestoreDialog p={d} onClose={close} />}
      {dlg === 'opening' && <OpeningDialog p={d} onClose={close} />}
      {dlg && typeof dlg === 'object' && <UnitDialog unit={dlg.unit} onClose={close} />}
    </>
  );
}

function StockDialog({ title, onClose, onSubmit, busy, error, children, cta }: { title: string; onClose: (r?: boolean) => void; onSubmit: () => void; busy: boolean; error: unknown; children: React.ReactNode; cta: string }) {
  const formId = useId();
  return (
    <Dialog open title={title} onClose={() => onClose(false)} footer={<div className="form-actions">
      <button type="button" className="btn" onClick={() => onClose(false)}>Cancelar</button>
      <button type="submit" form={formId} className="btn btn-primary" disabled={busy}>{busy ? 'Salvando…' : cta}</button>
    </div>}>
      <form id={formId} onSubmit={(e) => { e.preventDefault(); onSubmit(); }} noValidate style={{ display: 'grid', gap: 16 }}>
        {!!error && <div className="alert alert-danger" role="alert">{describeError(error)}</div>}
        {children}
      </form>
    </Dialog>
  );
}

function ReceiptDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const [f, setF] = useState({ qty: '1', reason: '', cost: '', doc: '', serials: '' });
  const [err, setErr] = useState<string | null>(null);
  const cmd = useCommand();
  return (
    <StockDialog title="Registrar entrada" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Registrar entrada" onSubmit={async () => {
      const qty = Number(f.qty);
      const cost = parseMoneyInput(f.cost);
      const serials = f.serials.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
      if (!qty || qty > 200) return setErr('Quantidade de 1 a 200.');
      if (cost === undefined) return setErr('Custo no formato 8.500,00.');
      if (serials.length && serials.length !== qty) return setErr(`Informe ${qty} séries ou deixe em branco.`);
      setErr(null);
      const body: Record<string, unknown> = { product_id: p.id, expected_inventory_version: p.inventory_version, quantity: qty, reason: f.reason || 'Entrada de mercadoria' };
      if (cost) body.unit_acquisition_cost_cents = cost;
      if (f.doc.trim()) body.purchase_document_reference = f.doc.trim();
      if (serials.length) body.units = serials.map((s) => ({ serial_number: s }));
      if (await cmd.run('POST', '/api/v1/inventory/receipts', body, { success: 'Entrada registrada.' })) onClose();
    }}>
      {err && <div className="alert alert-danger">{err}</div>}
      <div className="form-grid">
        <Field label="Quantidade">{(x) => <input {...x} className="input" inputMode="numeric" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/\D/g, '') })} />}</Field>
        <Field label="Custo unitário" optional help="Fica no histórico desta entrada.">{(x) => <input {...x} className="input" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />}</Field>
        <Field label="Documento de compra" optional help="Ex.: NF 1234">{(x) => <input {...x} className="input" value={f.doc} onChange={(e) => setF({ ...f, doc: e.target.value })} />}</Field>
      </div>
      <Field label="Motivo" optional>{(x) => <input {...x} className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Entrada de mercadoria" />}</Field>
      {p.type === 'BIKE' && <Field label="Números de série" optional>{(x) => <textarea {...x} className="input mono" value={f.serials} onChange={(e) => setF({ ...f, serials: e.target.value })} />}</Field>}
    </StockDialog>
  );
}

function AdjustDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const [dir, setDir] = useState<'out' | 'in'>('out');
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const [units, setUnits] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const cmd = useCommand();
  const inStock = (p.units ?? []).filter((u) => u.state === 'IN_STOCK');
  return (
    <StockDialog title="Ajuste de estoque" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Registrar ajuste" onSubmit={async () => {
      const n = p.type === 'BIKE' && dir === 'out' ? units.length : Number(qty);
      if (!n) return setErr(p.type === 'BIKE' && dir === 'out' ? 'Marque as bikes que saem.' : 'Informe a quantidade.');
      if (!reason.trim()) return setErr('Informe o motivo.');
      setErr(null);
      const body: Record<string, unknown> = { product_id: p.id, expected_inventory_version: p.inventory_version, quantity_delta: dir === 'out' ? -n : n, reason };
      if (p.type === 'BIKE' && dir === 'out') body.unit_ids = units;
      if (await cmd.run('POST', '/api/v1/inventory/adjustments', body, { success: 'Ajuste registrado.' })) onClose();
    }}>
      {err && <div className="alert alert-danger">{err}</div>}
      <div className="segmented" role="group" aria-label="Direção"><Thumb /><button type="button" aria-pressed={dir === 'out'} onClick={() => setDir('out')}>Saída / perda</button><button type="button" aria-pressed={dir === 'in'} onClick={() => setDir('in')}>Entrada sem compra</button></div>
      {p.type === 'BIKE' && dir === 'out' ? (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="label" style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>Bikes que saem</legend>
          {inStock.length === 0 && <p className="muted">Nenhuma bike disponível. Reservadas/vendidas não podem ser baixadas aqui.</p>}
          {inStock.map((u) => <label key={u.id} className="check" style={{ display: 'flex' }}><input type="checkbox" checked={units.includes(u.id)} onChange={(e) => setUnits(e.target.checked ? [...units, u.id] : units.filter((x) => x !== u.id))} /> <span className="mono">{u.internal_code}</span> {u.serial_number && <span className="subtle">{u.serial_number}</span>}</label>)}
        </fieldset>
      ) : <Field label="Quantidade">{(x) => <input {...x} className="input" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} />}</Field>}
      <Field label="Motivo">{(x) => <input {...x} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: avaria no transporte" />}</Field>
    </StockDialog>
  );
}

function RecountDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const inStore = p.units ?? [];
  const [counted, setCounted] = useState(String(p.counts.physical_on_hand ?? 0));
  const [seen, setSeen] = useState<string[]>(inStore.map((u) => u.id));
  const [reason, setReason] = useState('Inventário');
  const cmd = useCommand();
  const n = p.type === 'BIKE' ? seen.length : Number(counted);
  const diff = n - (p.counts.physical_on_hand ?? 0);
  return (
    <StockDialog title="Recontagem" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Registrar recontagem" onSubmit={async () => {
      const body: Record<string, unknown> = { product_id: p.id, expected_inventory_version: p.inventory_version, counted_quantity: n, reason };
      if (p.type === 'BIKE' && diff < 0) body.observed_unit_ids = seen;
      if (await cmd.run('POST', '/api/v1/inventory/recounts', body, { success: 'Recontagem registrada.' })) onClose();
    }}>
      <p className="muted">Informe o que foi contado fisicamente. A diferença vira um movimento compensatório; nada do histórico é apagado.</p>
      {p.type === 'BIKE' ? (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontSize: 14, fontWeight: 500, marginBottom: 4 }}>Bikes encontradas na loja</legend>
          {inStore.map((u) => <label key={u.id} className="check" style={{ display: 'flex' }}><input type="checkbox" checked={seen.includes(u.id)} onChange={(e) => setSeen(e.target.checked ? [...seen, u.id] : seen.filter((x) => x !== u.id))} /> <span className="mono">{u.internal_code}</span> <Status tone={UNIT_STATE[u.state]?.[1] ?? 'neutral'}>{UNIT_STATE[u.state]?.[0]}</Status></label>)}
          <p className="subtle">Bikes a mais que não estão na lista: registre como entrada.</p>
        </fieldset>
      ) : <Field label="Quantidade contada">{(x) => <input {...x} className="input" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} />}</Field>}
      <p><strong>Diferença: {diff > 0 ? `+${diff}` : diff}</strong></p>
      <Field label="Motivo">{(x) => <input {...x} className="input" value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    </StockDialog>
  );
}

function OpeningDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  // Sugestão pelo nome importado; quem confere confirma o tipo antes de ativar.
  const [type, setType] = useState<string>(p.type ?? (/^servi[cç]o/i.test(p.name) ? 'SERVICE' : ''));
  const service = type === 'SERVICE';
  const [count, setCount] = useState('');
  const cmd = useCommand();
  return <StockDialog title="Conferir estoque" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Confirmar e ativar" onSubmit={async () => {
    if (!type || (!service && (count === '' || Number(count) < 0 || Number(count) > 200))) return;
    const body = { expected_version: p.version, expected_inventory_version: p.inventory_version,
      type, counted_quantity: service ? 0 : Number(count), reason: service ? 'Item importado ativado como serviço' : 'Contagem física para abertura do produto importado' };
    if (await cmd.run('POST', `/api/v1/catalog/products/${p.id}/opening`, body, { success: service ? 'Serviço liberado para venda.' : 'Produto ativado com o estoque contado.' })) onClose();
  }}>
    <Field label="Tipo de produto">{(props) => <Select {...props} className="input" value={type} onChange={(e) => setType(e.target.value)} required>
      <option value="">Selecione</option><option value="BIKE">Bike</option><option value="ACCESSORY">Acessório</option><option value="SERVICE">Serviço (sem estoque)</option>
    </Select>}</Field>
    {!service && <Field label="Quantidade contada na loja" help="Informe de 0 a 200. Cada bike recebe um código individual.">{(props) => (
      <input {...props} className="input" type="number" min={0} max={200} step={1} value={count} onChange={(e) => setCount(e.target.value)} required />
    )}</Field>}
  </StockDialog>;
}

function EditProductDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const { can } = useSession();
  const [f, setF] = useState({ name: p.name, price: centsToInput(p.sale_price_cents), cost: centsToInput(p.reference_cost_cents), brand: p.brand ?? '', category: p.category ?? '', size: p.size ?? '', color: p.color ?? '', location: p.location ?? '', sku: displaySku(p.sku) });
  const [err, setErr] = useState<string | null>(null);
  const [details, setDetails] = useState<TechnicalDraft>({});
  const cmd = useCommand();
  return (
    <StockDialog title="Editar produto" onClose={onClose} busy={cmd.busy} error={fieldOf(cmd.error)?.startsWith('technical_details.') ? null : cmd.error} cta="Salvar produto" onSubmit={async () => {
      const price = parseMoneyInput(f.price); const cost = parseMoneyInput(f.cost);
      if (price === undefined || cost === undefined) return setErr('Valores no formato 12.900,00.');
      setErr(null);
      const body: Record<string, unknown> = { expected_version: p.version };
      if (f.name !== p.name) body.name = f.name;
      if (f.sku !== displaySku(p.sku)) body.sku = f.sku;
      if (price !== p.sale_price_cents) body.sale_price_cents = price;
      if (can('inventory.cost.read') && cost !== (p.reference_cost_cents ?? null)) body.reference_cost_cents = cost;
      for (const k of ['brand', 'category', 'size', 'color', 'location'] as const) if (f[k] !== (p[k] ?? '')) body[k] = f[k].trim() || null;
      const technical = technicalChanges(details, p.technical_details);
      if (Object.keys(technical).length) body.technical_details = technical;
      if (Object.keys(body).length === 1) return onClose(false);
      if (await cmd.run('PATCH', `/api/v1/catalog/products/${p.id}`, body, { success: 'Produto atualizado.' })) onClose();
    }}>
      {err && <div className="alert alert-danger">{err}</div>}
      <Field label="Nome">{(x) => <input {...x} className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
      <div className="form-grid">
        <Field label="SKU">{(x) => <input {...x} className="input mono" placeholder="Código a definir" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} />}</Field>
        <Field label="Preço de venda" optional>{(x) => <input {...x} className="input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />}</Field>
        {can('inventory.cost.read') && <Field label="Custo de referência" optional help="Não altera custo de entradas já registradas.">{(x) => <input {...x} className="input" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />}</Field>}
        {(['brand', 'category', 'size', 'color', 'location'] as const).map((k) => <Field key={k} label={{ brand: 'Marca', category: 'Categoria', size: 'Tamanho', color: 'Cor', location: 'Localização' }[k]} optional>{(x) => <input {...x} className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
      </div>
      <ProductTechnicalFields draft={details} current={p.technical_details} onChange={setDetails} error={cmd.error} />
    </StockDialog>
  );
}

function ArchiveDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const [reason, setReason] = useState('');
  const cmd = useCommand();
  return (
    <StockDialog title="Retirar do catálogo" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Retirar do catálogo" onSubmit={async () => {
      if (!reason.trim()) return;
      if (await cmd.run('POST', `/api/v1/catalog/products/${p.id}/archive`, { expected_version: p.version, reason: reason.trim() }, { success: 'Produto retirado do catálogo.' })) onClose();
    }}>
      <ul style={{ margin: '0 0 12px', paddingLeft: 18, display: 'grid', gap: 4 }}>
        <li>Deixa de aparecer na busca, na venda rápida e em novas propostas e entradas.</li>
        <li>Vendas, movimentos de estoque e o SKU <strong>{displaySku(p.sku)}</strong> ficam preservados.</li>
        {p.counts.known && (p.counts.physical_on_hand ?? 0) > 0 && <li>Ainda há <strong>{p.counts.physical_on_hand}</strong> em estoque físico. Confira antes de retirar.</li>}
        <li>Dá para restaurar depois, pela página do produto.</li>
      </ul>
      <Field label="Motivo">{(x) => <input {...x} className="input" autoFocus required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: fora de linha" />}</Field>
    </StockDialog>
  );
}

function RestoreDialog({ p, onClose }: { p: ProductDetail; onClose: (r?: boolean) => void }) {
  const cmd = useCommand();
  return (
    <StockDialog title="Restaurar ao catálogo" onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Restaurar" onSubmit={async () => {
      if (await cmd.run('POST', `/api/v1/catalog/products/${p.id}/restore`, { expected_version: p.version },
        { success: p.migration_pending ? 'Produto de volta à lista a conferir.' : 'Produto de volta ao catálogo.' })) onClose();
    }}>
      {p.migration_pending
        ? <p>O produto foi importado e o estoque dele ainda não foi conferido. Ele volta para a lista <strong>A conferir</strong>, com o mesmo SKU e histórico. A venda fica liberada depois de <strong>Conferir estoque</strong>.</p>
        : <p>O produto volta à busca, à venda rápida e às propostas, com o mesmo SKU e histórico. Confira preço e estoque antes de vender.</p>}
    </StockDialog>
  );
}

function UnitDialog({ unit, onClose }: { unit: Unit; onClose: (r?: boolean) => void }) {
  const [serial, setSerial] = useState(unit.serial_number ?? '');
  const [chassis, setChassis] = useState(unit.chassis_number ?? '');
  const cmd = useCommand();
  return (
    <StockDialog title={`Identificar ${unit.internal_code}`} onClose={onClose} busy={cmd.busy} error={cmd.error} cta="Salvar identificação" onSubmit={async () => {
      const body: Record<string, unknown> = { expected_version: unit.version };
      if (serial !== (unit.serial_number ?? '')) body.serial_number = serial.trim() || null;
      if (chassis !== (unit.chassis_number ?? '')) body.chassis_number = chassis.trim() || null;
      if (Object.keys(body).length === 1) return onClose(false);
      if (await cmd.run('PATCH', `/api/v1/inventory/units/${unit.id}/identification`, body, { success: 'Identificação salva.' })) onClose();
    }}>
      <p className="muted">Preencha apenas o que estiver gravado na bike. Não invente número para completar o campo.</p>
      <Field label="Número de série" optional>{(x) => <input {...x} className="input mono" value={serial} onChange={(e) => setSerial(e.target.value)} />}</Field>
      <Field label="Chassi" optional>{(x) => <input {...x} className="input mono" value={chassis} onChange={(e) => setChassis(e.target.value)} />}</Field>
    </StockDialog>
  );
}

function PhotoUpload({ productId, onDone }: { productId: string; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File>();
  const reg = useCommand();
  const done = useCommand();
  const [unavailable, setUnavailable] = useState(false);

  async function upload(photo: Blob) {
    const r = await reg.run<{ id: string; upload_url: string }>('POST', '/api/v1/attachments',
      { product_id: productId, content_type: 'image/webp', size_bytes: photo.size },
      { onError: (e) => { if (e instanceof HttpError && e.code === 'CAPABILITY_UNAVAILABLE') setUnavailable(true); } });
    if (!r) return false;
    const up = await fetch(r.upload_url, { method: 'PUT', headers: { 'content-type': 'image/webp' }, body: photo });
    if (!up.ok) return false;
    const c = await done.run<{ state: string }>('POST', `/api/v1/attachments/${r.id}/complete?cover=1`, undefined);
    if (c?.state !== 'READY') return false;
    toast('Foto de capa atualizada.');
    onDone();
    return true;
  }

  return <div className="photo-upload">
    {unavailable ? <p className="subtle">O armazenamento de fotos está indisponível neste ambiente.</p> :
      <label className="btn"><Icon name="upload" /> Enviar foto de capa
        <input type="file" accept="image/jpeg,image/png,image/webp" className="visually-hidden" onChange={(e) => {
          const picked = e.target.files?.[0]; e.currentTarget.value = '';
          if (picked && picked.size <= 20 * 1024 * 1024) setFile(picked);
          else if (picked) toast('Escolha uma imagem de até 20 MB.', 'error');
        }} />
      </label>}
    {file && <PhotoCrop file={file} size={960} onClose={() => setFile(undefined)} onSave={upload} />}
  </div>;
}
