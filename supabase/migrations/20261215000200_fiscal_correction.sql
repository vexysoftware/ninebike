-- Uma nota rejeitada só pode voltar ao mesmo documento do emissor.
create function api.fiscal_correct(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  role_name text := identity.require_actor(actor,'crm.write');
  d fiscal.fiscal_documents;
begin
  select * into d from fiscal.fiscal_documents where id=p_id for update;
  if not found or not fiscal.can_see(actor,role_name,d) then perform api.fail('NOT_FOUND'); end if;
  if d.version is distinct from (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if d.official_status <> 'UNKNOWN' or d.dispatch->>'status' is distinct from 'rejected' or d.dispatch->>'id' is null
    then perform api.fail('VALIDATION_FAILED','{"reason":"document_locked"}'); end if;
  update fiscal.fiscal_documents set official_status='NOT_SENT',
    dispatch=dispatch || '{"status":"correcting","files":false}'::jsonb where id=p_id;
  perform audit.record(p_ctx,'fiscal.correction_started','fiscal_document',p_id,
    jsonb_build_object('provider',d.dispatch->>'id','previous_hash',d.snapshot_hash,'revision',d.revision));
  return api.fiscal_document_update(p_ctx,p_id,p);
end $$;

create function fiscal.protect_correction() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.model <> old.model or new.official_status = 'AUTHORIZED'
    or new.business_snapshot#>>'{issuer,cnpj}' is distinct from old.business_snapshot#>>'{issuer,cnpj}' then
    perform api.fail('VALIDATION_FAILED','{"reason":"correction_locked"}');
  end if;
  return new;
end $$;
create trigger protect_correction before update on fiscal.fiscal_documents
for each row when (old.dispatch->>'status'='correcting') execute function fiscal.protect_correction();

create function api.fiscal_reserve_correction(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d fiscal.fiscal_documents; result jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid,'crm.write');
  select * into d from fiscal.fiscal_documents where id=p_id for update;
  if not found or d.dispatch->>'status' is distinct from 'correcting' or d.dispatch->>'id' is null
    or d.dispatch->>'mode' is distinct from p->>'mode' or d.dispatch->>'company' is distinct from p->>'company'
    or p->>'action' is distinct from 'reserve' then perform api.fail('VERSION_CONFLICT'); end if;
  -- A reserva e a restauração do ID ocorrem na mesma transação, sob o mesmo bloqueio.
  update fiscal.fiscal_documents set dispatch=null where id=p_id;
  result := api.fiscal_dispatch(p_ctx,p_id,p);
  update fiscal.fiscal_documents set dispatch=dispatch || jsonb_build_object('id',d.dispatch->>'id') where id=p_id;
  return result;
end $$;
revoke all on function fiscal.protect_correction() from public, anon, authenticated, ninebike_api;
revoke all on function api.fiscal_correct(jsonb,uuid,jsonb), api.fiscal_reserve_correction(jsonb,uuid,jsonb) from public,anon,authenticated;
grant execute on function api.fiscal_correct(jsonb,uuid,jsonb), api.fiscal_reserve_correction(jsonb,uuid,jsonb) to ninebike_api;
