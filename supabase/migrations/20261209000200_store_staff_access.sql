-- Vendedores e gerentes compartilham a operação. O cargo gravado continua individual.
create or replace function identity.role_permissions(p_role text) returns text[]
language sql immutable set search_path = '' as $$
  select case when p_role in ('OWNER', 'MANAGER', 'SELLER') then
    array['crm.read','crm.write','pipeline.manage','suppliers.read','suppliers.write',
      'catalog.read','catalog.manage','inventory.read','inventory.manage','inventory.cost.read',
      'finance.read','finance.operate','finance.manage','orders.cancel']
    || case when p_role = 'OWNER' then array['crm.manage','users.manage','audit.read','ai.manage']
      else array[]::text[] end
    else array[]::text[] end
$$;

create or replace function identity.require_actor(p_actor uuid, p_permission text default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_role text;
begin
  select r.role into v_role
    from identity.profiles p join identity.user_roles r on r.user_id = p.id
   where p.id = p_actor and p.active;
  if v_role is null then perform api.fail('AUTH_REQUIRED'); end if;
  if p_permission is not null and not (p_permission = any(identity.role_permissions(v_role))) then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('permission', p_permission));
  end if;
  -- O escopo de operação já implementado para a gerência serve a toda a equipe.
  return case when v_role = 'SELLER' then 'MANAGER' else v_role end;
end $$;

create or replace function api.session(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text; v jsonb;
begin
  perform identity.require_actor(p_actor);
  select r.role into v_role from identity.user_roles r where r.user_id = p_actor;
  select jsonb_build_object('user_id', p.id, 'name', p.name, 'email', p.email, 'profile', v_role,
         'scope', 'STORE',
         'permissions', to_jsonb(identity.role_permissions(v_role)))
    into v from identity.profiles p where p.id = p_actor;
  return v;
end $$;

create or replace function api.ai_charge_review(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x finance.ai_charges%rowtype; v_before jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'ai.manage');
  select * into x from finance.ai_charges where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if p->>'order_id' is not null and not exists (select 1 from sales.orders where id = (p->>'order_id')::uuid and contact_id = x.contact_id) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'order_id', 'reason', 'order_of_other_customer'));
  end if;
  v_before := jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id);
  update finance.ai_charges set confirmation = p->>'confirmation', confirmed_by = (p_ctx->>'actor_id')::uuid, confirmed_at = now(),
         confirmation_note = nullif(btrim(p->>'note'), ''), order_id = coalesce((p->>'order_id')::uuid, order_id), version = version + 1
   where id = p_id returning * into x;
  perform audit.record(p_ctx, 'ai_charge.reviewed', 'ai_charge', p_id, audit.diff(v_before,
    jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id)));
  return finance.ai_charge_json(x);
end $$;

create or replace function api.ai_charge_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'ai.manage');
begin
  return coalesce((select jsonb_agg(finance.ai_charge_json(x) order by x.created_at desc) from finance.ai_charges x join crm.contacts c on c.id = x.contact_id
    where (v_role = 'OWNER' or c.owner_id = p_actor) and x.created_at >= coalesce((p->>'from')::timestamptz, '-infinity')
      and x.created_at < coalesce((p->>'to')::timestamptz, 'infinity')), '[]'::jsonb);
end $$;

create or replace function api.ai_commission_rule_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_ver int;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'ai.manage');
  if not coalesce((p_ctx->>'mfa_recent')::boolean, false) then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-commission-rule', 0));
  select coalesce(max(version), 0) + 1 into v_ver from finance.ai_commission_rules;
  if (p->>'expected_version')::int is distinct from v_ver - 1 then perform api.fail('VERSION_CONFLICT'); end if;
  insert into finance.ai_commission_rules (version, bps, window_days, created_by)
  values (v_ver, (p->>'bps')::int, (p->>'window_days')::int, (p_ctx->>'actor_id')::uuid);
  perform audit.record(p_ctx, 'ai_commission_rule.created', 'ai_commission_rule', null, p);
  return jsonb_build_object('version', v_ver);
end $$;

