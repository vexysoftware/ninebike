-- Serviço no catálogo: vende como item do pedido, sem saldo, unidade ou movimento de estoque.
-- Sem linha em quantity_balances, confirmar, cancelar, expirar e liberar reservas não alteram estoque.
alter table inventory.products drop constraint products_tracking_check,
  add constraint products_tracking_check check (tracking in ('UNIT', 'QUANTITY', 'SERVICE'));

create or replace function inventory.counts(p inventory.products)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when p.tracking = 'SERVICE' then
      jsonb_build_object('known', false, 'reason', 'service', 'physical_on_hand', null,
                         'available', null, 'reserved', null, 'committed', null, 'inspection_maintenance', null)
    when p.inventory_opening_state <> 'CONFIRMED' or p.tracking is null then
      jsonb_build_object('known', false, 'reason', 'opening_not_confirmed', 'physical_on_hand', null,
                         'available', null, 'reserved', null, 'committed', null, 'inspection_maintenance', null)
    when p.tracking = 'UNIT' then (
      select jsonb_build_object('known', true,
        'physical_on_hand', count(*) filter (where state in ('IN_STOCK','RESERVED','COMMITTED','INSPECTION','MAINTENANCE')),
        'available', count(*) filter (where state = 'IN_STOCK'),
        'reserved', count(*) filter (where state = 'RESERVED'),
        'committed', count(*) filter (where state = 'COMMITTED'),
        'inspection_maintenance', count(*) filter (where state in ('INSPECTION','MAINTENANCE')))
      from inventory.inventory_units u where u.product_id = p.id)
    else (
      select jsonb_build_object('known', true, 'physical_on_hand', coalesce(b.on_hand, 0),
        'available', coalesce(b.on_hand - b.reserved - b.committed - b.inspection - b.maintenance, 0),
        'reserved', coalesce(b.reserved, 0), 'committed', coalesce(b.committed, 0),
        'inspection_maintenance', coalesce(b.inspection + b.maintenance, 0))
      from (select 1) x left join inventory.quantity_balances b on b.product_id = p.id)
  end
$$;

create or replace function inventory.product_json(p inventory.products, p_role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku,
    'type', case p.tracking when 'UNIT' then 'BIKE' when 'QUANTITY' then 'ACCESSORY' when 'SERVICE' then 'SERVICE' end,
    'active', p.active, 'migration_pending', p.migration_pending, 'opening_state', p.inventory_opening_state,
    'archived_reason', p.archived_reason,
    'sale_price_cents', case when p.sale_price_cents is null then null else p.sale_price_cents::text end,
    'brand', p.brand, 'category', p.category, 'size', p.size, 'color', p.color,
    'measurement_unit', p.measurement_unit, 'warranty_note', p.warranty_note,
    'minimum_stock', p.minimum_stock, 'location', p.location, 'variant_description', p.variant_description,
    'primary_photo_id', p.primary_photo_id,
    'counts', inventory.counts(p),
    'inventory_version', p.inventory_version, 'version', p.version,
    'created_at', p.created_at, 'updated_at', p.updated_at)
  || case when 'inventory.cost.read' = any(identity.role_permissions(p_role)) then jsonb_build_object(
       'reference_cost_cents', case when p.reference_cost_cents is null then null else p.reference_cost_cents::text end,
       'supplier_contact_id', p.preferred_supplier_contact_id,
       'supplier_name', (select name from crm.contacts where id = p.preferred_supplier_contact_id))
     else '{}'::jsonb end
$$;

create or replace function api.product_list(p_actor uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'catalog.read');
        v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100);
        v_q text := nullif(btrim(p->>'q'), ''); v_rows jsonb; v_more boolean;
begin
  with page as (
    select * from inventory.products x
     where (case p->>'catalog_status'
       when 'ALL' then x.active or (x.migration_pending and x.archived_reason is null)
       when 'ACTIVE' then x.active
       when 'PENDING' then x.migration_pending and x.archived_reason is null
       when 'ARCHIVED' then not x.active and x.archived_reason is not null
       else coalesce((p->>'include_archived')::boolean, false) or x.active end)
       and (v_q is null or x.name ilike '%' || v_q || '%' or x.sku ilike '%' || v_q || '%' or x.brand ilike '%' || v_q || '%'
         or x.technical_details->>'gtin' = v_q)
       and (p->>'type' is null or x.tracking = case p->>'type' when 'BIKE' then 'UNIT' when 'SERVICE' then 'SERVICE' else 'QUANTITY' end)
       and (p->>'cursor_name' is null or (x.name, x.id) > (p->>'cursor_name', (p->>'cursor_id')::uuid))
     order by x.name, x.id limit v_limit + 1)
  select coalesce(jsonb_agg(inventory.product_json(page, v_role) order by page.name, page.id), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;

-- Entrada, ajuste e recontagem passam por aqui.
create or replace function inventory.lock_for_stock(p_ctx jsonb, p_product uuid, p_expected int)
returns inventory.products language plpgsql security definer set search_path = '' as $$
declare x inventory.products%rowtype;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'inventory.manage');
  select * into x from inventory.products where id = p_product for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.inventory_version <> p_expected then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('resource', 'inventory', 'current_version', x.inventory_version));
  end if;
  if not x.active then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'product_archived')); end if;
  if x.tracking = 'SERVICE' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'service_without_stock')); end if;
  if x.tracking is null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'type', 'reason', 'tracking_pending')); end if;
  update inventory.products set inventory_version = inventory_version + 1, updated_at = now() where id = p_product;
  return x;
