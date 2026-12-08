create table finance.receivables (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  position smallint not null,
  installments smallint not null,
  contact_id uuid not null references crm.contacts(id),
  order_id uuid references sales.orders(id),
  description text not null check (length(btrim(description)) between 1 and 200),
  document_number text,
  category text,
  preferred_method text,
  issued_on date not null,
  due_on date not null,
  amount_cents bigint not null check (amount_cents > 0),
  cancelled_at timestamptz,
  cancellation_reason text,
  version integer not null default 1,
  created_by uuid not null references identity.profiles(id),
  unique (batch_id, position),
  check (position between 1 and installments and installments between 1 and 48)
);
create index receivables_due on finance.receivables (due_on, id);
create index receivables_order on finance.receivables (order_id) where order_id is not null;
alter table finance.receivables enable row level security;
revoke all on finance.receivables from public, anon, authenticated, ninebike_api;

alter table finance.cash_entries add column receivable_id uuid references finance.receivables(id);
create index cash_entries_receivable on finance.cash_entries (receivable_id) where receivable_id is not null;
alter table finance.cash_entries drop constraint cash_entries_receipt_location,
  add constraint cash_entries_receipt_location check (
    (session_id is not null and received_on is null and receivable_id is null)
    or (session_id is null and received_on is not null and (order_id is not null or receivable_id is not null)
        and direction = 'IN' and kind = 'RECEIPT')
  );

create function finance.check_scheduled_receipt() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.order_id is not null and new.direction = 'IN' and new.kind = 'RECEIPT'
      and new.receivable_id is null and exists (select 1 from finance.receivables where order_id = new.order_id) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'receive_by_installment'));
  end if;
  return new;
end $$;
create trigger cash_entry_scheduled_receipt before insert on finance.cash_entries
for each row execute function finance.check_scheduled_receipt();

create function finance.refresh_receivable_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  update finance.receivables set version = version + 1 where id = new.receivable_id;
  return new;
end $$;
create trigger cash_entry_receivable_reverse after update of reversed_at on finance.cash_entries
for each row when (new.receivable_id is not null and old.reversed_at is distinct from new.reversed_at)
execute function finance.refresh_receivable_version();

create function api.receivable_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  v_contact uuid := (p->>'contact_id')::uuid;
  v_order_id uuid := (p->>'order_id')::uuid;
  v_order sales.orders%rowtype;
  v_batch uuid := gen_random_uuid();
  v_total bigint := (p->>'amount_cents')::bigint;
  v_count int := (p->>'installments')::int;
  v_due date := (p->>'due_on')::date;
  v_issued date := (p->>'issued_on')::date;
  v_step int := case p->>'frequency' when 'QUARTERLY' then 3 when 'SEMIANNUAL' then 6 when 'ANNUAL' then 12 else 1 end;
  v_order_description text;
begin
  perform identity.require_actor(actor, 'finance.operate');
  if v_order_id is not null then
    select * into v_order from sales.orders where id = v_order_id for update;
    if not found then perform api.fail('NOT_FOUND'); end if;
    if v_order.commercial_state <> 'CONFIRMED' or v_order.coverage_state <> 'NONE'
       or exists (select 1 from finance.receivables where order_id = v_order_id)
       or exists (select 1 from finance.cash_entries where order_id = v_order_id and direction = 'IN' and reversed_at is null) then
      perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'order_unavailable_for_schedule'));
    end if;
    v_contact := v_order.contact_id;
    v_total := v_order.total_cents;
    v_order_description := format('Pedido #%s', v_order.display_number);
  end if;
  if not exists (select 1 from crm.contacts c join crm.contact_roles r on r.contact_id = c.id
      where c.id = v_contact and c.merged_into_id is null and r.role = 'CUSTOMER' and r.active) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'contact_id', 'reason', 'unknown'));
  end if;
  if v_total < v_count then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'installments', 'reason', 'installments_exceed_cents')); end if;
  if v_due < v_issued then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'due_on', 'reason', 'due_before_issued')); end if;
  insert into finance.receivables (batch_id, position, installments, contact_id, order_id, description, document_number, category,
      preferred_method, issued_on, due_on, amount_cents, created_by)
  select v_batch, i + 1, v_count, v_contact, v_order_id, coalesce(nullif(btrim(p->>'description'), ''), v_order_description),
    p->>'document_number', p->>'category', p->>'method', v_issued,
    case p->>'frequency' when 'WEEKLY' then v_due + i * 7 when 'BIWEEKLY' then v_due + i * 14
      else (v_due + make_interval(months => i * v_step))::date end,
    v_total / v_count + case when i = 0 then v_total % v_count else 0 end, actor
  from generate_series(0, v_count - 1) as i;
  perform audit.record(p_ctx, 'receivable.created', 'receivable_batch', v_batch,
    jsonb_build_object('order_id', v_order_id, 'installments', v_count, 'amount_cents', v_total::text));
  return jsonb_build_object('batch_id', v_batch, 'installments', v_count, 'amount_cents', v_total::text);
end $$;

create function api.receivable_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 100);
  v_q text := nullif(lower(p->>'q'), '');
  v_state text := p->>'state';
  v_rows jsonb;
  v_more boolean;
