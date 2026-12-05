-- A proposta só muda para ACCEPTED depois de gravar os itens e as condições do pedido.
create function fiscal.prepare_confirmed_order() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sale sales.orders%rowtype;
begin
  select * into sale from sales.orders where quote_id = new.id and commercial_state = 'CONFIRMED';
  if found and not exists (select 1 from fiscal.fiscal_documents where order_id = sale.id and official_status <> 'CANCELLED') then
    perform api.fiscal_document_create(jsonb_build_object('actor_id', sale.created_by), jsonb_build_object('order_id', sale.id));
  end if;
  return new;
end $$;

revoke all on function fiscal.prepare_confirmed_order() from public, anon, authenticated, ninebike_api;
create trigger prepare_fiscal_draft after update of state on sales.quotes
for each row when (old.state is distinct from new.state and new.state = 'ACCEPTED')
execute function fiscal.prepare_confirmed_order();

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
  if p ? 'recipient' then s := jsonb_set(s, '{recipient}', (s->'recipient') || (p->'recipient')); end if;
  if p ? 'additional_info' then s := jsonb_set(s, '{additional_info}', coalesce(p->'additional_info', 'null'::jsonb)); end if;
  if p ? 'items' then
    for it in select * from jsonb_array_elements(p->'items') loop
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

create or replace function api.fiscal_document_approve(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; d fiscal.fiscal_documents; v_order_state text;
begin
  perform identity.require_actor(v_actor, 'crm.manage');
  if coalesce((p_ctx->>'mfa_recent')::boolean, false) is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  select * into d from fiscal.fiscal_documents where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if d.version <> (p->>'expected_version')::int or d.snapshot_hash <> p->>'snapshot_hash' then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'snapshot_changed')); end if;
  if d.review_state <> 'READY_FOR_REVIEW' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_ready_for_review')); end if;
  select commercial_state into v_order_state from sales.orders where id = d.order_id for update;
  if v_order_state = 'CANCELLED' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'order_cancelled')); end if;
  update fiscal.fiscal_documents set review_state = 'APPROVED', approved_by = v_actor, approved_at = now(), approved_hash = d.snapshot_hash,
    approval_session = p_ctx->>'request_id', version = version + 1, updated_at = now() where id = p_id;
  perform fiscal.sync_order(d.order_id);
  perform audit.record(p_ctx, 'fiscal.approved', 'fiscal_document', p_id, jsonb_build_object('hash', d.snapshot_hash, 'revision', d.revision));
  return jsonb_build_object('id', p_id, 'version', d.version + 1);
end $$;
