alter table integrations.whatsapp_lead_signals
  add column id uuid not null default gen_random_uuid() unique,
  add column version int not null default 1 check (version > 0);

create or replace function integrations.whatsapp_signal_details(s integrations.whatsapp_lead_signals) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'version', s.version, 'kind', s.kind, 'name', s.name,
    'product_interest', s.product_interest, 'budget_cents', s.budget_cents::text,
    'expected_purchase_date', s.expected_purchase_date, 'scheduled_at', s.scheduled_at, 'note', s.note)
$$;

create or replace function api.whatsapp_signal_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'users.manage');
  return coalesce((select jsonb_agg(integrations.whatsapp_signal_details(s) || jsonb_build_object(
      'occurred_at', s.occurred_at, 'mobile_phone', s.mobile_e164) order by s.occurred_at desc, s.id)
    from (select * from integrations.whatsapp_lead_signals
      where occurred_at >= coalesce((p->>'from')::timestamptz, '-infinity')
        and occurred_at < coalesce((p->>'to')::timestamptz, 'infinity')
      order by occurred_at desc, id limit 100) s), '[]'::jsonb);
end $$;

create or replace function api.whatsapp_signal_update(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  before integrations.whatsapp_lead_signals%rowtype;
  after integrations.whatsapp_lead_signals%rowtype;
  v_kind text := p->>'kind';
  v_scheduled timestamptz := (p->>'scheduled_at')::timestamptz;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'users.manage');
  select * into before from integrations.whatsapp_lead_signals where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if before.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if v_scheduled is not null and (v_kind <> 'VISIT_INTENT' or v_scheduled < before.occurred_at) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'scheduled_at', 'reason', 'invalid_visit_schedule'));
  end if;
  update integrations.whatsapp_lead_signals set version = version + 1,
    kind = v_kind, name = p->>'name', note = btrim(p->>'note'), product_interest = p->>'product_interest',
    budget_cents = (p->>'budget_cents')::bigint, expected_purchase_date = (p->>'expected_purchase_date')::date,
    scheduled_at = v_scheduled where id = p_id returning * into after;
  perform audit.record(p_ctx, 'whatsapp_signal.updated', 'whatsapp_signal', p_id,
    jsonb_build_object('reason', btrim(p->>'reason'), 'before', integrations.whatsapp_signal_details(before),
      'after', integrations.whatsapp_signal_details(after)));
  return integrations.whatsapp_signal_details(after);
end $$;

revoke execute on function api.whatsapp_signal_list(uuid, jsonb), api.whatsapp_signal_update(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.whatsapp_signal_list(uuid, jsonb), api.whatsapp_signal_update(jsonb, uuid, jsonb) to ninebike_api;
