import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { HttpError, api, describeError, accessToken } from '../api';
import { PageHead, useCommand } from '../components/Shell';
import { HistoryRecords } from '../components/HistoryRecords';
import { Dialog, Empty, ErrorBox, Field, Loading, Status, displaySku, formatCents, formatInstant, useLoad, Select } from '../components/ui';
import { useSession } from '../session';
import { PasswordPrompt } from './Auth';
import { ReceiptsCard } from './Cash';

import type { Invoice } from '../../adapters/providers/corvo';

type Doc = Invoice & {
  order_id: string; order_number: number; origin: string; customer_name: string; total_cents: string; model: string;
  provider: 'live' | 'test' | null; protocol: string | null; created_at: string;
  validation: { ok: boolean; issues: Array<{ field: string; reason: string }> } | null; review_state: string; approved_by_name: string | null;
  approved_at: string | null; approval_current: boolean; official_status: string; access_key: string | null; number: string | null; series: string | null;
};
const REVIEW: Record<string, [string, 'ok' | 'warn' | 'info' | 'danger' | 'neutral']> = {
  DRAFT: ['Rascunho', 'info'], INVALID: ['Com pendências', 'danger'], READY_FOR_REVIEW: ['Pronta para revisão', 'warn'],
  APPROVED: ['Aprovada internamente', 'ok'], EXTERNAL_EVIDENCE: ['Evidência externa', 'neutral'],
};
const OFFICIAL: Record<string, string> = { NOT_SENT: 'Não enviada', AUTHORIZED: 'Autorizada', CANCELLED: 'Cancelada', UNKNOWN: 'Desconhecido' };
const ISSUE: Record<string, string> = {
  'recipient.name': 'Nome do destinatário', 'recipient.person_type': 'Tipo de pessoa do destinatário', 'recipient.cpf': 'CPF do destinatário',
  'recipient.cnpj': 'CNPJ do destinatário', 'recipient.address': 'Endereço completo do destinatário (NF-e)', totals: 'Totais não batem com o pedido',
  issuer: 'Dados do emitente (Configurações → Operação da loja)',
};
const issueLabel = (f: string) => ISSUE[f] ?? f.replace(/^items\[(\d+)\]\.(ncm|cfop)$/, (_, i, k) => `Item ${Number(i) + 1}: ${k.toUpperCase()}`);

const REMOTE: Record<string,string> = {
  reserved: 'Envio sem confirmação', queued: 'Na fila', processing: 'Processando', retry_pending: 'Aguardando nova tentativa',
  correcting: 'Em correção', rejected: 'Rejeitada', denied: 'Denegada', reconciliation_required: 'Em conferência', manual_review: 'Conferir no emissor',
  authorized: 'Autorizada', cancelled: 'Cancelada', cancelling: 'Cancelamento solicitado', discarded: 'Descartada',
};
function situation(d: Doc) {
  if (d.order_cancelled && !d.dispatch && !d.access_key) return 'Venda cancelada';
  return d.dispatch ? (d.dispatch.mode === 'test' ? 'Teste · ' : '') + (REMOTE[d.dispatch.status] ?? 'Conferir no emissor') : OFFICIAL[d.official_status];
}

