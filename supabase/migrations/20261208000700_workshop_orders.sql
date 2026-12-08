create table crm.workshop_orders (
  id uuid primary key default gen_random_uuid(),
  number integer generated always as identity unique,
  contact_id uuid not null references crm.contacts(id),
  equipment text not null check (length(btrim(equipment)) between 1 and 200),
  serial_number text,
  problem text not null check (length(btrim(problem)) between 1 and 2000),
  intake_notes text,
  technician text,
  received_on date not null,
  due_on date check (due_on >= received_on),
  state text not null check (state in ('QUOTE', 'OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  completed_at timestamptz,
  cancellation_reason text,
  version integer not null default 1,
  created_by uuid not null references identity.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workshop_orders_contact on crm.workshop_orders (contact_id, number desc);
alter table crm.workshop_orders enable row level security;
revoke all on crm.workshop_orders from public, anon, authenticated, ninebike_api;

create function crm.workshop_order_totals(p_items jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'parts_cents', coalesce(sum(amount) filter (where kind = 'PART'), 0)::text,
    'labor_cents', coalesce(sum(amount) filter (where kind = 'LABOR'), 0)::text,
    'subtotal_cents', coalesce(sum(amount), 0)::text)
  from (select i->>'kind' as kind, (i->>'quantity')::int * (i->>'unit_price_cents')::bigint as amount
        from jsonb_array_elements(p_items) as i) amounts
$$;

create function crm.workshop_order_json(o crm.workshop_orders, p_name text) returns jsonb
language sql stable set search_path = '' as $$
  select to_jsonb(o) || totals || jsonb_build_object('customer_name', p_name,
    'discount_cents', o.discount_cents::text, 'total_cents', ((totals->>'subtotal_cents')::numeric - o.discount_cents)::text)
  from crm.workshop_order_totals(o.items) as totals
$$;

create function crm.validate_workshop_order(p jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  if (p->>'due_on')::date < (p->>'received_on')::date then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'due_on', 'reason', 'workshop_due_before_received'));
  end if;
  if (p->>'discount_cents')::bigint > (crm.workshop_order_totals(p->'items')->>'subtotal_cents')::numeric then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'discount_cents', 'reason', 'workshop_discount_exceeds_total'));
  end if;
end $$;

create function api.workshop_order_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, 'crm.read');
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 100);
  v_query text := nullif(lower(btrim(p->>'q')), '');
  v_data jsonb; v_more boolean;
begin
  with page as (
    select o, o.number, c.name
    from crm.workshop_orders o join crm.contacts c on c.id = o.contact_id
    where crm.can_see_contact(p_actor, v_role, c.id)
      and (p->>'state' is null or o.state = p->>'state')
      and (p->>'contact_id' is null or o.contact_id = (p->>'contact_id')::uuid)
      and (p->>'before' is null or o.number < (p->>'before')::int)
      and (v_query is null or o.number::text = ltrim(v_query, '#')
        or strpos(lower(c.name), v_query) > 0 or strpos(lower(o.equipment), v_query) > 0
        or strpos(lower(o.serial_number), v_query) > 0)
    order by o.number desc limit v_limit + 1
  )
  select coalesce(jsonb_agg(crm.workshop_order_json(o, name) order by number desc), '[]'::jsonb), count(*) > v_limit
    into v_data, v_more from page;
  if v_more then v_data := v_data - (jsonb_array_length(v_data) - 1); end if;
  return jsonb_build_object('data', v_data, 'has_more', v_more);
end $$;

create function api.workshop_order_get(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); v_result jsonb;
begin
  select crm.workshop_order_json(o, c.name) into v_result
    from crm.workshop_orders o join crm.contacts c on c.id = o.contact_id
    where o.id = p_id and crm.can_see_contact(p_actor, v_role, c.id);
  if not found then perform api.fail('NOT_FOUND'); end if;
  return v_result;
end $$;

create function api.workshop_order_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(actor, 'crm.write');
  v_contact uuid := (p->>'contact_id')::uuid;
  v_order crm.workshop_orders%rowtype;
