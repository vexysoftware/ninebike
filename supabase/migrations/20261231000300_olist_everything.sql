-- Dados do Olist em todas as áreas: saldo igual ao de lá (inclusive negativo) e registros para consulta.

-- ---------------------------------------------------------------- estoque
-- No Olist a loja vende sem lançar a entrada. O saldo trazido de lá pode ser negativo e não impede a venda.
alter table inventory.quantity_balances add column allow_negative boolean not null default false;
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'inventory.quantity_balances'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%on_hand%' loop
    execute format('alter table inventory.quantity_balances drop constraint %I', c.conname);
  end loop;
end $$;
alter table inventory.quantity_balances
  add constraint quantity_balances_not_negative check (allow_negative or on_hand >= 0),
  add constraint quantity_balances_within_stock check (allow_negative or reserved + committed + inspection + maintenance <= on_hand);

-- Bicicleta controlada por quantidade, como no Olist, sem número de série por peça.
create function inventory.sold_as_bike(p inventory.products) returns boolean
language sql immutable set search_path = '' as $$ select coalesce(p.tracking, '') = 'QUANTITY' and p.name ~* '^\s*bicicleta' $$;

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
      select jsonb_build_object('known', true, 'allow_negative', coalesce(b.allow_negative, false), 'physical_on_hand', coalesce(b.on_hand, 0),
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
    'is_bike', p.tracking = 'UNIT' or inventory.sold_as_bike(p),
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
       and (p->>'type' is null or case when x.tracking = 'SERVICE' then 'SERVICE' when x.tracking = 'UNIT' or inventory.sold_as_bike(x) then 'BIKE' else 'ACCESSORY' end = p->>'type')
       and (p->>'cursor_name' is null or (x.name, x.id) > (p->>'cursor_name', (p->>'cursor_id')::uuid))
     order by x.name, x.id limit v_limit + 1)
  select coalesce(jsonb_agg(inventory.product_json(page, v_role) order by page.name, page.id), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;

create or replace function api.reservation_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        q sales.quotes; v_pol identity.commercial_policies; v_group uuid; it sales.quote_items; pr inventory.products;
        v_unit uuid; v_avail int; v_free boolean;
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
      select on_hand - reserved - committed - inspection - maintenance, allow_negative into v_avail, v_free from inventory.quantity_balances where product_id = pr.id;
      if not coalesce(v_free, false) and coalesce(v_avail, 0) < it.quantity then perform api.fail('RESERVATION_CONFLICT', jsonb_build_object('reason', 'insufficient_quantity', 'product', pr.name)); end if;
      update inventory.quantity_balances set reserved = reserved + it.quantity where product_id = pr.id;
      insert into inventory.stock_reservations (reservation_group_id, product_id, quote_item_id, quantity, state)
      values (v_group, pr.id, it.id, it.quantity, 'ACTIVE');
    end if;
  end loop;
  perform audit.record(p_ctx, 'reservation.created', 'quote', q.id, jsonb_build_object('group', v_group));
  return jsonb_build_object('id', v_group, 'expires_at', now() + make_interval(mins => v_pol.reservation_minutes));
end $$;

-- Para a Karen, saldo zerado ou negativo vindo do Olist é estoque não confirmado: ela confere com o vendedor.
create or replace function integrations.agent_product_json(p inventory.products) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku,
    'type', case when p.tracking = 'UNIT' or inventory.sold_as_bike(p) then 'BIKE' else 'ACCESSORY' end,
    'brand', p.brand, 'category', p.category, 'size', p.size, 'color', p.color,
    'variant_description', p.variant_description, 'warranty_note', p.warranty_note,
    'price_cents', case when p.sale_price_cents is null then null else p.sale_price_cents::text end,
    'price_display', case when p.sale_price_cents is null then null
       else 'R$ ' || replace(replace(replace(to_char(p.sale_price_cents / 100.0, 'FM999G999G990D00'), ',', '#'), '.', ','), '#', '.') end,
    'stock', (select case when (c->>'known')::boolean
         and not (coalesce((c->>'allow_negative')::boolean, false) and (c->>'available')::int <= 0)
       then jsonb_build_object('known', true, 'available', (c->>'available')::int, 'in_stock', (c->>'available')::int > 0)
       else jsonb_build_object('known', false, 'available', null, 'in_stock', null) end from inventory.counts(p) c))
$$;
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
       and (p->>'type' is null or (x.tracking = 'UNIT' or inventory.sold_as_bike(x)) = (p->>'type' = 'BIKE'))
       and (not v_only or coalesce((inventory.counts(x)->>'available')::int, 0) > 0)
     order by (v_q is not null and lower(x.name) like '%' || lower(v_q) || '%') desc, x.name
     limit v_limit) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- registros do Olist para consulta