export function FiscalListPage() {
  const [input,setInput] = useState('');
  const [q,setQ] = useState('');
  const [state,setState] = useState('');
  const [offset,setOffset] = useState(0);
  const params = new URLSearchParams({ q, offset: String(offset), limit: '51' });
  if (state) params.set(REVIEW[state] ? 'review_state' : 'official_status',state);
  const list = useLoad(() => api.get<Doc[]>('/api/v1/fiscal-documents?' + params), [q,state,offset]);
  return (
    <>
      <PageHead title="Notas fiscais" subtitle="Cada venda confirmada gera um rascunho. A aprovação e o envio são manuais." />
      <form className="card form-grid" onSubmit={e=>{e.preventDefault(); setQ(input.trim()); setOffset(0);}}>
        <Field label="Buscar nota">{p=><input {...p} className="input" type="search" placeholder="Cliente, pedido, número ou chave" value={input} onChange={e=>setInput(e.target.value)} />}</Field>
        <Field label="Situação">{p=><Select {...p} className="input" value={state} onChange={e=>{setState(e.target.value);setOffset(0);}}>
          <option value="">Todas</option>
          {Object.entries(REVIEW).map(([k,v])=><option value={k} key={k}>{v[0]}</option>)}
          <option value="AUTHORIZED">Autorizada</option><option value="UNKNOWN">Envio em acompanhamento</option><option value="CANCELLED">Cancelada</option>
        </Select>}</Field>
        <button className="btn" style={{alignSelf:'end',justifySelf:'start'}}>Buscar</button>
      </form>
      {list.loading ? <Loading /> : list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data?.length ? <Empty title="Nenhuma nota encontrada." /> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Documento</th><th className="num">Total</th><th>Revisão</th><th>Emissão</th></tr></thead>
          <tbody>{list.data.slice(0,50).map(d => (
            <tr key={d.id}>
              <td><Link className="row-link" to={`/app/notas/${d.id}`}>Pedido #{d.order_number}</Link><div className="subtle">{formatInstant(d.created_at)}</div></td>
              <td>{d.customer_name}</td><td>{d.model==='55'?'NF-e':'NFC-e'} {d.number && [d.series,d.number].filter(Boolean).join('/')}</td>
              <td className="num">{formatCents(d.total_cents)}</td>
              <td><Status tone={REVIEW[d.review_state]?.[1] ?? 'neutral'}>{REVIEW[d.review_state]?.[0]}</Status></td>
              <td>{situation(d)}</td></tr>))}</tbody>
        </table></div>
      )}
      {(offset > 0 || (list.data?.length ?? 0)>50) && <div className="form-actions">
        <button className="btn" disabled={!offset || list.loading} onClick={()=>setOffset(offset-50)}>Anterior</button>
        <span>Página {offset/50+1}</span>
        <button className="btn" disabled={list.loading || (list.data?.length ?? 0)<=50} onClick={()=>setOffset(offset+50)}>Próxima</button>
      </div>}
      <HistoryRecords kind="INVOICE" />
      <HistoryRecords kind="PURCHASE_INVOICE" />
    </>
  );
}