end $$;

create or replace function api.imported_product_open(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (p_ctx->>'actor_id')::uuid;
  x inventory.products%rowtype;
  v_qty int := (p->>'counted_quantity')::int;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  perform identity.require_actor(v_actor, 'inventory.manage');
  select * into x from inventory.products where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int or x.inventory_version <> (p->>'expected_inventory_version')::int then
    perform api.fail('VERSION_CONFLICT');
  end if;
  if not x.migration_pending or x.active or x.archived_reason is not null or x.inventory_opening_state <> 'UNKNOWN' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'product_not_pending'));
  end if;
  if p->>'type' not in ('BIKE', 'ACCESSORY', 'SERVICE') or v_qty not between 0 and 200
     or (p->>'type' = 'SERVICE' and v_qty <> 0) then
    perform api.fail('VALIDATION_FAILED');
  end if;

  if p->>'type' = 'SERVICE' then
    update inventory.products set tracking = 'SERVICE', inventory_opening_state = 'CONFIRMED', active = true,
      migration_pending = false, version = version + 1, updated_at = now() where id = p_id;
    perform audit.record(p_ctx, 'product.opened_as_service', 'product', p_id);
    return jsonb_build_object('product_id', p_id, 'inventory_version', x.inventory_version, 'difference', 0);
  end if;

  update inventory.products set tracking = case p->>'type' when 'BIKE' then 'UNIT' else 'QUANTITY' end,
    active = true, migration_pending = false, version = version + 1, updated_at = now() where id = p_id;
  return api.stock_recount(p_ctx, jsonb_build_object('product_id', p_id, 'expected_inventory_version', x.inventory_version,
    'confirm_initial_opening', true, 'counted_quantity', v_qty, 'reason', p->>'reason'));
end $$;

create or replace function api.reservation_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        q sales.quotes; v_pol identity.commercial_policies; v_group uuid; it sales.quote_items; pr inventory.products;
        v_unit uuid; v_avail int;
begin
  select * into q from sales.quotes where id = (p->>'quote_id')::uuid for update;
  if not found or not sales.can_see_quote(v_actor, v_role, q) then perform api.fail('NOT_FOUND'); end if;
  if q.version <> (p->>'quote_version')::int or q.state <> 'DRAFT' then perform api.fail('VERSION_CONFLICT'); end if;
  if q.valid_until <= now() then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'quote_expired')); end if;
  perform inventory.expire_reservations(null);
  if exists (select 1 from inventory.reservation_groups where quote_id = q.id and state in ('ACTIVE', 'COMMITTED')) then
    perform api.fail('OPERATION_IN_PROGRESS', jsonb_build_object('reason', 'already_reserved'));
  end if;
  v_pol := identity.current_policy();
  insert into inventory.reservation_groups (quote_id, quote_version, state, expires_at, owner_id)
  values (q.id, q.version, 'ACTIVE', now() + make_interval(mins => v_pol.reservation_minutes), q.owner_id) returning id into v_group;
  -- Trava produtos em ordem estável para evitar deadlock entre reservas concorrentes.
  perform 1 from inventory.products where id in (select product_id from sales.quote_items where quote_id = q.id) order by id for update;
  for it in select * from sales.quote_items where quote_id = q.id order by position loop
    select * into pr from inventory.products where id = it.product_id;
    if pr.inventory_opening_state <> 'CONFIRMED' then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason', 'opening_not_confirmed', 'product', pr.name)); end if;
    if pr.tracking = 'UNIT' then
      for i in 1..it.quantity loop
        if it.unit_id is not null then
          select id into v_unit from inventory.inventory_units where id = it.unit_id and state = 'IN_STOCK' for update;
        else
          -- Escolha determinística e visível (menor código interno disponível), retornada ao usuário.
          select id into v_unit from inventory.inventory_units where product_id = pr.id and state = 'IN_STOCK'
           order by internal_code limit 1 for update skip locked;
        end if;
        if v_unit is null then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason', 'no_unit_available', 'product', pr.name)); end if;
        update inventory.inventory_units set state = 'RESERVED', version = version + 1, updated_at = now() where id = v_unit;
        insert into inventory.stock_reservations (reservation_group_id, product_id, unit_id, quote_item_id, quantity, state)
        values (v_group, pr.id, v_unit, it.id, 1, 'ACTIVE');
        v_unit := null;
      end loop;
    elsif pr.tracking = 'SERVICE' then
      -- A linha de reserva leva o item ao pedido; não há saldo a comprometer.
      insert into inventory.stock_reservations (reservation_group_id, product_id, quote_item_id, quantity, state)
      values (v_group, pr.id, it.id, it.quantity, 'ACTIVE');
    else
      select on_hand - reserved - committed - inspection - maintenance into v_avail from inventory.quantity_balances where product_id = pr.id;
      if coalesce(v_avail, 0) < it.quantity then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason', 'insufficient_quantity', 'product', pr.name)); end if;
      update inventory.quantity_balances set reserved = reserved + it.quantity where product_id = pr.id;
      insert into inventory.stock_reservations (reservation_group_id, product_id, quote_item_id, quantity, state)
      values (v_group, pr.id, it.id, it.quantity, 'ACTIVE');
    end if;
  end loop;
  perform audit.record(p_ctx, 'reservation.created', 'quote', q.id, jsonb_build_object('group', v_group));
  return jsonb_build_object('id', v_group, 'expires_at', now() + make_interval(mins => v_pol.reservation_minutes));
