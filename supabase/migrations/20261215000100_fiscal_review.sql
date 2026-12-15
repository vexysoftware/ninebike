-- Apenas a aprovação da revisão é aberta à operação da loja. A configuração permanece restrita.
alter table fiscal.fiscal_documents add column dispatch jsonb;
create unique index fiscal_provider_id on fiscal.fiscal_documents ((dispatch->>'id')) where dispatch->>'id' is not null;

create or replace function api.fiscal_document_approve(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; d fiscal.fiscal_documents; v_order_state text; v_role text;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  if coalesce((p_ctx->>'mfa_recent')::boolean, false) is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  select * into d from fiscal.fiscal_documents where id = p_id for update;
  if not found or not fiscal.can_see(v_actor,v_role,d) then perform api.fail('NOT_FOUND'); end if;
  if d.version is distinct from (p->>'expected_version')::int or d.snapshot_hash is distinct from p->>'snapshot_hash' then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'snapshot_changed')); end if;
  if d.official_status <> 'NOT_SENT' or d.origin <> 'APP_CREATED' or d.review_state <> 'READY_FOR_REVIEW' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_ready_for_review')); end if;
  if d.business_snapshot->'issuer' is distinct from (select issuer from fiscal.settings) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason','issuer_changed'));
  end if;
  select commercial_state into v_order_state from sales.orders where id = d.order_id for update;
  if v_order_state = 'CANCELLED' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'order_cancelled')); end if;
  update fiscal.fiscal_documents set review_state = 'APPROVED', approved_by = v_actor, approved_at = now(), approved_hash = d.snapshot_hash,
    approval_session = p_ctx->>'request_id', version = version + 1, updated_at = now() where id = p_id;
  perform fiscal.sync_order(d.order_id);
  perform audit.record(p_ctx, 'fiscal.approved', 'fiscal_document', p_id, jsonb_build_object('hash', d.snapshot_hash, 'revision', d.revision));
  return jsonb_build_object('id', p_id, 'version', d.version + 1);
end $$;

create or replace function fiscal.doc_json(d fiscal.fiscal_documents) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'order_id', d.order_id,
    'order_number', (select display_number from sales.orders where id = d.order_id), 'origin', d.origin, 'model', d.model,
    'revision', d.revision, 'snapshot', d.business_snapshot, 'snapshot_hash', d.snapshot_hash, 'validation', d.validation_report,
    'review_state', d.review_state, 'approved_by_name', (select name from identity.profiles where id = d.approved_by),
    'approved_at', d.approved_at, 'approval_current', d.review_state = 'APPROVED' and d.approved_hash = d.snapshot_hash,
    'official_status', d.official_status, 'access_key', d.access_key, 'series', d.series, 'number', d.number,
    'protocol', d.protocol, 'authorized_at', d.authorized_at, 'version', d.version, 'created_at', d.created_at,
    'customer_name', d.business_snapshot#>>'{recipient,name}', 'total_cents', d.business_snapshot->>'total_cents',
    'order_cancelled', (select commercial_state = 'CANCELLED' from sales.orders where id = d.order_id),
    'dispatch', d.dispatch)
$$;