export function FiscalDocumentPage() {
  const { id } = useParams();
  const { session } = useSession();
  const owner = session?.profile === 'OWNER';
  const doc = useLoad(() => api.get<Doc>(`/api/v1/fiscal-documents/${id}`), [id]);
  const cmd = useCommand();
  const [r, setR] = useState<Record<string, string>>({});
  const [items, setItems] = useState<Record<number, { ncm: string; cfop: string }>>({});
  const [info, setInfo] = useState('');
  const [ev, setEv] = useState({ key: '', series: '', number: '', protocol: '' });
  const [mfa, setMfa] = useState<'approvals'|'submit'|'cancel'|null>(null);
  const [confirm, setConfirm] = useState<'approvals'|'submit'|'cancel'|null>(null);
  const [reason,setReason] = useState('');
  const [dirty,setDirty] = useState(false);
  const [downloading,setDownloading] = useState(false);
  useEffect(() => {
    const s = doc.data?.snapshot;
    if (!s) return;
    setConfirm(null);
    setMfa(null);
    const a = s.recipient.address ?? {};
    setDirty(false);
    setR({ name:s.recipient.name ?? '', city_code:s.recipient.city_code ?? '', state_registration:s.recipient.state_registration ?? '',
      ie_indicator:s.recipient.ie_indicator ?? '', card_type:s.card_type ?? '', model: s.model, person_type: s.recipient.person_type ?? '', cpf: s.recipient.cpf ?? '', cnpj: s.recipient.cnpj ?? '', street: a.street ?? '', number: a.number ?? '',
      complement: a.complement ?? '', district: a.district ?? '', city: a.city ?? '', state: a.state ?? '', postal_code: a.postal_code ?? '' });
    setItems(Object.fromEntries(s.items.map((i) => [i.position, { ncm: i.ncm ?? '', cfop: i.cfop ?? '' }])));
    setInfo(s.additional_info ?? '');
  }, [doc.data?.id,doc.data?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (doc.loading && !doc.data || doc.data && doc.data.id !== id) return <Loading rows={5} />;
  if (doc.error || !doc.data) return <ErrorBox error={doc.error ?? ''} onRetry={doc.reload} />;
  const d = doc.data;
  const s = d.snapshot;
  const editable = !d.order_cancelled && d.official_status === 'NOT_SENT' && d.origin === 'APP_CREATED';
  const busy = cmd.busy || doc.loading;
  const correcting = d.dispatch?.status === 'correcting';
  const unsupported = (r.model || s.model)==='65' && !!s.issuer?.state && s.issuer.state!=='SP';
  async function saveDraft() {
    const body = { expected_version: d.version, model: r.model || s.model,
      ...(r.card_type && {card_type:r.card_type}),
      recipient: { name:r.name, city_code:r.city_code || null, state_registration:r.ie_indicator==='1'?r.state_registration || null:null,
        ...(r.ie_indicator && {ie_indicator:r.ie_indicator}), ...(r.person_type ? { person_type: r.person_type } : {}), cpf: r.person_type==='PF'?r.cpf || null:null, cnpj: r.person_type==='PJ'?r.cnpj || null:null,
        address: { street: r.street, number: r.number, complement: r.complement, district: r.district, city: r.city, state: r.state, postal_code: r.postal_code } },
      items: Object.entries(items).map(([pos, v]) => ({ position: Number(pos), ncm: v.ncm || null, cfop: v.cfop || null })), additional_info: info || null };
    if (await cmd.run('PATCH', `/api/v1/fiscal-documents/${d.id}/draft`, body, { success: 'Rascunho salvo. Valide novamente.' })) doc.reload();
  }
  async function act(action: 'approvals'|'submit'|'cancel'|'refresh') {
    setConfirm(null);
    const ok = await cmd.run('POST', `/api/v1/fiscal-documents/${d.id}/${action}`, { expected_version:d.version, snapshot_hash:d.snapshot_hash, ...(action==='cancel'&&{justification:reason.trim()}) },
      { success:action==='approvals'?'Revisão aprovada. A nota ainda não foi enviada.':undefined, quiet:true,
        onError:e=>{ if(action!=='refresh' && e instanceof HttpError && e.code==='MFA_RECENCY_REQUIRED') setMfa(action); } });
    if (ok || action==='submit' || action==='cancel') doc.reload();
  }
  async function download(format: 'xml'|'pdf') {
    setDownloading(true);
    cmd.setError(null);
    try {
      const res = await fetch('/api/v1/fiscal-documents/'+d.id+'/'+format,{headers:{Authorization:'Bearer '+await accessToken()}});
      if(!res.ok) throw Error();
      const a = document.createElement('a');
      a.href=URL.createObjectURL(await res.blob());
      a.download=(d.dispatch?.mode==='test'?'teste-':'')+'nota-'+d.order_number+'.'+format;
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    } catch { cmd.setError(new HttpError(503,'DEPENDENCY_UNAVAILABLE','Arquivo indisponível. Atualize a situação e tente de novo.')); }
    finally {setDownloading(false);}
  }
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setDirty(true);
    setR({ ...r, ...(k==='person_type' && {ie_indicator:'',state_registration:''}), [k]:e.target.value });
  };
  return (
    <>
      <PageHead title={`Nota do pedido #${d.order_number}`} subtitle={`Revisão ${d.revision} · modelo ${s.model === '55' ? 'NF-e' : 'NFC-e'} · ${s.nature}`}>
        <Status tone={REVIEW[d.review_state]?.[1] ?? 'neutral'}>{REVIEW[d.review_state]?.[0]}</Status>
        <Status tone={d.official_status === 'AUTHORIZED' ? 'ok' : 'neutral'}>{situation(d)}</Status>
        <Link className="btn" to={`/app/vendas/${d.order_id}`}>Pedido</Link>
      </PageHead>
      {d.order_cancelled && <div className="alert alert-warn">Venda cancelada. A nota está disponível para consulta.</div>}
      {editable && unsupported && <div className="alert alert-warn">O Corvo ainda não transmite NFC-e em {s.issuer.state}. Use o emissor da loja e registre a chave da nota autorizada.</div>}
      {editable && !unsupported && !d.provider && <div className="alert alert-warn"><strong>Emissão no sistema fiscal da loja</strong>A aprovação fica registrada aqui. O envio pelo Ninebike ainda está desativado.</div>}
      {d.provider==='test' && <div className="alert alert-warn">Homologação · documentos sem valor fiscal</div>}
      {d.validation && !d.validation.ok && <div className="alert alert-danger" role="alert"><strong>Pendências para validar</strong>
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.validation.issues.map((i, k) => <li key={k}>{issueLabel(i.field)}</li>)}</ul></div>}
      {d.approved_at && <div className={`alert ${d.approval_current ? '' : 'alert-warn'}`}>{d.approval_current
        ? <>Aprovada por <strong>{d.approved_by_name}</strong> em {formatInstant(d.approved_at)} sobre esta revisão.</>
        : <>A aprovação anterior foi invalidada porque o rascunho mudou. Valide e aprove de novo.</>}</div>}

      <section className="card">
        <div className="card-head"><h2>1. Emitente</h2></div>
        {s.issuer?.cnpj ? <p>{s.issuer.legal_name} · CNPJ {s.issuer.cnpj} · {s.issuer.state} · {s.issuer.tax_regime}</p> : <p className="muted">Não configurado. {owner && <Link to="/app/configuracoes?secao=loja">Configurar</Link>}</p>}
        {editable && <div className="form-grid" style={{ marginTop: 12 }}>
          <Field label="Modelo fiscal">{(p) => <Select {...p} disabled={correcting} className="input" value={r.model || s.model} onChange={set('model')}>
            <option value="55">NF-e (modelo 55)</option><option value="65">NFC-e (modelo 65)</option>
          </Select>}</Field>
        </div>}
      </section>
      <section className="card">
        <div className="card-head"><h2>2. Destinatário</h2></div>
        {s.recipient.email && <p>{s.recipient.email}</p>}
        <div className="form-grid">
          <Field label="Nome ou razão social">{p=><input {...p} className="input" value={r.name ?? ''} onChange={set('name')} disabled={!editable} />}</Field>
          <Field label="Tipo">{(p) => <Select {...p} className="input" value={r.person_type ?? ''} onChange={set('person_type')} disabled={!editable}><option value="">—</option><option value="PF">Pessoa física</option><option value="PJ">Pessoa jurídica</option></Select>}</Field>
          {r.person_type !== 'PJ'
            ? <Field label="CPF">{(p) => <input {...p} className="input" value={r.cpf ?? ''} onChange={set('cpf')} disabled={!editable} />}</Field>
            : <Field label="CNPJ">{(p) => <input {...p} className="input" value={r.cnpj ?? ''} onChange={set('cnpj')} disabled={!editable} />}</Field>}
          {(r.model||s.model)==='55' && <>
            <Field label="Código IBGE da cidade">{p=><input {...p} className="input" maxLength={7} inputMode="numeric" value={r.city_code??''} onChange={set('city_code')} disabled={!editable}/>}</Field>
            <Field label="Contribuinte de ICMS">{p=><Select {...p} className="input" value={r.ie_indicator??''} onChange={set('ie_indicator')} disabled={!editable}>
              <option disabled value="">Selecione</option><option value="9">Não contribuinte</option><option value="1">Contribuinte</option><option value="2">Isento</option>
            </Select>}</Field>
            {r.ie_indicator==='1' && <Field label="Inscrição estadual">{p=><input {...p} className="input" value={r.state_registration??''} onChange={set('state_registration')} disabled={!editable} />}</Field>}
          </>}
          <Field label="CEP">{(p) => <input {...p} className="input" value={r.postal_code ?? ''} onChange={set('postal_code')} disabled={!editable} />}</Field>
          <Field label="Rua">{(p) => <input {...p} className="input" value={r.street ?? ''} onChange={set('street')} disabled={!editable} />}</Field>
          <Field label="Número">{(p) => <input {...p} className="input" value={r.number ?? ''} onChange={set('number')} disabled={!editable} />}</Field>
          <Field label="Complemento" optional>{(p) => <input {...p} className="input" value={r.complement ?? ''} onChange={set('complement')} disabled={!editable} />}</Field>
          <Field label="Bairro">{(p) => <input {...p} className="input" value={r.district ?? ''} onChange={set('district')} disabled={!editable} />}</Field>
          <Field label="Cidade">{(p) => <input {...p} className="input" value={r.city ?? ''} onChange={set('city')} disabled={!editable} />}</Field>
          <Field label="UF">{(p) => <input {...p} className="input" maxLength={2} value={r.state ?? ''} onChange={set('state')} disabled={!editable} />}</Field>
        </div>
      </section>
      <section className="card">
        <div className="card-head"><h2>3. Itens</h2><span className="subtle">NCM e CFOP vêm do responsável fiscal; o sistema não adivinha.</span></div>
        <div className="table-wrap" style={{ border: 0 }}><table className="table">
          <thead><tr><th>Item</th><th>NCM</th><th>CFOP</th><th className="num">Qtd.</th><th className="num">Total</th></tr></thead>
          <tbody>{s.items.map((i) => (
            <tr key={i.position}><td>{i.description}<div className="subtle">{displaySku(i.sku)}{i.serial_number ? ` · série ${i.serial_number}` : ''}</div></td>
              <td><input aria-label={`NCM do item ${i.position + 1}`} className="input mono" style={{ width: 130 }} value={items[i.position]?.ncm ?? ''} disabled={!editable}
                onChange={(e) => { setDirty(true); setItems({ ...items, [i.position]: { ...items[i.position], ncm: e.target.value } }); }} /></td>
              <td><input aria-label={`CFOP do item ${i.position + 1}`} className="input mono" style={{ width: 90 }} value={items[i.position]?.cfop ?? ''} disabled={!editable}
                onChange={(e) => { setDirty(true); setItems({ ...items, [i.position]: { ...items[i.position], cfop: e.target.value } }); }} /></td>
              <td className="num">{i.quantity}</td><td className="num">{formatCents(i.total_cents)}</td></tr>))}
            {s.freight_cents !== '0' && <tr><td colSpan={4}>Frete</td><td className="num">{formatCents(s.freight_cents)}</td></tr>}
            <tr><td colSpan={4}><strong>Total da nota</strong></td><td className="num"><strong>{formatCents(s.total_cents)}</strong></td></tr></tbody>
        </table></div>
        <p className="subtle" style={{ marginTop: 8 }}>Tributos: o cálculo depende do perfil fiscal homologado com o contador e não é feito nesta etapa.</p>
      </section>
      <section className="card">
        <div className="card-head"><h2>4. Condições do pedido</h2></div>
        <p style={{ marginBottom: 12 }}>{s.payment?.map((p) => `${p.mode} ${formatCents(p.principal_cents)}`).join(' · ') ?? '—'}</p>
        {s.payment?.some(p=>p.mode==='CARD') && <Field label="Tipo do cartão">{p=><Select {...p} className="input" value={r.card_type??''} onChange={set('card_type')} disabled={!editable}>
          <option disabled value="">Selecione</option><option value="03">Crédito</option><option value="04">Débito</option>
        </Select>}</Field>}
        <Field label="Informações complementares"  optional>{(p) => <textarea {...p} className="input" value={info} onChange={(e) => {setDirty(true); setInfo(e.target.value);}} disabled={!editable} />}</Field>
      </section>
      <ReceiptsCard orderId={d.order_id} readOnly />

      {editable && (
        <div className="form-actions">
          {dirty && <span className="muted">Salve as alterações para revisar a nota.</span>}
          <button className="btn" disabled={busy} onClick={() => void saveDraft()}>Salvar rascunho</button>
          {(d.review_state === 'DRAFT' || d.review_state === 'INVALID') && <button className="btn btn-primary" disabled={busy || dirty}
            onClick={async () => { if (await cmd.run('POST', `/api/v1/fiscal-documents/${d.id}/validations`, { expected_version: d.version })) doc.reload(); }}>Validar</button>}
          {d.review_state === 'READY_FOR_REVIEW' && <button className="btn btn-primary" disabled={busy || dirty} onClick={() => setConfirm('approvals')}>Aprovar esta revisão</button>}
        </div>
      )}
      {cmd.error != null && !mfa && <div className="alert alert-danger" role="alert">{describeError(cmd.error)}</div>}
      {editable && !unsupported && d.approval_current && d.provider && <div className="form-actions">
        <button className="btn btn-primary" disabled={busy || dirty} onClick={()=>setConfirm('submit')}>{d.provider==='test'?'Enviar para homologação':correcting?'Reenviar correção':'Enviar para emissão'}</button>
      </div>}
      {d.dispatch && <section className="card">
        <div className="card-head"><h2>{situation(d)}</h2></div>
        {d.dispatch.error && <p role="alert">{d.dispatch.error}</p>}
        {!d.dispatch.id && <p>Confira o envio no emissor antes de continuar. Use Atualizar situação para procurar a nota sem reenviar.</p>}
        {d.dispatch.status==='rejected' && <p>Corrija o documento e aprove a nova revisão para reenviar com o mesmo número.</p>}
        {correcting && <p>O número e o modelo da nota serão mantidos. Confira os dados antes de reenviar.</p>}
        <div className="form-actions">
          {d.dispatch.status==='rejected' && <button className="btn btn-primary" disabled={busy} onClick={async ()=>{
            if (await cmd.run('POST', '/api/v1/fiscal-documents/'+d.id+'/correction', {expected_version:d.version})) doc.reload();
          }}>Corrigir nota rejeitada</button>}
          {!correcting && d.provider===d.dispatch.mode && d.official_status!=='CANCELLED' && <button className="btn" disabled={busy} onClick={()=>void act('refresh')}>Atualizar situação</button>}
          {owner && d.dispatch.status==='authorized' && d.provider===d.dispatch.mode && <button className="btn" disabled={busy} onClick={()=>{setReason('');setConfirm('cancel');}}>Cancelar nota</button>}
          {d.dispatch.files && d.dispatch.status==='authorized' && <>{(['pdf','xml'] as const).map(fmt=>
            <button key={fmt} className="btn" disabled={downloading} onClick={()=>void download(fmt)}>Baixar {fmt==='pdf'?'DANFE':'XML'}</button>)}</>}
        </div>
      </section>}
      <Dialog open={!!confirm} onClose={()=>setConfirm(null)} title={confirm==='cancel'?'Solicitar cancelamento da nota':confirm==='submit'?'Confirmar envio':'Aprovar revisão'}
        footer={<><button className="btn" onClick={()=>setConfirm(null)}>Voltar</button><button className="btn btn-primary" disabled={busy || dirty || (confirm==='cancel' && reason.trim().length<15)} onClick={()=>confirm && void act(confirm)}>
          {confirm==='cancel'?'Solicitar cancelamento':confirm==='submit'?'Confirmar envio':'Confirmar aprovação'}</button></>}>
        <p>Pedido #{d.order_number} · {s.recipient.name} · {formatCents(s.total_cents)} · revisão {d.revision}</p>
        {confirm==='cancel' && <Field label="Justificativa (mínimo de 15 caracteres)">{p=><textarea {...p} className="input" value={reason} maxLength={255} onChange={e=>setReason(e.target.value)}/>}</Field>}
        <p>{confirm==='cancel'?'O cancelamento fiscal não estorna o pagamento nem devolve produtos ao estoque. Atualize a situação após solicitar.':confirm==='submit'?(d.provider==='test'?'Enviar para homologação, sem valor fiscal.':'O emissor vai solicitar a autorização desta nota à SEFAZ.'):'A aprovação registra seu nome e horário. O envio continua manual.'}</p>
      </Dialog>
      {owner && editable && !correcting && (
        <section className="card">
          <div className="card-head"><h2>Nota emitida no emissor atual</h2></div>
          <p className="muted" style={{ marginBottom: 12 }}>Depois de autorizada fora do Ninebike, registre a chave para vincular ao pedido. Isso não emite nem reemite nada.</p>
          <div className="form-grid">
            <Field label="Chave de acesso (44 dígitos)">{(p) => <input {...p} className="input mono" value={ev.key} onChange={(e) => setEv({ ...ev, key: e.target.value })} />}</Field>
            <Field label="Série" optional>{(p) => <input {...p} className="input" value={ev.series} onChange={(e) => setEv({ ...ev, series: e.target.value })} />}</Field>
            <Field label="Número" optional>{(p) => <input {...p} className="input" value={ev.number} onChange={(e) => setEv({ ...ev, number: e.target.value })} />}</Field>
            <Field label="Protocolo" optional>{(p) => <input {...p} className="input" value={ev.protocol} onChange={(e) => setEv({ ...ev, protocol: e.target.value })} />}</Field>
          </div>
          <div className="form-actions" style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={busy || dirty || !ev.key.trim()} onClick={async () => {
            const body: Record<string, unknown> = { expected_version: d.version, access_key: ev.key };
            for (const k of ['series', 'number', 'protocol'] as const) if (ev[k].trim()) body[k] = ev[k].trim();
            if (await cmd.run('POST', `/api/v1/fiscal-documents/${d.id}/external-evidence`, body, { success: 'Nota vinculada ao pedido.' })) doc.reload();
          }}>Registrar nota autorizada</button></div>
        </section>
      )}
      {d.access_key && <section className="card"><div className="card-head"><h2>Chave de acesso</h2></div><p className="mono">{d.access_key}</p>{d.protocol && <p>Protocolo {d.protocol}</p>}
        <p className="subtle">{d.series ? `Série ${d.series} · ` : ''}{d.number ? `Nº ${d.number}` : ''}</p></section>}
      <PasswordPrompt open={!!mfa} onCancel={() => setMfa(null)} onDone={() => { setMfa(null); if(mfa) void act(mfa); }} />
    </>
  );
}

