alter table finance.cash_entries
  alter column session_id drop not null,
  add column received_on date,
  add constraint cash_entries_receipt_location check (
    (session_id is not null and received_on is null)
    or (session_id is null and received_on is not null and order_id is not null and direction = 'IN' and kind = 'RECEIPT')
  );

create or replace function api.order_receive(p_ctx jsonb, p_order uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text; o sales.orders%rowtype; v_rec bigint; v_id uuid;
        v_outside boolean := coalesce((p->>'received_outside_cash')::boolean, false);
        v_date date := (p->>'received_on')::date;
        v_amount bigint := (p->>'amount_cents')::bigint;
        v_description text;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  select * into o from sales.orders where id = p_order for update;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> v_actor) then perform api.fail('NOT_FOUND'); end if;
  if o.commercial_state = 'CANCELLED' then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'order_cancelled')); end if;
  if v_amount <= 0 then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_cents', 'reason', 'positive_receipt')); end if;
  if v_outside and (v_date is null or v_date > finance.today_sp()) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'received_on', 'reason', 'receipt_date_invalid'));
  end if;
  select coalesce(sum(amount_cents), 0) into v_rec from finance.cash_entries where order_id = p_order and direction = 'IN' and reversed_at is null;
  if v_rec + v_amount > o.total_cents then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_cents', 'reason', 'exceeds_order_balance', 'open_cents', (o.total_cents - v_rec)::text));
  end if;
  v_description := coalesce(nullif(btrim(p->>'description'), ''), format('Recebimento pedido #%s', o.display_number));
  if v_outside then
    insert into finance.cash_entries (direction, kind, method, installments, amount_cents, description, order_id, created_by, received_on)
    values ('IN', 'RECEIPT', p->>'method', (p->>'installments')::smallint, v_amount, v_description, p_order, v_actor, v_date)
    returning id into v_id;
  else
    v_id := finance.add_cash_entry(v_actor, 'IN', 'RECEIPT', p->>'method', v_amount, v_description, p_order, (p->>'installments')::smallint);
  end if;
  perform audit.record(p_ctx, 'order.received', 'order', p_order, jsonb_build_object('entry_id', v_id, 'amount_cents', p->>'amount_cents',
    'method', p->>'method', 'received_outside_cash', v_outside, 'received_on', v_date));
  return jsonb_build_object('entry_id', v_id, 'received_cents', (v_rec + v_amount)::text, 'open_cents', (o.total_cents - v_rec - (p->>'amount_cents')::bigint)::text);
end $$;

create or replace function api.order_receipts(p_actor uuid, p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o sales.orders%rowtype;
begin
  select * into o from sales.orders where id = p_order;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> p_actor) then perform api.fail('NOT_FOUND'); end if;
  return jsonb_build_object('total_cents', o.total_cents::text,
    'received_cents', (select coalesce(sum(amount_cents), 0) from finance.cash_entries where order_id = p_order and direction = 'IN' and reversed_at is null)::text,
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'method', e.method, 'installments', e.installments,
        'amount_cents', e.amount_cents::text, 'created_at', e.created_at, 'by', pr.name, 'reversed_at', e.reversed_at,
        'received_outside_cash', e.session_id is null, 'received_on', e.received_on,
        'description', case when e.session_id is null then e.description end) order by e.created_at)
      from finance.cash_entries e join identity.profiles pr on pr.id = e.created_by where e.order_id = p_order), '[]'::jsonb));
end $$;

create or replace function api.order_cancel(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; o sales.orders; r record;
begin
  perform identity.require_actor(v_actor, 'crm.manage');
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

create or replace function sales.order_json(o sales.orders, p_role text, p_detail boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'display_number', o.display_number, 'confirmed_at', o.confirmed_at,
    'seller', o.seller_snapshot, 'contact_id', o.contact_id, 'customer', o.customer_snapshot - 'cpf' - 'cnpj',
    'commercial_state', o.commercial_state, 'coverage_state', o.coverage_state, 'delivery_state', o.delivery_state,
    'fiscal_state', o.fiscal_state, 'total_cents', o.total_cents::text, 'quote_id', o.quote_id,
    'item_count', (select sum(quantity) from sales.order_items where order_id = o.id), 'version', o.version,
    'cancelled_reason', o.cancelled_reason,
    'recorded_receipts_cents', (select coalesce(sum(amount_cents), 0)::text from finance.cash_entries
      where order_id = o.id and direction = 'IN' and reversed_at is null))
  || case when not p_detail then '{}'::jsonb else jsonb_build_object(
    'opportunity_id', (select opportunity_id from sales.quotes where id = o.quote_id),
    'items', (select jsonb_agg(jsonb_build_object('position', i.position, 'product_id', i.product_id, 'description', i.description_snapshot,
        'unit_code', u.internal_code, 'serial_number', u.serial_normalized, 'quantity', i.quantity,
        'unit_price_cents', i.unit_price_cents::text, 'discount_cents', i.discount_cents::text,
        'line_total_cents', (i.unit_price_cents * i.quantity - i.discount_cents)::text)
        || case when p_role = 'OWNER' then jsonb_build_object('cost_snapshot_cents', i.cost_snapshot_cents::text) else '{}'::jsonb end
        order by i.position) from sales.order_items i left join inventory.inventory_units u on u.id = i.unit_id where i.order_id = o.id),
    'allocations', (select jsonb_agg(jsonb_build_object('id', a.id, 'position', a.position, 'mode', a.approved_method,
        'installment_count', a.requested_installment_count, 'principal_cents', a.principal_cents::text, 'due_date', a.due_date, 'state', a.state)
        order by a.position) from finance.payment_allocations a where a.order_id = o.id))
  || case when p_role = 'OWNER' then jsonb_build_object('customer_document', coalesce(o.customer_snapshot->>'cpf', o.customer_snapshot->>'cnpj'),
       'commission_target_cents', o.commission_target_cents::text) else '{}'::jsonb end
  end
$$;

create or replace function api.cash_entry_reverse(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text; e finance.cash_entries%rowtype; s finance.cash_sessions%rowtype; v_order_id uuid;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  select order_id into v_order_id from finance.cash_entries where id = p_id and session_id is null;
  if found then
    perform identity.require_actor(v_actor, 'finance.manage');
    perform 1 from sales.orders where id = v_order_id for update;
  end if;
  select * into e from finance.cash_entries where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  select * into s from finance.cash_sessions where id = e.session_id;
  if s.closed_at is not null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'cash_closed')); end if;
  if e.reversed_at is not null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'already_reversed')); end if;
  if v_role <> 'OWNER' and e.created_by <> v_actor then perform api.fail('PERMISSION_DENIED'); end if;
  update finance.cash_entries set reversed_at = now(), reversed_by = v_actor, reversed_reason = btrim(p->>'reason') where id = p_id;
  perform audit.record(p_ctx, 'cash.entry_reversed', 'cash_entry', p_id, p);
  return jsonb_build_object('id', p_id, 'reversed', true);
end $$;