end $$;

-- Devolver um serviço libera o pedido e o reembolso, sem entrada de estoque.
create or replace function api.order_return_receive(p_ctx jsonb, p_order uuid, p_return uuid, p jsonb) returns jsonb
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
           s.id as reservation_id, s.state as reservation_state, s.quantity as reserved_quantity,
           (select p.tracking = 'SERVICE' from inventory.products p where p.id = i.product_id) as is_service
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

    if not item.is_service then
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
    end if;

    if item.reservation_state='COMMITTED' then
      if item.quantity = item.reserved_quantity then
        update inventory.stock_reservations set state='RELEASED' where id=item.reservation_id;
      else
        update inventory.stock_reservations set quantity=quantity-item.quantity where id=item.reservation_id;
      end if;
    end if;
    if not item.is_service then
      insert into inventory.inventory_movements
        (product_id, unit_id, quantity, quantity_delta, kind, state_from, state_to, cost_snapshot_cents, reason, actor_id, effect_key)
      values (item.product_id, item.unit_id, item.quantity, delta, 'SALE_RETURN',
        case when delta=0 then 'COMMITTED' else 'DELIVERED' end, destination, item.cost_snapshot_cents,
        format('Devolução do pedido #%s', sale.display_number), actor, 'return:'||p_return||':'||item.position);
    end if;
    update sales.return_items set disposition=item.disposition where return_id=p_return and order_item_id=item.order_item_id;
  end loop;
  update inventory.products p set inventory_version=inventory_version+1, updated_at=now()
    where exists (select 1 from sales.return_items ri join sales.order_items i on i.id=ri.order_item_id where ri.return_id=p_return and i.product_id=p.id);
  update sales.returns set received_at=clock_timestamp(), received_by=actor where id=p_return;
  perform audit.record(p_ctx, 'return.received', 'return', p_return,
    jsonb_build_object('order_id', p_order, 'items', p->'items'));
  return jsonb_build_object('id', p_return);
end $$;

