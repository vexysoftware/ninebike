create table sales.return_refunds (
  return_id uuid primary key references sales.returns(id),
  amount_cents bigint not null check (amount_cents > 0),
  method text not null check (method in ('CASH','PIX','DEBIT','CREDIT','TRANSFER','BOLETO','OTHER')),
  cash_entry_id uuid unique references finance.cash_entries(id),
  reference text check (length(btrim(reference)) between 1 and 200),
  recorded_by uuid not null references identity.profiles(id),
  recorded_at timestamptz not null default now(),
  check (cash_entry_id is not null or reference is not null)
);
alter table sales.return_refunds enable row level security;
revoke all on sales.return_refunds from public, anon, authenticated, ninebike_api;

create function sales.return_value(p_return uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(i.unit_price_cents * ri.quantity
    - div(i.discount_cents::numeric * (previous.quantity + ri.quantity), i.quantity)
    + div(i.discount_cents::numeric * previous.quantity, i.quantity)), 0)::bigint
  from sales.return_items ri join sales.order_items i on i.id=ri.order_item_id
  join sales.returns r on r.id=ri.return_id
  cross join lateral (
    select coalesce(sum(other.quantity),0) as quantity
    from sales.return_items other join sales.returns earlier on earlier.id=other.return_id
    where other.order_item_id=i.id and earlier.received_at is not null
      and (earlier.received_at, earlier.id) < (r.received_at, r.id)
  ) previous
  where ri.return_id=p_return and r.received_at is not null
$$;

create function api.order_return_refund(p_ctx jsonb, p_order uuid, p_return uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid; sale sales.orders; request sales.returns;
        paid bigint; refunded bigint; amount bigint; entry uuid; method text:=p->>'method';
        reference text:=nullif(btrim(p->>'reference'),'');
begin
  perform identity.require_actor(actor, 'finance.manage');
  select * into sale from sales.orders where id=p_order for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  select * into request from sales.returns where id=p_return and order_id=p_order for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if request.received_at is null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason','return_not_received')); end if;
  if exists (select 1 from sales.return_refunds where return_id=p_return) then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason','return_already_refunded'));
  end if;
  select coalesce(sum(amount_cents),0) into paid from finance.cash_entries
    where order_id=p_order and direction='IN' and reversed_at is null;
  if sale.coverage_state <> 'NONE' or paid <> sale.total_cents or sale.commercial_state='CANCELLED' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason','return_requires_paid_order'));
  end if;
  amount:=sales.return_value(p_return);
  select coalesce(sum(f.amount_cents),0) into refunded from sales.return_refunds f
    join sales.returns r on r.id=f.return_id where r.order_id=p_order;
  if amount<=0 or amount>paid-refunded then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason','return_refund_balance'));
  end if;
  if (p->>'from_cash')::boolean then
    if method<>'CASH' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field','method','reason','return_cash_method')); end if;
    entry:=finance.add_cash_entry(actor, 'OUT', 'OTHER', 'CASH', amount, format('Reembolso pedido #%s', sale.display_number), p_order);
  elsif reference is null then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field','reference','reason','required'));
  end if;
  insert into sales.return_refunds (return_id, amount_cents, method, recorded_by, cash_entry_id, reference)
    values (p_return, amount, method, actor, entry, reference);
  perform audit.record(p_ctx, 'return.refund_recorded', 'return', p_return,
    jsonb_build_object('order_id', p_order, 'amount_cents', amount::text, 'method', method, 'cash_entry_id', entry));
  return jsonb_build_object('id', p_return, 'amount_cents', amount::text);
end $$;
revoke all on function sales.return_value(uuid), api.order_return_refund(jsonb, uuid, uuid, jsonb) from public, anon, authenticated, ninebike_api;
grant execute on function api.order_return_refund(jsonb, uuid, uuid, jsonb) to ninebike_api;

create function finance.guard_return_refund_entries() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.order_id is null then return new; end if;
  perform 1 from sales.orders where id=old.order_id for update;
  if exists (select 1 from sales.return_refunds f join sales.returns r on r.id=f.return_id
    where r.order_id=old.order_id and (old.direction='IN' or f.cash_entry_id=old.id)) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason','entry_has_return_refund'));
  end if;
  return new;
end $$;
revoke all on function finance.guard_return_refund_entries() from public, anon, authenticated, ninebike_api;
create trigger cash_entry_guard_return_refunds before update of reversed_at on finance.cash_entries
for each row when (old.reversed_at is distinct from new.reversed_at)
execute function finance.guard_return_refund_entries();

create or replace function api.cash_entry_reverse(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text; e finance.cash_entries%rowtype; s finance.cash_sessions%rowtype; v_order_id uuid;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  select order_id into v_order_id from finance.cash_entries where id = p_id;
  if v_order_id is not null then perform 1 from sales.orders where id = v_order_id for update; end if;
  select * into e from finance.cash_entries where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if e.session_id is null then perform identity.require_actor(v_actor, 'finance.manage'); end if;
  select * into s from finance.cash_sessions where id = e.session_id;
  if s.closed_at is not null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'cash_closed')); end if;
  if e.reversed_at is not null then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'already_reversed')); end if;
  if v_role <> 'OWNER' and e.created_by <> v_actor then perform api.fail('PERMISSION_DENIED'); end if;
  update finance.cash_entries set reversed_at = now(), reversed_by = v_actor, reversed_reason = btrim(p->>'reason') where id = p_id;
  perform audit.record(p_ctx, 'cash.entry_reversed', 'cash_entry', p_id, p);
  return jsonb_build_object('id', p_id, 'reversed', true);