create or replace function api.ai_report(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r finance.ai_commission_rules%rowtype; v_from timestamptz := coalesce((p->>'from')::timestamptz, '-infinity');
        v_to timestamptz := coalesce((p->>'to')::timestamptz, 'infinity'); v_orders jsonb; v_charges jsonb;
        v_base_orders bigint; v_base_conf bigint; v_base_rep bigint;
begin
  perform identity.require_actor(p_actor, 'ai.manage');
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

create or replace function api.ai_attribution_remove(p_ctx jsonb, p_contact uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a integrations.ai_attributions%rowtype; v_before jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'ai.manage');
  select * into a from integrations.ai_attributions where contact_id = p_contact and removed_at is null for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  v_before := jsonb_build_object('attributed', true, 'first_reason', a.first_reason, 'attributed_at', a.attributed_at, 'removed_reason', null);
  update integrations.ai_attributions set removed_at = now(), removed_by = (p_ctx->>'actor_id')::uuid, removed_reason = btrim(p->>'reason')
   where contact_id = p_contact;
  perform audit.record(p_ctx, 'ai_attribution.removed', 'contact', p_contact, audit.diff(v_before,
    jsonb_build_object('attributed', false, 'first_reason', a.first_reason, 'attributed_at', a.attributed_at, 'removed_reason', btrim(p->>'reason'))));
  return jsonb_build_object('contact_id', p_contact, 'removed', true);
end $$;

create or replace function api.whatsapp_lead_report(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from timestamptz := coalesce((p->>'from')::timestamptz, '-infinity');
  v_to timestamptz := coalesce((p->>'to')::timestamptz, 'infinity');
  result jsonb;
begin
  perform identity.require_actor(p_actor, 'ai.manage');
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

create or replace function api.contact_whatsapp(p_actor uuid, p_contact uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'ai.manage'); c crm.contacts%rowtype; v_unique boolean;
begin
  select * into c from crm.contacts where id = p_contact;
  if not found or not crm.can_see_contact(p_actor, v_role, p_contact) then perform api.fail('NOT_FOUND'); end if;
  v_unique := coalesce(integrations.unique_contact_by_mobile(c.mobile_e164) = c.id, false);
  return jsonb_build_object(
    'shared_number', c.mobile_e164 is not null and not v_unique,
    'visits', coalesce((select jsonb_agg(crm.visit_json(v) || jsonb_build_object('from_karen', v.signal_id is not null) order by v.scheduled_at desc)
      from crm.visits v where v.contact_id = c.id), '[]'::jsonb),
    'history', case when v_unique then coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'occurred_at', s.occurred_at,
        'scheduled_at', s.scheduled_at, 'product_interest', s.product_interest, 'budget_cents', s.budget_cents::text,
        'expected_purchase_date', s.expected_purchase_date, 'note', s.note,
        'visit_id', (select v.id from crm.visits v where v.signal_id = s.id)) order by s.occurred_at desc)
      from (select * from integrations.whatsapp_lead_signals where mobile_e164 = c.mobile_e164 order by occurred_at desc limit 50) s), '[]'::jsonb)
      else '[]'::jsonb end);
end $$;

create or replace function api.whatsapp_signal_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'ai.manage');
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
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'ai.manage');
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

create or replace function api.order_cancel(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; o sales.orders; r record;
begin
  perform identity.require_actor(v_actor, 'orders.cancel');
  select * into o from sales.orders where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if o.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if o.commercial_state <> 'CONFIRMED' or o.delivery_state <> 'PENDING' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_cancellable')); end if;
  if o.coverage_state <> 'NONE' or exists (
    select 1 from finance.cash_entries where order_id = p_id and direction = 'IN' and reversed_at is null
  ) then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'has_payments_use_refund_flow')); end if;
  for r in select s.* from inventory.stock_reservations s join sales.order_items i on i.id = s.order_item_id where i.order_id = p_id and s.state = 'COMMITTED' loop
    if r.unit_id is not null then
      update inventory.inventory_units set state = 'IN_STOCK', version = version + 1, updated_at = now() where id = r.unit_id and state = 'COMMITTED';
    else
      update inventory.quantity_balances set committed = committed - r.quantity where product_id = r.product_id;
    end if;
    update inventory.stock_reservations set state = 'RELEASED' where id = r.id;
  end loop;
  update finance.payment_allocations set state = 'CANCELLED' where order_id = p_id;
  update sales.orders set commercial_state = 'CANCELLED', cancelled_reason = btrim(p->>'reason'), version = version + 1, updated_at = now() where id = p_id;
  perform audit.record(p_ctx, 'order.cancelled', 'order', p_id, jsonb_build_object('reason', p->>'reason'));
  return jsonb_build_object('id', p_id, 'version', o.version + 1);
end $$;

create or replace function api.visit_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
begin
  return coalesce((select jsonb_agg(
      case when v_role <> 'OWNER' and v.source = 'whatsapp_ai'
        then crm.visit_json(v) || '{"source":"scheduled","note":null}'::jsonb
        else crm.visit_json(v) end order by v.scheduled_at) from crm.visits v join crm.contacts c on c.id = v.contact_id
    where (v_role in ('OWNER', 'MANAGER') or c.owner_id = p_actor)
      and v.scheduled_at >= coalesce((p->>'from')::timestamptz, now() - interval '1 day')
      and v.scheduled_at < coalesce((p->>'to')::timestamptz, now() + interval '30 days')
      and (p->>'state' is null or v.state = p->>'state')), '[]'::jsonb);
end $$;

