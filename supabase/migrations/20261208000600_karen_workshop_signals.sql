alter table integrations.whatsapp_lead_signals drop constraint whatsapp_lead_signals_kind_check;
alter table integrations.whatsapp_lead_signals add constraint whatsapp_lead_signals_kind_check
  check (kind in ('PURCHASE_INTENT', 'VISIT_INTENT', 'WORKSHOP'));

create function integrations.whatsapp_workshop_request(p_note text, p_product text) returns boolean
language sql immutable set search_path = '' as $$
  select content ~ '\m(oficina|reparos?|consertos?|manutencao|mao de obra|ordem de servico|assistencia tecnica|equipe (da )?mecanica)\M'
      or content ~ '\m(revisao|diagnostico) (da|de|do|na|no|nesta|neste) (bike|bicicleta|moto|motor)\M'
      or content ~ '\m(troca|trocar|substituir|substituicao|instalar|instalacao|regular|regulagem) (da |do |das |dos |de |a |o |as |os )?(pecas?|pneu(s)?|pastilhas?|freios?|corrente|motor|bateria)\M'
      or content ~ '\m(acionar|solicitar|usar) (a )?garantia\M'
    from (select translate(lower(coalesce(p_note, '') || ' ' || coalesce(p_product, '')),
         'áàâãéêíóôõúüç', 'aaaaeeiooouuc') as content) normalized
$$;
revoke all on function integrations.whatsapp_workshop_request(text, text) from public, anon, authenticated, ninebike_api;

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
  if integrations.whatsapp_workshop_request(p->>'note', p->>'product_interest')
     and not exists (select 1 from integrations.whatsapp_lead_signals where client_id = v_client and event_id = v_event) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'note', 'reason', 'workshop_not_commercial'));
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
      where s.mobile_e164 = c.mobile_e164 and s.kind <> 'WORKSHOP' and s.occurred_at <= now()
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
      where s.mobile_e164 = c.mobile_e164 and s.kind <> 'WORKSHOP' and s.occurred_at <= o.confirmed_at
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

create or replace function api.ai_report(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r finance.ai_commission_rules%rowtype; v_from timestamptz := coalesce((p->>'from')::timestamptz, '-infinity');
        v_to timestamptz := coalesce((p->>'to')::timestamptz, 'infinity'); v_orders jsonb; v_charges jsonb;
        v_base_orders bigint; v_base_conf bigint; v_base_rep bigint;
begin
  perform identity.require_actor(p_actor, 'finance.manage');
  select * into r from finance.ai_commission_rules order by version desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('order_id', o.id, 'number', o.display_number, 'confirmed_at', o.confirmed_at,
           'customer_name', o.customer_snapshot->>'name', 'contact_id', o.contact_id, 'total_cents', o.total_cents::text,
           'base_cents', (o.total_cents - o.freight_cents)::text, 'reason', a.first_reason, 'attributed_at', a.attributed_at,
           'seller_name', o.seller_snapshot->>'name') order by o.confirmed_at desc), '[]'::jsonb),
         coalesce(sum(o.total_cents - o.freight_cents), 0)
    into v_orders, v_base_orders
    from sales.orders o join integrations.ai_attributions a on a.contact_id = o.contact_id and a.removed_at is null
   where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from and o.confirmed_at < v_to
     and o.confirmed_at >= a.attributed_at - interval '1 day'
     and o.confirmed_at < a.attributed_at + make_interval(days => coalesce(r.window_days, 90));
  select coalesce(jsonb_agg(finance.ai_charge_json(x) order by x.paid_reported_at desc), '[]'::jsonb),
         coalesce(sum(x.paid_amount_cents) filter (where x.confirmation = 'CONFIRMED'), 0),
         coalesce(sum(x.paid_amount_cents) filter (where x.confirmation = 'PENDING'), 0)
    into v_charges, v_base_conf, v_base_rep
    from finance.ai_charges x where x.state = 'PAID_REPORTED' and x.order_id is null and x.confirmation <> 'REJECTED'
     and x.paid_reported_at >= v_from and x.paid_reported_at < v_to;
  return jsonb_build_object(
    'rule', case when r.id is null then null else jsonb_build_object('version', r.version, 'bps', r.bps, 'window_days', r.window_days) end,
    'customers_attributed', (select count(*) from integrations.ai_attributions where removed_at is null and attributed_at >= v_from and attributed_at < v_to),
    'leads', (select count(*) from integrations.agent_lead_events where created_contact and received_at >= v_from and received_at < v_to),
    'visits', (select jsonb_build_object('scheduled', count(*), 'attended', count(*) filter (where state = 'ATTENDED'),
                 'no_show', count(*) filter (where state = 'NO_SHOW')) from crm.visits where source = 'whatsapp_ai' and created_at >= v_from and created_at < v_to
                   and not exists (select 1 from integrations.whatsapp_lead_signals s where s.id = crm.visits.signal_id and s.kind = 'WORKSHOP')),
    'charges_created', (select count(*) from finance.ai_charges where created_at >= v_from and created_at < v_to),
    'orders', v_orders, 'paid_charges_without_order', v_charges,
    'base_orders_cents', v_base_orders::text, 'base_charges_confirmed_cents', v_base_conf::text, 'base_charges_pending_cents', v_base_rep::text,
    'commission_confirmed_cents', case when r.id is null then null else (((v_base_orders + v_base_conf) * r.bps + 5000) / 10000)::text end,
    'commission_pending_cents', case when r.id is null then null else ((v_base_rep * r.bps + 5000) / 10000)::text end);
end $$;

-- O resumo e os valores originais são preservados. O gatilho existente cancela uma visita comercial agendada.
with candidates as materialized (
  select id, integrations.whatsapp_signal_details(s) as details
    from integrations.whatsapp_lead_signals s
    where kind <> 'WORKSHOP' and integrations.whatsapp_workshop_request(note, product_interest)
      and translate(lower(note), 'áàâãéêíóôõúüç', 'aaaaeeiooouuc') !~ '\m(comprar|adquirir) (uma? )?((outra|outro|nova|novo) )?(bike|bicicleta|e-bike)\M'
), corrected as (
  update integrations.whatsapp_lead_signals s
     set kind = 'WORKSHOP', scheduled_at = null, version = version + 1
    from candidates c where s.id = c.id
  returning s.id, c.details as previous, integrations.whatsapp_signal_details(s) as current
)
insert into audit.audit_events (actor_kind, action, resource_type, resource_id, decision, before_after)
  select 'SYSTEM', 'whatsapp_signal.updated', 'whatsapp_signal', id, 'ALLOW',
    jsonb_build_object('reason', 'Atendimento de oficina fora dos resultados comerciais.',
      'before', previous, 'after', current)
  from corrected;