-- Títulos, caixa, comissões, notas, devoluções, propostas e assuntos como estavam no Olist.
-- Não entram no financeiro nem no fiscal do Ninebike: aqui ninguém recebe, paga ou emite.
create table integrations.olist_records (
  kind text not null check (kind in ('RECEIVABLE', 'CASH', 'COMMISSION', 'INVOICE', 'PURCHASE_INVOICE', 'RETURN', 'QUOTE', 'CRM')),
  external_id text not null check (btrim(external_id) <> ''),
  number text,
  happened_on date,
  due_on date,
  external_contact_id text,
  party_name text,
  description text,
  status text,
  amount_cents bigint,
  source jsonb not null,
  imported_at timestamptz not null default now(),
  primary key (kind, external_id)
);
create index olist_records_date on integrations.olist_records (kind, happened_on desc, external_id desc);
alter table integrations.olist_records enable row level security;
revoke all on integrations.olist_records from public, anon, authenticated, ninebike_api;
create index olist_order_history_contact on integrations.olist_order_history (external_contact_id, ordered_on);

create function api.olist_record_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_kind text := p->>'kind';
  v_q text := lower(nullif(btrim(p->>'q'), ''));
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100);
  v_role text; v_rows jsonb; v_more boolean; v_count bigint; v_total bigint;
begin
  v_role := identity.require_actor(p_actor, case when v_kind in ('CRM', 'QUOTE', 'RETURN') then 'crm.read' else 'finance.read' end);
  -- O acerto de comissão de cada vendedor fica com o proprietário.
  if v_kind = 'COMMISSION' and v_role <> 'OWNER' then perform api.fail('PERMISSION_DENIED'); end if;
  select count(*), coalesce(sum(r.amount_cents), 0) into v_count, v_total from integrations.olist_records r
   where r.kind = v_kind and (v_q is null or r.number = ltrim(v_q, '#') or strpos(lower(r.party_name), v_q) > 0 or strpos(lower(r.description), v_q) > 0);
  with page as (
    select r.external_id, r.number, r.happened_on, r.due_on, r.party_name, r.description, r.status, r.amount_cents::text, i.contact_id
      from integrations.olist_records r
      left join integrations.olist_contact_import i on i.external_id = r.external_contact_id
     where r.kind = v_kind
       and (v_q is null or r.number = ltrim(v_q, '#') or strpos(lower(r.party_name), v_q) > 0 or strpos(lower(r.description), v_q) > 0)
       and (p->>'before_id' is null or (coalesce(r.happened_on, '0001-01-01'::date), r.external_id) < ((p->>'before_date')::date, p->>'before_id'))
     order by coalesce(r.happened_on, '0001-01-01'::date) desc, r.external_id desc limit v_limit + 1)
  select coalesce(jsonb_agg(to_jsonb(page) order by coalesce(happened_on, '0001-01-01'::date) desc, external_id desc), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - v_limit; end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more, 'count', v_count, 'total_cents', v_total::text);