begin
  if not exists (select 1 from crm.contacts c join crm.contact_roles r on r.contact_id = c.id
       where c.id = v_contact and c.merged_into_id is null and r.role = 'CUSTOMER' and r.active
         and crm.can_see_contact(actor, v_role, c.id)) then perform api.fail('NOT_FOUND'); end if;
  perform crm.validate_workshop_order(p);
  insert into crm.workshop_orders (contact_id, equipment, serial_number, problem, intake_notes, technician,
    received_on, due_on, state, items, discount_cents, created_by)
  values (v_contact, p->>'equipment', p->>'serial_number', p->>'problem', p->>'intake_notes', p->>'technician',
    (p->>'received_on')::date, (p->>'due_on')::date, p->>'state', p->'items', (p->>'discount_cents')::bigint, actor)
  returning * into v_order;
  perform audit.record(p_ctx, 'workshop.created', 'workshop_order', v_order.id, jsonb_build_object('state', v_order.state));
  return jsonb_build_object('id', v_order.id, 'number', v_order.number, 'version', v_order.version);
end $$;

create function api.workshop_order_update(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(actor, 'crm.write');
  v_order crm.workshop_orders%rowtype;
begin
  select * into v_order from crm.workshop_orders where id = p_id for update;
  if not found or not crm.can_see_contact(actor, v_role, v_order.contact_id) then perform api.fail('NOT_FOUND'); end if;
  if v_order.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if v_order.state in ('COMPLETED', 'CANCELLED') then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'workshop_order_closed')); end if;
  perform crm.validate_workshop_order(p);
  update crm.workshop_orders set equipment = p->>'equipment', serial_number = p->>'serial_number', problem = p->>'problem',
    intake_notes = p->>'intake_notes', technician = p->>'technician', received_on = (p->>'received_on')::date,
    due_on = (p->>'due_on')::date, items = p->'items', discount_cents = (p->>'discount_cents')::bigint,
    version = version + 1, updated_at = now() where id = p_id;
  perform audit.record(p_ctx, 'workshop.updated', 'workshop_order', p_id,
    jsonb_build_object('before_version', v_order.version, 'after_version', v_order.version + 1));
  return jsonb_build_object('id', p_id, 'version', v_order.version + 1);
end $$;

create function api.workshop_order_state(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(actor, 'crm.write');
  v_order crm.workshop_orders%rowtype;
  v_state text := p->>'state';
begin
  select * into v_order from crm.workshop_orders where id = p_id for update;
  if not found or not crm.can_see_contact(actor, v_role, v_order.contact_id) then perform api.fail('NOT_FOUND'); end if;
  if v_order.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if not (v_order.state in ('QUOTE', 'OPEN', 'IN_PROGRESS') and v_state = 'CANCELLED'
    or v_order.state = 'QUOTE' and v_state = 'OPEN'
    or v_order.state = 'OPEN' and v_state = 'IN_PROGRESS'
    or v_order.state = 'IN_PROGRESS' and v_state = 'COMPLETED') then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'workshop_state_transition'));
  end if;
  update crm.workshop_orders set state = v_state, version = version + 1, updated_at = now(),
    completed_at = case when v_state = 'COMPLETED' then now() end,
    cancellation_reason = case when v_state = 'CANCELLED' then p->>'reason' end where id = p_id;
  perform audit.record(p_ctx, 'workshop.state_changed', 'workshop_order', p_id,
    jsonb_build_object('before', v_order.state, 'after', v_state, 'reason', p->>'reason'));
  return jsonb_build_object('id', p_id, 'state', v_state, 'version', v_order.version + 1);
end $$;

revoke all on function crm.workshop_order_totals(jsonb), crm.workshop_order_json(crm.workshop_orders, text),
  crm.validate_workshop_order(jsonb) from public, anon, authenticated, ninebike_api;
revoke all on function api.workshop_order_list(uuid, jsonb), api.workshop_order_get(uuid, uuid),
  api.workshop_order_create(jsonb, jsonb), api.workshop_order_update(jsonb, uuid, jsonb),
  api.workshop_order_state(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.workshop_order_list(uuid, jsonb), api.workshop_order_get(uuid, uuid),
  api.workshop_order_create(jsonb, jsonb), api.workshop_order_update(jsonb, uuid, jsonb),
  api.workshop_order_state(jsonb, uuid, jsonb) to ninebike_api;