create or replace function api.visit_set_state(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text; v crm.visits%rowtype; v_before text;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  select v2.* into v from crm.visits v2 join crm.contacts c on c.id = v2.contact_id
   where v2.id = p_id and (v_role in ('OWNER', 'MANAGER') or c.owner_id = v_actor) for update of v2;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if v.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if v_role <> 'OWNER' and v.source = 'whatsapp_ai' and p->>'state' not in ('ATTENDED', 'NO_SHOW') then
    perform api.fail('PERMISSION_DENIED');
  end if;
  v_before := v.state;
  update crm.visits set state = p->>'state', state_changed_at = now(), state_changed_by = v_actor, version = version + 1 where id = p_id returning * into v;
  perform audit.record(p_ctx, 'visit.state_changed', 'visit', p_id, jsonb_build_object('before', v_before, 'after', v.state));
  if v_role <> 'OWNER' and v.source = 'whatsapp_ai' then
    return crm.visit_json(v) || '{"source":"scheduled","note":null}'::jsonb;
  end if;
  return crm.visit_json(v);
end $$;


-- Atividades antigas da integração já possuem prefixos fixos.
alter table crm.activities add column internal_automation boolean generated always as (
  starts_with(body, '[IA WhatsApp] ') or starts_with(body, 'Visita agendada pela IA')
  or starts_with(body, 'Pagamento informado pela IA') or body = 'Responder lead vindo da IA do WhatsApp'
) stored;

create or replace function api.contact_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); c crm.contacts%rowtype;
begin
  select * into c from crm.contacts where id = p_id;
  if not found or not crm.can_see_contact(p_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  return crm.contact_json(c, v_role) || jsonb_build_object(
    'merged_into_id', c.merged_into_id,
    'opportunities', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'stage_id', o.stage_id,
        'stage_name', s.name, 'stage_kind', s.kind, 'owner_id', o.owner_id, 'updated_at', o.updated_at)
        order by o.updated_at desc)
      from crm.opportunities o join crm.pipeline_stages s on s.id = o.stage_id
     where o.contact_id = p_id and crm.can_see_opportunity(p_actor, v_role, o.id)), '[]'::jsonb),
    'activities', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'body', a.body,
        'due_at', a.due_at, 'completed_at', a.completed_at, 'opportunity_id', a.opportunity_id,
        'author_name', pr.name, 'created_at', a.created_at) order by a.created_at desc)
      from crm.activities a join identity.profiles pr on pr.id = a.author_id
     where a.contact_id = p_id and (v_role = 'OWNER' or not a.internal_automation) and (a.opportunity_id is null or crm.can_see_opportunity(p_actor, v_role, a.opportunity_id))),
     '[]'::jsonb),
    'possible_duplicates', crm.duplicates(p_actor, v_role, c.mobile_e164, c.cpf, c.email, c.cnpj, c.id));
end $$;

create or replace function api.opportunity_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o crm.opportunities%rowtype;
begin
  select * into o from crm.opportunities where id = p_id;
  if not found or not crm.can_see_opportunity(p_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  return crm.opportunity_json(o) || jsonb_build_object(
    'interest_product_name', (select name from inventory.products where id = o.interest_product_id),
    'stage', (select jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind) from crm.pipeline_stages s where s.id = o.stage_id),
    'activities', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'body', a.body,
        'due_at', a.due_at, 'completed_at', a.completed_at, 'author_name', pr.name, 'created_at', a.created_at)
        order by a.created_at desc)
      from crm.activities a join identity.profiles pr on pr.id = a.author_id where a.opportunity_id = p_id and (v_role = 'OWNER' or not a.internal_automation)), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'occurred_at', e.occurred_at,
        'actor_name', pr.name, 'details', e.before_after) order by e.occurred_at desc)
      from audit.audit_events e left join identity.profiles pr on pr.id = e.actor_id
     where e.resource_type = 'opportunity' and e.resource_id = p_id), '[]'::jsonb));
end $$;

create or replace function api.activity_agenda(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'body', a.body, 'due_at', a.due_at,
      'opportunity_id', a.opportunity_id, 'contact_id', a.contact_id, 'contact_name', c.name) order by a.due_at)
    from (select * from crm.activities a where a.completed_at is null and a.due_at is not null
            and (v_role = 'OWNER' or not a.internal_automation)
            and (a.opportunity_id is null or crm.can_see_opportunity(p_actor, v_role, a.opportunity_id))
            and crm.can_see_contact(p_actor, v_role, a.contact_id)
          order by a.due_at limit 50) a join crm.contacts c on c.id = a.contact_id), '[]'::jsonb);
end $$;

create or replace function api.activity_complete(p_ctx jsonb, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        a crm.activities%rowtype;
begin
  select * into a from crm.activities where id = p_id for update;
  if not found or (v_role <> 'OWNER' and a.internal_automation) or (a.opportunity_id is not null and not crm.can_see_opportunity(v_actor, v_role, a.opportunity_id))
     or (a.opportunity_id is null and not crm.can_see_contact(v_actor, v_role, a.contact_id)) then
    perform api.fail('NOT_FOUND');
  end if;
  if a.completed_at is null then
    update crm.activities set completed_at = now(), completed_by = v_actor where id = p_id;
  end if;
  return jsonb_build_object('id', p_id);
end $$;
