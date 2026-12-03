-- Intenções vindas do WhatsApp. O cadastro e a confirmação da venda continuam com a loja.
create table integrations.whatsapp_lead_signals (
  client_id uuid not null references integrations.agent_clients(id),
  event_id uuid not null,
  request_hash text not null,
  mobile_e164 text not null check (mobile_e164 ~ '^\+55[1-9]{2}9[0-9]{8}$'),
  kind text not null check (kind in ('PURCHASE_INTENT', 'VISIT_INTENT')),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  name text,
  product_interest text,
  budget_cents bigint check (budget_cents >= 0),
  expected_purchase_date date,
  scheduled_at timestamptz check (scheduled_at is null or (kind = 'VISIT_INTENT' and scheduled_at >= occurred_at)),
  note text not null check (length(btrim(note)) between 1 and 1000),
  primary key (client_id, event_id)
);
alter table integrations.whatsapp_lead_signals enable row level security;
create index whatsapp_lead_signals_mobile on integrations.whatsapp_lead_signals (mobile_e164, occurred_at desc);

create or replace function api.whatsapp_lead_signal_create(p_token_hash text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid := integrations.agent_require(p_token_hash, 'leads.write', 'whatsapp.lead_signal');
  v_event uuid := (p->>'event_id')::uuid;
  v_seen text;
begin
  if (p->>'occurred_at')::timestamptz > now() + interval '5 minutes' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'occurred_at', 'reason', 'in_the_future'));
  end if;
  insert into integrations.whatsapp_lead_signals (
    client_id, event_id, request_hash, mobile_e164, kind, occurred_at, name, product_interest,
    budget_cents, expected_purchase_date, scheduled_at, note
  ) values (
    v_client, v_event, p->>'request_hash', p->>'mobile_e164', p->>'kind', (p->>'occurred_at')::timestamptz,
    p->>'name', p->>'product_interest', (p->>'budget_cents')::bigint, (p->>'expected_purchase_date')::date,
    (p->>'scheduled_at')::timestamptz, p->>'note'
  ) on conflict (client_id, event_id) do nothing;

  if found then return jsonb_build_object('event_id', v_event, 'replayed', false); end if;
  select request_hash into v_seen from integrations.whatsapp_lead_signals
  where client_id = v_client and event_id = v_event;
  if v_seen is distinct from p->>'request_hash' then perform api.fail('IDEMPOTENCY_CONFLICT'); end if;
  return jsonb_build_object('event_id', v_event, 'replayed', true);
end $$;

create or replace function api.whatsapp_lead_report(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from timestamptz := coalesce((p->>'from')::timestamptz, '-infinity');
  v_to timestamptz := coalesce((p->>'to')::timestamptz, 'infinity');
  result jsonb;
begin
  perform identity.require_actor(p_actor, 'finance.manage');
  with contacts as (
    select c.id, c.name, c.mobile_e164, c.created_at
    from crm.contacts c join crm.contact_roles role on role.contact_id = c.id and role.role = 'CUSTOMER' and role.active
    where c.mobile_e164 is not null and c.merged_into_id is null
      and not exists (
        select 1 from crm.contacts other
        where other.mobile_e164 = c.mobile_e164 and other.merged_into_id is null and other.id <> c.id
      )
  ), matched as (
    select c.id as contact_id, c.name as customer_name, s.kind, s.occurred_at, s.product_interest, s.scheduled_at
    from contacts c cross join lateral (
      select s.kind, s.occurred_at, s.product_interest, s.scheduled_at
      from integrations.whatsapp_lead_signals s
      where s.mobile_e164 = c.mobile_e164 and s.occurred_at <= now()
        and s.occurred_at >= c.created_at - interval '90 days'
        and greatest(c.created_at, s.occurred_at) >= v_from and greatest(c.created_at, s.occurred_at) < v_to
      order by s.occurred_at desc, s.event_id, s.client_id limit 1
    ) s
  ), sales as (
    select o.id as order_id, o.display_number as number, o.contact_id, o.confirmed_at,
      o.customer_snapshot->>'name' as customer_name, o.total_cents::text as total_cents,
      s.kind, s.occurred_at
    from sales.orders o join contacts c on c.id = o.contact_id and c.mobile_e164 = o.customer_snapshot->>'mobile'
    cross join lateral (
      select s.kind, s.occurred_at from integrations.whatsapp_lead_signals s
      where s.mobile_e164 = c.mobile_e164 and s.occurred_at <= o.confirmed_at
        and s.occurred_at > o.confirmed_at - interval '90 days'
        and not exists (
          select 1 from sales.orders earlier
          where earlier.contact_id = o.contact_id and earlier.commercial_state <> 'CANCELLED'
            and earlier.confirmed_at >= s.occurred_at and (earlier.confirmed_at, earlier.id) < (o.confirmed_at, o.id)
        )
      order by s.occurred_at desc, s.event_id, s.client_id limit 1
    ) s
    where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from and o.confirmed_at < v_to
  )
  select jsonb_build_object(
    'contacts', coalesce((select jsonb_agg(m order by m.occurred_at desc, m.contact_id) from matched m), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(o order by o.confirmed_at desc, o.order_id) from sales o), '[]'::jsonb)
  ) into result;
  return result;
end $$;

revoke all on integrations.whatsapp_lead_signals from public, anon, authenticated, ninebike_api;
revoke execute on function api.whatsapp_lead_signal_create(text, jsonb), api.whatsapp_lead_report(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.whatsapp_lead_signal_create(text, jsonb), api.whatsapp_lead_report(uuid, jsonb) to ninebike_api;