export function FiscalSettingsCard() {
  const cfg = useLoad(() => api.get<{ provider?:string; mode: string; issuer: Record<string, string>; version: number }>('/api/v1/admin/fiscal-configurations'), []);
  const [f, setF] = useState({ legal_name: '', cnpj: '', state_registration: '', state: '', tax_regime: '' });
  const cmd = useCommand();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (cfg.data?.issuer?.cnpj) setF({ ...f, ...cfg.data.issuer }); }, [cfg.data?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cfg.data) return null;
  const save = async () => {
    const issuer: Record<string, string> = { legal_name: f.legal_name, cnpj: f.cnpj, state: f.state, tax_regime: f.tax_regime };
    if (f.state_registration?.trim()) issuer.state_registration = f.state_registration.trim();
    // Trocar o emitente pede a senha de novo; confirmada, o salvamento segue sozinho.
    if (await cmd.run('PATCH', '/api/v1/admin/fiscal-configurations', { expected_version: cfg.data!.version, issuer }, { success: 'Emitente salvo.', quiet: true,
      onError: (e) => setConfirming(e instanceof HttpError && e.code === 'MFA_RECENCY_REQUIRED') })) cfg.reload();
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Fiscal · emitente</h2><Status tone={cfg.data.provider==='live'?'ok':'warn'}>{cfg.data.provider==='live'?'Corvo · produção':cfg.data.provider==='test'?'Corvo · homologação':'Envio desativado'}</Status></div>
      <div className="form-grid">
        <Field label="Razão social">{(p) => <input {...p} className="input" value={f.legal_name} onChange={(e) => setF({ ...f, legal_name: e.target.value })} />}</Field>
        <Field label="CNPJ">{(p) => <input {...p} className="input" value={f.cnpj} onChange={(e) => setF({ ...f, cnpj: e.target.value })} />}</Field>
        <Field label="Inscrição estadual" optional>{(p) => <input {...p} className="input" value={f.state_registration ?? ''} onChange={(e) => setF({ ...f, state_registration: e.target.value })} />}</Field>
        <Field label="UF">{(p) => <input {...p} className="input" maxLength={2} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} />}</Field>
        <Field label="Regime">{(p) => <Select {...p} className="input" value={f.tax_regime} onChange={(e) => setF({ ...f, tax_regime: e.target.value })}>
          <option value="" disabled>Selecione o regime</option><option value="SIMPLES_NACIONAL">Simples Nacional</option><option value="LUCRO_PRESUMIDO">Lucro Presumido</option><option value="LUCRO_REAL">Lucro Real</option></Select>}</Field>
      </div>
      {f.state.trim().length===2 && f.state.toUpperCase()!=='SP' && <p className="muted" style={{ marginTop: 12 }}>A NFC-e pelo Corvo está disponível somente em São Paulo. Continue usando o emissor atual para esse modelo.</p>}
      {cmd.error != null && !confirming && <div className="alert alert-danger" role="alert" style={{ marginTop: 12 }}>{describeError(cmd.error)}</div>}
      <div className="form-actions" style={{ marginTop: 12 }}><button className="btn btn-primary" disabled={cmd.busy || !f.tax_regime} onClick={() => void save()}>Salvar emitente</button></div>
      <PasswordPrompt open={confirming} onCancel={() => { setConfirming(false); cmd.setError(null); }} onDone={() => { setConfirming(false); void save(); }} />
    </section>
  );
}