-- Serviço não tem custo de mercadoria a informar.
create or replace function api.management_result(p_actor uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_m date := date_trunc('month', p_month)::date; v_from timestamptz; v_to timestamptz;
        v_rev bigint; v_freight bigint; v_orders int; v_cogs bigint; v_unknown int; v_comm bigint; v_cats jsonb;
        v_opex bigint; v_tax bigint; v_fin bigint; v_non bigint; v_cash_out bigint;
begin
  perform identity.require_actor(p_actor, 'finance.read');
  v_from := v_m::timestamp at time zone 'America/Sao_Paulo';
  v_to := (v_m + interval '1 month')::timestamp at time zone 'America/Sao_Paulo';
  select count(*), coalesce(sum(total_cents - freight_cents), 0), coalesce(sum(freight_cents), 0) into v_orders, v_rev, v_freight
    from sales.orders where commercial_state <> 'CANCELLED' and confirmed_at >= v_from and confirmed_at < v_to;
  select coalesce(sum(i.cost_snapshot_cents * i.quantity), 0), count(*) filter (where i.cost_snapshot_cents is null and p.tracking <> 'SERVICE')
    into v_cogs, v_unknown
    from sales.order_items i join sales.orders o on o.id = i.order_id join inventory.products p on p.id = i.product_id
   where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from and o.confirmed_at < v_to;
  select coalesce(sum(e.amount_cents), 0) into v_comm from finance.staff_commission_entries e join sales.orders o on o.id = e.order_id
   where e.state <> 'REVERSED' and o.confirmed_at >= v_from and o.confirmed_at < v_to;
  select coalesce(jsonb_agg(jsonb_build_object('category', c.name, 'kind', c.kind, 'amount_cents', s.total::text) order by c.position), '[]'::jsonb),
         coalesce(sum(s.total) filter (where c.kind = 'OPERATING'), 0), coalesce(sum(s.total) filter (where c.kind = 'TAX'), 0),
         coalesce(sum(s.total) filter (where c.kind = 'FINANCIAL'), 0), coalesce(sum(s.total) filter (where c.kind in ('NON_RESULT', 'COST_OF_GOODS')), 0)
    into v_cats, v_opex, v_tax, v_fin, v_non
    from (select category_id, sum(amount_cents) total from finance.expenses where state = 'OPEN' and competence_month = v_m group by category_id) s
    join finance.expense_categories c on c.id = s.category_id;
  select coalesce(sum(x.amount_cents), 0) into v_cash_out from finance.expense_payments x
   where x.reversed_at is null and x.paid_on >= v_m and x.paid_on < (v_m + interval '1 month')::date;
  return jsonb_build_object('month', v_m, 'orders', v_orders,
    'revenue_cents', v_rev::text, 'freight_cents', v_freight::text,
    'cogs_cents', v_cogs::text, 'cogs_unknown_items', v_unknown,
    'gross_profit_cents', (v_rev - v_cogs)::text,
    'staff_commission_cents', v_comm::text, 'taxes_cents', v_tax::text, 'operating_expenses_cents', v_opex::text,
    'financial_expenses_cents', v_fin::text,
    'result_cents', (v_rev - v_cogs - v_comm - v_tax - v_opex - v_fin)::text,
    'non_result_cents', v_non::text, 'expenses_paid_in_month_cents', v_cash_out::text,
    'by_category', v_cats,
    'completeness', case when v_unknown > 0 then 'PARTIAL' else 'COMPLETE_FOR_RECORDED_FACTS' end,
    'warnings', to_jsonb(array_remove(array[
       case when v_unknown > 0 then 'cost_unknown_for_some_items' end,
       case when v_tax = 0 and v_orders > 0 then 'no_tax_recorded' end,
       'payment_provider_fees_not_integrated'], null)));
end $$;

-- O catálogo da Karen continua só com mercadorias.
create or replace function api.agent_products_search(p_token_hash text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_q text := nullif(btrim(p->>'q'), ''); v_limit int := least(greatest(coalesce((p->>'limit')::int, 10), 1), 30);
        v_only boolean := coalesce((p->>'only_available')::boolean, false);
begin
  perform integrations.agent_require(p_token_hash, 'catalog.read', 'products.search');
  return coalesce((select jsonb_agg(integrations.agent_product_json(x) order by x.name) from (
    select x.* from inventory.products x
     where x.active and x.tracking <> 'SERVICE'
       and (v_q is null or exists (select 1 from regexp_split_to_table(lower(v_q), '\s+') w
             where w <> '' and (lower(x.name) like '%' || w || '%' or lower(coalesce(x.brand, '')) like '%' || w || '%'
                   or lower(coalesce(x.category, '')) like '%' || w || '%' or lower(x.sku) like '%' || w || '%'
                   or lower(coalesce(x.color, '')) like '%' || w || '%')))
       and (p->>'type' is null or x.tracking = case p->>'type' when 'BIKE' then 'UNIT' else 'QUANTITY' end)
       and (not v_only or coalesce((inventory.counts(x)->>'available')::int, 0) > 0)
     order by (v_q is not null and lower(x.name) like '%' || lower(v_q) || '%') desc, x.name
     limit v_limit) x), '[]'::jsonb);
end $$;

create or replace function api.agent_product_get(p_token_hash text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x inventory.products%rowtype;
begin
  perform integrations.agent_require(p_token_hash, 'catalog.read', 'products.get');
  select * into x from inventory.products where id = p_id and active and tracking <> 'SERVICE';
  if not found then perform api.fail('NOT_FOUND'); end if;
  return integrations.agent_product_json(x);
end $$;
