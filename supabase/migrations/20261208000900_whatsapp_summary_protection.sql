alter table integrations.whatsapp_lead_signals
  drop constraint whatsapp_lead_signals_note_check,
  add constraint whatsapp_lead_signals_note_check check (length(btrim(note)) between 1 and 2400);

create function integrations.protect_whatsapp_summary() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('reason', 'whatsapp_record_retained'));
  end if;
  if new.note is distinct from old.note then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('reason', 'whatsapp_summary_readonly'));
  end if;
  return new;
end $$;
revoke all on function integrations.protect_whatsapp_summary() from public, anon, authenticated, ninebike_api;

create trigger protect_whatsapp_summary
before update of note or delete on integrations.whatsapp_lead_signals
for each row execute function integrations.protect_whatsapp_summary();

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
    kind = v_kind, name = p->>'name', product_interest = p->>'product_interest',
    budget_cents = (p->>'budget_cents')::bigint, expected_purchase_date = (p->>'expected_purchase_date')::date,
    scheduled_at = v_scheduled where id = p_id returning * into after;
  perform audit.record(p_ctx, 'whatsapp_signal.updated', 'whatsapp_signal', p_id,
    jsonb_build_object('reason', btrim(p->>'reason'), 'before', integrations.whatsapp_signal_details(before),
      'after', integrations.whatsapp_signal_details(after)));
  return integrations.whatsapp_signal_details(after);
end $$;