end $$;
revoke all on function api.olist_record_list(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.olist_record_list(uuid, jsonb) to ninebike_api;

-- ---------------------------------------------------------------- venda da Karen lançada no Olist
-- O Olist guarda só o dia do pedido: a venda vale até o fim dele.
create function integrations.olist_sold_at(p_day date) returns timestamptz
language sql immutable set search_path = '' as $$ select ((p_day + 1)::timestamp at time zone 'America/Sao_Paulo') - interval '1 second' $$;

-- A venda é da Karen quando o celular do cliente cadastrado é o mesmo da conversa: primeira compra em até 90 dias.
create function integrations.karen_olist_sales() returns table (external_id text, order_number text, contact_id uuid, customer_name text,
  sold_at timestamptz, total_cents bigint, kind text, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select distinct on (b.external_id) b.external_id, b.order_number, c.id, c.name, b.sold_at, b.total_cents, s.kind, s.occurred_at
    from integrations.whatsapp_lead_signals s
    join crm.contacts c on c.mobile_e164 = s.mobile_e164 and c.merged_into_id is null
     and exists (select 1 from crm.contact_roles r where r.contact_id = c.id and r.role = 'CUSTOMER' and r.active)
     and not exists (select 1 from crm.contacts y where y.mobile_e164 = c.mobile_e164 and y.merged_into_id is null and y.id <> c.id)
    cross join lateral (
      select h.external_id, h.order_number, h.total_cents, integrations.olist_sold_at(h.ordered_on) sold_at
        from integrations.olist_contact_import i join integrations.olist_order_history h on h.external_contact_id = i.external_id
       where i.contact_id = c.id and h.status <> 'Cancelado' and integrations.olist_sold_at(h.ordered_on) >= s.occurred_at
       order by h.ordered_on, h.external_id limit 1) b
   where s.kind <> 'WORKSHOP' and b.sold_at < s.occurred_at + interval '90 days'
     and not exists (select 1 from sales.orders o where o.contact_id = c.id and o.commercial_state <> 'CANCELLED'
       and o.confirmed_at >= s.occurred_at and o.confirmed_at < b.sold_at)
   order by b.external_id, s.occurred_at desc
$$;
create or replace function integrations.order_from_karen(o sales.orders) returns boolean
language sql stable security definer set search_path = '' as $$
  select o.commercial_state <> 'CANCELLED'
    and exists (select 1 from crm.contacts c join crm.contact_roles r on r.contact_id = c.id and r.role = 'CUSTOMER' and r.active
      where c.id = o.contact_id and c.merged_into_id is null and c.mobile_e164 = o.customer_snapshot->>'mobile'
        and not exists (select 1 from crm.contacts y where y.mobile_e164 = c.mobile_e164 and y.merged_into_id is null and y.id <> c.id))
    and exists (select 1 from integrations.whatsapp_lead_signals s
      where s.mobile_e164 = o.customer_snapshot->>'mobile' and s.kind <> 'WORKSHOP'
        and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
        and not exists (select 1 from sales.orders e where e.contact_id = o.contact_id and e.commercial_state <> 'CANCELLED'
          and e.confirmed_at >= s.occurred_at and (e.confirmed_at, e.id) < (o.confirmed_at, o.id))
        and not exists (select 1 from integrations.olist_contact_import i join integrations.olist_order_history h on h.external_contact_id = i.external_id
          where i.contact_id = o.contact_id and h.status <> 'Cancelado' and integrations.olist_sold_at(h.ordered_on) >= s.occurred_at
            and integrations.olist_sold_at(h.ordered_on) < o.confirmed_at))
$$;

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
    select o.id as order_id, o.display_number::text as number, 'NINEBIKE' as origin, o.contact_id, o.confirmed_at,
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
      and integrations.order_from_karen(o)
    union all
    select null, k.order_number, 'OLIST', k.contact_id, k.sold_at, k.customer_name, k.total_cents::text, k.kind, k.occurred_at
    from integrations.karen_olist_sales() k where k.sold_at >= v_from and k.sold_at < v_to
  )
  select jsonb_build_object(
    'contacts', coalesce((select jsonb_agg(m order by m.occurred_at desc, m.contact_id) from matched m), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(o order by o.confirmed_at desc, o.number desc) from sales o), '[]'::jsonb)
  ) into result;
  return result;
end $$;

