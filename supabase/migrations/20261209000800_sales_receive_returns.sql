alter table sales.returns add column received_at timestamptz, add column received_by uuid references identity.profiles(id),
  add constraint return_receipt_complete check ((received_at is null) = (received_by is null) and (cancelled_at is null or received_at is null));
alter table sales.return_items add column disposition text check (disposition in ('AVAILABLE', 'INSPECTION'));
alter table inventory.inventory_movements drop constraint inventory_movements_kind_check,
  add constraint inventory_movements_kind_check check (kind in ('RECEIPT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'RECOUNT_IN', 'RECOUNT_OUT', 'SALE_RETURN'));

create function api.order_return_receive(p_ctx jsonb, p_order uuid, p_return uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid; sale sales.orders; request sales.returns; item record; destination text; delta int;
begin
  perform identity.require_actor(actor, 'orders.cancel');
  perform identity.require_actor(actor, 'inventory.manage');
  select * into sale from sales.orders where id = p_order for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  select * into request from sales.returns where id = p_return and order_id = p_order for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if request.cancelled_at is not null or request.received_at is not null or sale.commercial_state = 'CANCELLED' then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'return_already_processed'));
  end if;
  if jsonb_array_length(p->'items') <> (select count(*) from sales.return_items where return_id = p_return)
     or exists (select 1 from jsonb_to_recordset(p->'items') as c(position int) group by position having count(*) > 1)
     or exists (select 1 from sales.return_items ri join sales.order_items i on i.id = ri.order_item_id
       where ri.return_id = p_return and not exists (select 1 from jsonb_to_recordset(p->'items') as c(position int) where c.position = i.position))
  then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'return_receipt_items')); end if;

  -- A trava dos produtos segue a mesma ordem para duas devoluções com vários itens.
  perform p.id from inventory.products p where p.id in (
    select i.product_id from sales.return_items ri join sales.order_items i on i.id=ri.order_item_id where ri.return_id = p_return
  ) order by p.id for update;
  for item in
    select i.id as order_item_id, i.position, i.product_id, i.unit_id, ri.quantity, i.cost_snapshot_cents, c.disposition,
           s.id as reservation_id, s.state as reservation_state, s.quantity as reserved_quantity
    from sales.return_items ri join sales.order_items i on i.id=ri.order_item_id
    join jsonb_to_recordset(p->'items') as c(position int, disposition text) on c.position = i.position
    left join inventory.stock_reservations s on s.order_item_id=i.id
    where ri.return_id=p_return order by i.product_id, i.position
  loop
    if item.reservation_state not in ('COMMITTED', 'CONSUMED') or item.reservation_state is null
      or (item.reservation_state='COMMITTED' and item.quantity > item.reserved_quantity)
    then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason','return_stock_changed')); end if;
    delta := case when item.reservation_state='CONSUMED' then item.quantity else 0 end;
    destination := case when item.disposition='INSPECTION' then 'INSPECTION' else 'IN_STOCK' end;

    if item.unit_id is not null then
      update inventory.inventory_units set state=destination, version=version+1, updated_at=now()
        where id=item.unit_id and state=case when delta=0 then 'COMMITTED' else 'DELIVERED' end;
    else
      update inventory.quantity_balances set on_hand=on_hand+delta,
        committed=committed-case when delta=0 then item.quantity else 0 end,
        inspection=inspection+case when destination='INSPECTION' then item.quantity else 0 end
        where product_id=item.product_id and (delta>0 or committed>=item.quantity);
    end if;
    if not found then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason','return_stock_changed')); end if;

    if item.reservation_state='COMMITTED' then
      if item.quantity = item.reserved_quantity then
        update inventory.stock_reservations set state='RELEASED' where id=item.reservation_id;
      else
        update inventory.stock_reservations set quantity=quantity-item.quantity where id=item.reservation_id;
      end if;
    end if;
    insert into inventory.inventory_movements
      (product_id, unit_id, quantity, quantity_delta, kind, state_from, state_to, cost_snapshot_cents, reason, actor_id, effect_key)
    values (item.product_id, item.unit_id, item.quantity, delta, 'SALE_RETURN',
      case when delta=0 then 'COMMITTED' else 'DELIVERED' end, destination, item.cost_snapshot_cents,
      format('Devolução do pedido #%s', sale.display_number), actor, 'return:'||p_return||':'||item.position);
    update sales.return_items set disposition=item.disposition where return_id=p_return and order_item_id=item.order_item_id;
  end loop;
  update inventory.products p set inventory_version=inventory_version+1, updated_at=now()
    where exists (select 1 from sales.return_items ri join sales.order_items i on i.id=ri.order_item_id where ri.return_id=p_return and i.product_id=p.id);
  update sales.returns set received_at=clock_timestamp(), received_by=actor where id=p_return;
  perform audit.record(p_ctx, 'return.received', 'return', p_return,
    jsonb_build_object('order_id', p_order, 'items', p->'items'));
  return jsonb_build_object('id', p_return);
end $$;
revoke all on function api.order_return_receive(jsonb, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.order_return_receive(jsonb, uuid, uuid, jsonb) to ninebike_api;

create or replace function api.order_return_list(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api.order_get(p_actor, p_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', r.id, 'reason', r.reason, 'created_at', r.created_at, 'created_by', pr.name,
    'received_at', r.received_at, 'received_by', (select name from identity.profiles where id=r.received_by),
    'cancelled_at', r.cancelled_at, 'cancellation_reason', r.cancellation_reason,
    'items', (select jsonb_agg(jsonb_build_object('position', i.position,
      'disposition', ri.disposition, 'description', i.description_snapshot, 'quantity', ri.quantity, 'serial_number', u.serial_normalized) order by i.position)
      from sales.return_items ri join sales.order_items i on i.id = ri.order_item_id
      left join inventory.inventory_units u on u.id = i.unit_id where ri.return_id = r.id)
  ) order by r.created_at desc, r.id) from sales.returns r join identity.profiles pr on pr.id = r.created_by
  where r.order_id = p_id), '[]'::jsonb);
end $$;
create or replace function api.order_return_cancel(p_ctx jsonb, p_id uuid, p_return uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid;
begin
  perform identity.require_actor(actor, 'orders.cancel');
  perform 1 from sales.orders where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  update sales.returns set cancelled_at = now(), cancelled_by = actor, cancellation_reason = btrim(p->>'reason')
    where id = p_return and order_id = p_id and cancelled_at is null and received_at is null;
  if not found then perform api.fail('NOT_FOUND'); end if;
  perform audit.record(p_ctx, 'return.cancelled', 'return', p_return,
    jsonb_build_object('order_id', p_id, 'reason', p->>'reason'));
  return jsonb_build_object('id', p_return);
end $$;