end $$;


create or replace function api.order_return_list(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api.order_get(p_actor, p_id);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', r.id, 'reason', r.reason, 'created_at', r.created_at, 'created_by', pr.name,
    'refund_value_cents', case when r.received_at is not null then sales.return_value(r.id)::text end,
    'refund', (select jsonb_build_object('amount_cents',f.amount_cents::text,'method',f.method,'reference',f.reference,
         'recorded_at',f.recorded_at,'from_cash',f.cash_entry_id is not null) from sales.return_refunds f where f.return_id=r.id),
    'received_at', r.received_at, 'received_by', (select name from identity.profiles where id=r.received_by),
    'cancelled_at', r.cancelled_at, 'cancellation_reason', r.cancellation_reason,
    'items', (select jsonb_agg(jsonb_build_object('position', i.position,
      'disposition', ri.disposition, 'description', i.description_snapshot, 'quantity', ri.quantity, 'serial_number', u.serial_normalized) order by i.position)
      from sales.return_items ri join sales.order_items i on i.id = ri.order_item_id
      left join inventory.inventory_units u on u.id = i.unit_id where ri.return_id = r.id)
  ) order by r.created_at desc, r.id) from sales.returns r join identity.profiles pr on pr.id = r.created_by
  where r.order_id = p_id), '[]'::jsonb);
end $$;
create or replace function api.order_receipts(p_actor uuid, p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o sales.orders%rowtype;
begin
  select * into o from sales.orders where id = p_order;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> p_actor) then perform api.fail('NOT_FOUND'); end if;
  return jsonb_build_object('total_cents', o.total_cents::text,
    'scheduled', exists (select 1 from finance.receivables where order_id = p_order),
    'received_cents', (select coalesce(sum(amount_cents), 0) from finance.cash_entries where order_id = p_order and direction = 'IN' and reversed_at is null)::text,
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'method', e.method, 'installments', e.installments,
        'amount_cents', e.amount_cents::text, 'created_at', e.created_at, 'by', pr.name, 'reversed_at', e.reversed_at,
        'received_outside_cash', e.session_id is null, 'received_on', e.received_on,
        'description', case when e.session_id is null then e.description end) order by e.created_at)
      from finance.cash_entries e join identity.profiles pr on pr.id = e.created_by where e.order_id = p_order and e.direction='IN'), '[]'::jsonb));
end $$;