create or replace function api.dashboard(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor); v_owner boolean; v_from timestamptz; v_prev timestamptz;
begin
  v_owner := v_role in ('OWNER', 'MANAGER');
  v_from := date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_prev := (date_trunc('month', now() at time zone 'America/Sao_Paulo') - interval '1 month') at time zone 'America/Sao_Paulo';
  return jsonb_build_object(
    'month', (select jsonb_build_object('orders', count(*), 'total_cents', coalesce(sum(total_cents), 0)::text,
                'average_cents', coalesce(round(avg(total_cents)), 0)::bigint::text)
              from sales.orders where commercial_state <> 'CANCELLED' and confirmed_at >= v_from and (v_owner or owner_id = p_actor)),
    'previous_month', (select jsonb_build_object('orders', count(*), 'total_cents', coalesce(sum(total_cents), 0)::text)
              from sales.orders where commercial_state <> 'CANCELLED' and confirmed_at >= v_prev and confirmed_at < v_from
                and (v_owner or owner_id = p_actor)),
    'ranking', case when v_owner then coalesce((select jsonb_agg(x order by (x->>'total')::bigint desc) from (
                select jsonb_build_object('seller_name', pr.name, 'orders', count(o.id), 'total', coalesce(sum(o.total_cents), 0)::text) x
                  from identity.profiles pr join sales.orders o on o.owner_id = pr.id
                 where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from group by pr.id, pr.name) t), '[]'::jsonb) end,
    'my_commission_cents', (select coalesce(sum(e.amount_cents), 0)::text from finance.staff_commission_entries e
              join sales.orders o on o.id = e.order_id where e.seller_id = p_actor and e.state <> 'REVERSED' and o.confirmed_at >= v_from),
    'commission_configured', exists (select 1 from finance.staff_commission_rules),
    -- Saldo trazido do Olist só avisa quando há mínimo definido: negativo ali é entrada não lançada.
    'low_stock', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'available', k.available,
                 'minimum', coalesce(x.minimum_stock, 0)) order by x.name)
              from inventory.products x left join inventory.quantity_balances b on b.product_id = x.id
              cross join lateral (select case when x.tracking = 'UNIT'
                  then (select count(*)::int from inventory.inventory_units u where u.product_id = x.id and u.state = 'IN_STOCK')
                  else coalesce(b.on_hand - b.reserved - b.committed - b.inspection - b.maintenance, 0) end as available) k
             where x.active and x.tracking in ('UNIT', 'QUANTITY') and x.inventory_opening_state = 'CONFIRMED'
               and k.available <= coalesce(x.minimum_stock, 0)
               and (not coalesce(b.allow_negative, false) or (x.minimum_stock > 0 and k.available >= 0))), '[]'::jsonb),
    'active_reservations', (select count(*) from inventory.reservation_groups g join sales.quotes q on q.id = g.quote_id
              where g.state = 'ACTIVE' and g.expires_at > now() and (v_owner or q.owner_id = p_actor)),
    'fiscal_pending_review', case when v_owner then (select count(*) from fiscal.fiscal_documents where review_state in ('DRAFT', 'INVALID', 'READY_FOR_REVIEW')) end,
    'new_leads_7d', (select count(*) from crm.opportunities o where o.created_at > now() - interval '7 days'
              and o.source in ('landing', 'whatsapp_ai') and (v_owner or o.owner_id = p_actor)),
    -- Até o corte, a loja vende nos dois sistemas: o mês soma o histórico do Olist com os pedidos do Ninebike.
    'months', case when v_role = 'OWNER' then (
      select jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'orders', n.orders + h.orders,
          'total_cents', (n.total + h.total)::text, 'without_total', h.without_total) order by m)
        from generate_series(date_trunc('month', finance.today_sp()::timestamp) - interval '11 months', date_trunc('month', finance.today_sp()::timestamp), interval '1 month') m
        cross join lateral (select count(*) orders, coalesce(sum(o.total_cents), 0) total from sales.orders o
          where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= m at time zone 'America/Sao_Paulo'
            and o.confirmed_at < (m + interval '1 month') at time zone 'America/Sao_Paulo') n
        cross join lateral (select count(*) orders, coalesce(sum(x.total_cents), 0) total, count(*) filter (where x.total_cents is null) without_total
          from integrations.olist_order_history x where x.status <> 'Cancelado' and x.ordered_on >= m::date and x.ordered_on < (m + interval '1 month')::date) h) end,
    'recent_sales', coalesce((select jsonb_agg(to_jsonb(r) order by r.at desc, r.number desc) from (
      select * from (
        (select 'NINEBIKE' origin, o.id::text id, o.display_number::text number, o.customer_snapshot->>'name' customer, o.confirmed_at at,
                o.total_cents::text, integrations.order_from_karen(o) from_karen
           from sales.orders o where o.commercial_state <> 'CANCELLED' and (v_owner or o.owner_id = p_actor) order by o.confirmed_at desc limit 6)
        union all
        (select 'OLIST', null, h.order_number, h.customer_name, h.ordered_on::timestamp at time zone 'America/Sao_Paulo', h.total_cents::text,
                v_role = 'OWNER' and exists (select 1 from integrations.karen_olist_sales() k where k.external_id = h.external_id)
           from integrations.olist_order_history h where h.status <> 'Cancelado' order by h.ordered_on desc, h.external_id desc limit 6)
      ) u order by at desc, number desc limit 6) r), '[]'::jsonb),
    'karen', case when v_role = 'OWNER' then (select jsonb_build_object(
        'signals', (select count(*) from integrations.whatsapp_lead_signals s where s.kind <> 'WORKSHOP' and s.occurred_at >= v_from),
        'open_leads', (select count(*) from crm.opportunities p join crm.pipeline_stages st on st.id = p.stage_id where p.source = 'whatsapp_ai' and st.kind = 'OPEN'),
        'orders', count(*), 'total_cents', coalesce(sum(v.total_cents), 0)::text)
      from (select o.total_cents from sales.orders o where o.confirmed_at >= v_from and integrations.order_from_karen(o)
        union all select k.total_cents from integrations.karen_olist_sales() k where k.sold_at >= v_from) v) end);
end $$;

revoke all on function inventory.sold_as_bike(inventory.products), integrations.olist_sold_at(date), integrations.karen_olist_sales()
  from public, anon, authenticated, ninebike_api;
