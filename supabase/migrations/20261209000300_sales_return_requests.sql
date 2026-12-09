create table sales.returns (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references sales.orders(id),
  reason text not null check (length(btrim(reason)) between 1 and 300),
  created_by uuid not null references identity.profiles(id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references identity.profiles(id),
  cancellation_reason text,
  constraint return_cancellation_complete check (
    (cancelled_at is null and cancelled_by is null and cancellation_reason is null)
    or (cancelled_at is not null and cancelled_by is not null and cancellation_reason is not null and length(btrim(cancellation_reason)) between 1 and 300)
  )
);
create index returns_order on sales.returns (order_id, created_at desc, id);

create table sales.return_items (
  return_id uuid not null references sales.returns(id),
  order_item_id uuid not null references sales.order_items(id),
  quantity integer not null check (quantity > 0),
  primary key (return_id, order_item_id)
);
create index return_items_order_item on sales.return_items (order_item_id, return_id);

create function api.order_return_list(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api.order_get(p_actor, p_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', r.id, 'reason', r.reason, 'created_at', r.created_at, 'created_by', pr.name,
    'cancelled_at', r.cancelled_at, 'cancellation_reason', r.cancellation_reason,
    'items', (select jsonb_agg(jsonb_build_object('position', i.position,
      'description', i.description_snapshot, 'quantity', ri.quantity, 'serial_number', u.serial_normalized) order by i.position)
      from sales.return_items ri join sales.order_items i on i.id = ri.order_item_id
      left join inventory.inventory_units u on u.id = i.unit_id where ri.return_id = r.id)
  ) order by r.created_at desc, r.id) from sales.returns r join identity.profiles pr on pr.id = r.created_by
  where r.order_id = p_id), '[]'::jsonb);
end $$;

create function api.order_return_create(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid; sale sales.orders; return_id uuid;
begin
  perform identity.require_actor(actor, 'orders.cancel');
  select * into sale from sales.orders where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if sale.commercial_state not in ('CONFIRMED', 'CLOSED') then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'inactive_order'));
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p->'items') as chosen(position int, quantity int)
    left join sales.order_items i on i.order_id = p_id and i.position = chosen.position
    where i.id is null or chosen.quantity > i.quantity - coalesce((
      select sum(ri.quantity) from sales.return_items ri join sales.returns r on r.id = ri.return_id
      where ri.order_item_id = i.id and r.cancelled_at is null), 0)
  ) or (select count(*) from jsonb_to_recordset(p->'items') as chosen(position int))
    <> (select count(distinct position) from jsonb_to_recordset(p->'items') as chosen(position int)) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'return_quantity', 'field', 'items'));
  end if;

  insert into sales.returns (order_id, reason, created_by)
    values (p_id, btrim(p->>'reason'), actor) returning id into return_id;
  insert into sales.return_items (return_id, order_item_id, quantity)
    select return_id, i.id, chosen.quantity
    from jsonb_to_recordset(p->'items') as chosen(position int, quantity int)
    join sales.order_items i on i.order_id = p_id and i.position = chosen.position;
  perform audit.record(p_ctx, 'return.requested', 'return', return_id,
    jsonb_build_object('order_id', p_id, 'items', p->'items', 'reason', p->>'reason'));
  return jsonb_build_object('id', return_id);
end $$;

create function api.order_return_cancel(p_ctx jsonb, p_id uuid, p_return uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid;
begin
  perform identity.require_actor(actor, 'orders.cancel');
  perform 1 from sales.orders where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  update sales.returns set cancelled_at = now(), cancelled_by = actor, cancellation_reason = btrim(p->>'reason')
    where id = p_return and order_id = p_id and cancelled_at is null;
  if not found then perform api.fail('NOT_FOUND'); end if;
  perform audit.record(p_ctx, 'return.cancelled', 'return', p_return,
    jsonb_build_object('order_id', p_id, 'reason', p->>'reason'));
  return jsonb_build_object('id', p_return);
end $$;

revoke all on function api.order_return_list(uuid, uuid), api.order_return_create(jsonb, uuid, jsonb),
  api.order_return_cancel(jsonb, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.order_return_list(uuid, uuid), api.order_return_create(jsonb, uuid, jsonb),
  api.order_return_cancel(jsonb, uuid, uuid, jsonb) to ninebike_api;

create or replace function api.order_cancel(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; o sales.orders; r record;
begin
  perform identity.require_actor(v_actor, 'orders.cancel');
  select * into o from sales.orders where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if o.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if o.commercial_state <> 'CONFIRMED' or o.delivery_state <> 'PENDING' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'not_cancellable')); end if;
  if exists (select 1 from sales.returns where order_id = p_id and cancelled_at is null) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'order_has_return_request'));
  end if;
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