create or replace function api.fiscal_document_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
begin
  return coalesce((select jsonb_agg(fiscal.doc_json(d) - 'snapshot' order by d.created_at desc,d.id desc) from (
    select * from fiscal.fiscal_documents d where fiscal.can_see(p_actor, v_role, d)
      and (p->>'review_state' is null or d.review_state = p->>'review_state')
      and (p->>'official_status' is null or d.official_status = p->>'official_status')
      and (nullif(p->>'q','') is null or
        strpos(lower(d.business_snapshot#>>'{recipient,name}'), lower(p->>'q')) > 0 or
        d.access_key = p->>'q' or d.number = p->>'q' or
        exists(select 1 from sales.orders o where o.id=d.order_id and o.display_number::text = p->>'q'))
    order by d.created_at desc, d.id desc limit least(coalesce((p->>'limit')::int,200),200)
    offset coalesce((p->>'offset')::int,0)) d), '[]'::jsonb);
end $$;

create or replace function api.fiscal_document_update(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        d fiscal.fiscal_documents; s jsonb; it jsonb; v_model text;
begin
  select * into d from fiscal.fiscal_documents where id = p_id for update;
  if not found or not fiscal.can_see(v_actor, v_role, d) then perform api.fail('NOT_FOUND'); end if;
  if d.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if d.official_status <> 'NOT_SENT' or d.origin <> 'APP_CREATED' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'document_locked')); end if;
  v_model := coalesce(p->>'model', d.model);
  s := jsonb_set(d.business_snapshot, '{model}', to_jsonb(v_model));
  if p ? 'card_type' then s := jsonb_set(s, '{card_type}', p->'card_type'); end if;
  if p ? 'recipient' then s := jsonb_set(s, '{recipient}', (s->'recipient') || (p->'recipient')); end if;
  if p ? 'additional_info' then s := jsonb_set(s, '{additional_info}', coalesce(p->'additional_info', 'null'::jsonb)); end if;
  if p ? 'items' then
    for it in select * from jsonb_array_elements(p->'items') loop
      if (it->>'position')::int >= jsonb_array_length(s->'items') then perform api.fail('VALIDATION_FAILED'); end if;
      s := jsonb_set(s, array['items', it->>'position'], (s->'items'->((it->>'position')::int)) || (it - 'position'));
    end loop;
  end if;
  s := jsonb_set(s, '{issuer}', (select issuer from fiscal.settings));
  update fiscal.fiscal_documents set model = v_model, business_snapshot = s, snapshot_hash = fiscal.hash(s), revision = revision + 1,
    review_state = 'DRAFT', validation_report = null, version = version + 1, updated_at = now()
   where id = p_id;
  perform fiscal.sync_order(d.order_id);
  perform audit.record(p_ctx, 'fiscal.draft_updated', 'fiscal_document', p_id,
    jsonb_build_object('revision', d.revision + 1, 'approval_invalidated', d.review_state = 'APPROVED'));
  return jsonb_build_object('id', p_id, 'version', d.version + 1);
end $$;


-- Uma reserva durável antes da chamada externa impede edição ou envio de outra revisão após timeout.
create function api.fiscal_dispatch(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  role_name text := identity.require_actor(actor,'crm.write');
  d fiscal.fiscal_documents;
  sale sales.orders;
  action text := p->>'action';
  state text := p->>'status';
  official text;
  result jsonb;
begin
  select * into d from fiscal.fiscal_documents where id=p_id for update;
  if not found or not fiscal.can_see(actor,role_name,d) then perform api.fail('NOT_FOUND'); end if;
  if d.version is distinct from (p->>'expected_version')::int or d.snapshot_hash is distinct from p->>'snapshot_hash'
    then perform api.fail('VERSION_CONFLICT'); end if;
  if d.review_state <> 'APPROVED' or d.approved_hash is distinct from d.snapshot_hash or d.approved_by is null
    or d.origin <> 'APP_CREATED' then perform api.fail('VALIDATION_FAILED', '{"reason":"approval_required"}'); end if;
  select * into sale from sales.orders where id=d.order_id for update;
  if not found or sale.commercial_state <> 'CONFIRMED' then perform api.fail('VALIDATION_FAILED','{"reason":"order_cancelled"}'); end if;
  if action='reserve' then
    if (p_ctx->>'mfa_recent')::boolean is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
    if d.official_status <> 'NOT_SENT' or d.dispatch is not null then perform api.fail('OPERATION_IN_PROGRESS'); end if;
    if d.business_snapshot->'issuer' is distinct from (select issuer from fiscal.settings) then
      perform api.fail('VALIDATION_FAILED','{"reason":"issuer_changed"}');
    end if;
    if exists(select 1 from sales.returns where order_id=sale.id and cancelled_at is null)
      then perform api.fail('VALIDATION_FAILED','{"reason":"fiscal_return"}'); end if;
    if (fiscal.validate(d.business_snapshot,sale.total_cents)->>'ok')::boolean is not true then perform api.fail('VALIDATION_FAILED'); end if;
    result := jsonb_build_object('mode',p->>'mode','company',p->>'company','status','reserved','by',actor,'at',now());
    official := 'UNKNOWN';
  elsif action='cancel' then
    perform identity.require_actor(actor,'crm.manage');
    if (p_ctx->>'mfa_recent')::boolean is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
    if d.dispatch->>'status' is distinct from 'authorized' or d.dispatch->>'id' is distinct from p->>'id'
      or d.dispatch->>'company' is distinct from p->>'company' or d.dispatch->>'mode' is distinct from p->>'mode'
      or coalesce(length(trim(p->>'justification')),0) not between 15 and 255 then perform api.fail('VALIDATION_FAILED'); end if;
    result := d.dispatch || '{"status":"cancelling"}'::jsonb;
    official := d.official_status;
  elsif action='result' then
    if d.official_status not in ('UNKNOWN','AUTHORIZED') or d.dispatch is null
      or d.dispatch->>'mode' is distinct from p->>'mode' or d.dispatch->>'company' is distinct from p->>'company'
      or (d.dispatch->>'id' is not null and d.dispatch->>'id' is distinct from p->>'id')
      or (d.official_status='AUTHORIZED' and state not in ('authorized','cancelling','cancelled'))
      then perform api.fail('VERSION_CONFLICT'); end if;
    if state='authorized' and (coalesce(p->>'accessKey','') !~ '^[0-9]{44}$' or nullif(p->>'protocol','') is null
       or substring(p->>'accessKey',7,14) is distinct from d.business_snapshot#>>'{issuer,cnpj}'
       or substring(p->>'accessKey',21,2) <> d.model)
      then perform api.fail('VALIDATION_FAILED','{"reason":"provider_mismatch"}'); end if;
    result := d.dispatch || jsonb_build_object('id',p->>'id','status',state,'files',p->'files','error',p->>'error');
    official := case when state='cancelled' then 'CANCELLED'
                     when state='authorized' and p->>'mode'='live' then 'AUTHORIZED'
                     else d.official_status end;
  else perform api.fail('BAD_REQUEST');
  end if;
  update fiscal.fiscal_documents set dispatch=result, official_status=official,
    access_key=case when official='AUTHORIZED' and state='authorized' then p->>'accessKey' else access_key end,
    protocol=case when official='AUTHORIZED' and state='authorized' then p->>'protocol' else protocol end,
    authorized_at=case when official='AUTHORIZED' and state='authorized' then (p->>'authorizedAt')::timestamptz else authorized_at end,
    series=case when state='authorized' then p->>'series' else series end,
    number=case when state='authorized' then p->>'number' else number end,
    version=version+1,updated_at=now() where id=p_id;
  perform fiscal.sync_order(d.order_id);
  perform audit.record(p_ctx,'fiscal.'||action,'fiscal_document',p_id,
    jsonb_build_object('revision',d.revision,'hash',d.snapshot_hash,'provider',result->>'id','status',result->>'status','mode',result->>'mode','justification',p->>'justification'));
  return jsonb_build_object('version',d.version+1,'status',result->>'status');
end $$;
revoke all on function api.fiscal_dispatch(jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function api.fiscal_dispatch(jsonb,uuid,jsonb) to ninebike_api;

create function fiscal.guard_order_cancel() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from fiscal.fiscal_documents where order_id=new.id and official_status in ('UNKNOWN','AUTHORIZED')) then
    perform api.fail('VALIDATION_FAILED','{"reason":"fiscal_in_progress"}');
  end if;
  return new;
end $$;
revoke all on function fiscal.guard_order_cancel() from public,anon,authenticated,ninebike_api;
create trigger fiscal_guard_order before update of commercial_state on sales.orders
for each row when (new.commercial_state='CANCELLED' and old.commercial_state <> new.commercial_state)
execute function fiscal.guard_order_cancel();