begin
  perform identity.require_actor(p_actor, 'finance.read');
  with filtered as (
    select r.*, c.name as customer_name, o.display_number as order_number,
      coalesce(m.received, 0) as received,
      case when r.cancelled_at is not null or o.commercial_state = 'CANCELLED' then 'CANCELLED'
        when coalesce(m.received, 0) = r.amount_cents then 'PAID'
        when r.due_on < (now() at time zone 'America/Sao_Paulo')::date then 'OVERDUE'
        when coalesce(m.received, 0) > 0 then 'PARTIAL'
        else 'OPEN' end as state
    from finance.receivables r
    join crm.contacts c on c.id = r.contact_id
    left join sales.orders o on o.id = r.order_id
    left join lateral (select sum(e.amount_cents) as received from finance.cash_entries e
      where e.receivable_id = r.id and e.reversed_at is null) m on true
    where (p->>'from' is null or r.due_on >= (p->>'from')::date)
      and (p->>'order_id' is null or r.order_id = (p->>'order_id')::uuid)
      and (p->>'to' is null or r.due_on <= (p->>'to')::date)
      and (p->>'method' is null or r.preferred_method = p->>'method')
      and (p->>'after_due' is null or (r.due_on, r.id) > ((p->>'after_due')::date, (p->>'after_id')::uuid))
      and (v_q is null or strpos(lower(c.name), v_q) > 0 or strpos(lower(r.description), v_q) > 0
        or strpos(lower(r.document_number), v_q) > 0 or o.display_number::text = ltrim(v_q, '#'))
  ), selected as (
    select f.* from filtered f
    where v_state is null or f.state = v_state or (v_state = 'OPEN' and f.state in ('PARTIAL', 'OVERDUE'))
    order by f.due_on, f.id limit v_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'contact_id', x.contact_id, 'customer_name', x.customer_name, 'order_id', x.order_id, 'order_number', x.order_number,
    'position', x.position, 'installments', x.installments, 'description', x.description, 'document_number', x.document_number,
    'category', x.category, 'preferred_method', x.preferred_method, 'issued_on', x.issued_on, 'due_on', x.due_on,
    'amount_cents', x.amount_cents::text, 'received_cents', x.received::text,
    'open_cents', case when x.state = 'CANCELLED' then '0' else (x.amount_cents - x.received)::text end,
    'state', x.state, 'version', x.version, 'cancellation_reason', x.cancellation_reason,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'amount_cents', e.amount_cents::text,
      'received_on', e.received_on, 'method', e.method, 'note', e.description, 'by', actor.name,
      'reversed_at', e.reversed_at, 'reversed_reason', e.reversed_reason) order by e.created_at, e.id)
      from finance.cash_entries e join identity.profiles actor on actor.id = e.created_by where e.receivable_id = x.id), '[]'::jsonb)
    ) order by x.due_on, x.id), '[]'::jsonb), count(*) > v_limit into v_rows, v_more from selected x;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;

create function api.receivable_pay(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  r finance.receivables%rowtype;
  v_order_id uuid;
  v_amount bigint := (p->>'amount_cents')::bigint;
  v_date date := (p->>'received_on')::date;
  v_received bigint;
  v_entry uuid;
begin
  perform identity.require_actor(actor, 'finance.operate');
  select order_id into v_order_id from finance.receivables where id = p_id;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if v_order_id is not null then
    perform 1 from sales.orders where id = v_order_id and commercial_state = 'CONFIRMED' and coverage_state = 'NONE' for update;
    if not found then perform api.fail('VERSION_CONFLICT'); end if;
  end if;
  select * into r from finance.receivables where id = p_id for update;
  if r.cancelled_at is not null or r.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if v_date > finance.today_sp() then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'received_on', 'reason', 'receipt_date_invalid')); end if;
  select coalesce(sum(amount_cents), 0) into v_received from finance.cash_entries where receivable_id = p_id and reversed_at is null;
  if v_amount <= 0 or v_amount > r.amount_cents - v_received then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_cents', 'reason', 'exceeds_open_amount'));
  end if;
  insert into finance.cash_entries (direction, kind, method, amount_cents, description, order_id, receivable_id, created_by, received_on)
    values ('IN', 'RECEIPT', p->>'method', v_amount, coalesce(p->>'note', r.description), v_order_id, p_id, actor, v_date)
    returning id into v_entry;
  update finance.receivables set version = version + 1 where id = p_id;
  perform audit.record(p_ctx, 'receivable.paid', 'receivable', p_id,
    jsonb_build_object('entry_id', v_entry, 'amount_cents', v_amount::text, 'received_on', v_date));
  return jsonb_build_object('entry_id', v_entry, 'version', r.version + 1);
end $$;

create function api.receivable_cancel(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r finance.receivables%rowtype;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'finance.manage');
  select * into r from finance.receivables where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if r.cancelled_at is not null or r.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if r.order_id is not null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'cancel_at_order')); end if;
  if exists (select 1 from finance.cash_entries where receivable_id = p_id and reversed_at is null) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'has_payments_use_refund_flow'));
  end if;
  update finance.receivables set cancelled_at = now(), cancellation_reason = p->>'reason', version = version + 1 where id = p_id;
  perform audit.record(p_ctx, 'receivable.cancelled', 'receivable', p_id, jsonb_build_object('reason', p->>'reason'));
  return jsonb_build_object('id', p_id, 'version', r.version + 1);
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
      from finance.cash_entries e join identity.profiles pr on pr.id = e.created_by where e.order_id = p_order), '[]'::jsonb));
end $$;

revoke all on function finance.check_scheduled_receipt(), finance.refresh_receivable_version() from public, anon, authenticated, ninebike_api;
revoke all on function api.receivable_list(uuid, jsonb), api.receivable_create(jsonb, jsonb),
  api.receivable_pay(jsonb, uuid, jsonb), api.receivable_cancel(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.receivable_list(uuid, jsonb), api.receivable_create(jsonb, jsonb),
  api.receivable_pay(jsonb, uuid, jsonb), api.receivable_cancel(jsonb, uuid, jsonb) to ninebike_api;
