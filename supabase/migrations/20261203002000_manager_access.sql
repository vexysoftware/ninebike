-- Gerência opera a loja. A administração de acessos, integrações e aprovações fica com OWNER.
alter table identity.user_roles drop constraint user_roles_role_check,
  add constraint user_roles_role_check check (role in ('SELLER', 'MANAGER', 'OWNER'));
alter table identity.invitations drop constraint invitations_role_check,
  add constraint invitations_role_check check (role in ('SELLER', 'MANAGER', 'OWNER'));

create or replace function identity.role_permissions(p_role text)
returns text[] language sql immutable as $$
  select case p_role
    when 'SELLER' then array['crm.read','crm.write','catalog.read','inventory.read']
    when 'MANAGER' then array['crm.read','crm.write','pipeline.manage','suppliers.read','suppliers.write',
      'catalog.read','catalog.manage','inventory.read','inventory.manage','inventory.cost.read','finance.read']
    when 'OWNER' then array['crm.read','crm.write','crm.manage','pipeline.manage','suppliers.read','suppliers.write',
      'catalog.read','catalog.manage','inventory.read','inventory.manage','inventory.cost.read',
      'users.manage','audit.read','finance.read','finance.manage']
    else array[]::text[] end
$$;

create or replace function api.session(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text; v jsonb;
begin
  v_role := identity.require_actor(p_actor);
  select jsonb_build_object('user_id', p.id, 'name', p.name, 'email', p.email, 'profile', v_role,
         'scope', case when v_role in ('OWNER', 'MANAGER') then 'STORE' else 'ASSIGNED' end,
         'permissions', to_jsonb(identity.role_permissions(v_role)))
    into v from identity.profiles p where p.id = p_actor;
  return v;
end $$;

create or replace function crm.can_see_contact(p_actor uuid, p_role text, p_contact uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_role in ('OWNER', 'MANAGER')
      or exists (select 1 from crm.contacts c where c.id = p_contact and c.owner_id = p_actor)
      or exists (select 1 from crm.opportunities o where o.contact_id = p_contact and o.owner_id = p_actor)
      or exists (select 1 from crm.opportunities o join crm.opportunity_access a on a.opportunity_id = o.id
                  where o.contact_id = p_contact and a.user_id = p_actor)
$$;

create or replace function crm.can_see_opportunity(p_actor uuid, p_role text, p_opp uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_role in ('OWNER', 'MANAGER')
      or exists (select 1 from crm.opportunities o where o.id = p_opp and o.owner_id = p_actor)
      or exists (select 1 from crm.opportunity_access a where a.opportunity_id = p_opp and a.user_id = p_actor)
$$;

create or replace function api.contact_list(p_actor uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, 'crm.read');
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100);
  v_q text := nullif(btrim(p->>'q'), '');
  v_digits text := nullif(regexp_replace(coalesce(p->>'q', ''), '\D', '', 'g'), '');
  v_rows jsonb; v_more boolean;
begin
  if p->>'role' = 'SUPPLIER' and not ('suppliers.read' = any(identity.role_permissions(v_role))) then perform api.fail('PERMISSION_DENIED'); end if;
  with page as (
    select c.* from crm.contacts c
     where c.merged_into_id is null
       and crm.can_see_contact(p_actor, v_role, c.id)
       and (p->>'role' is null or exists (select 1 from crm.contact_roles r where r.contact_id = c.id
                                           and r.role = p->>'role' and r.active))
       and (p->>'owner_id' is null or c.owner_id = (p->>'owner_id')::uuid)
       and (v_q is null or c.name ilike '%' || v_q || '%' or c.email ilike '%' || v_q || '%'
            or (v_digits is not null and length(v_digits) >= 4
                and (c.mobile_e164 like '%' || v_digits || '%' or c.cpf like v_digits || '%'
                     or c.cnpj like v_digits || '%' or regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')))
       and (p->>'cursor_created_at' is null or (c.created_at, c.id) <
            ((p->>'cursor_created_at')::timestamptz, (p->>'cursor_id')::uuid))
     order by c.created_at desc, c.id desc
     limit v_limit + 1)
  select coalesce(jsonb_agg(crm.contact_json(page, v_role) order by page.created_at desc, page.id desc), '[]'::jsonb),
         count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;

create or replace function api.contact_update(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(v_actor, 'crm.write');
  c crm.contacts%rowtype; v_new crm.contacts%rowtype; v_is_supplier boolean; v_is_customer boolean;
begin
  select * into c from crm.contacts where id = p_id for update;
  if not found or not crm.can_see_contact(v_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  if c.version <> (p->>'expected_version')::int then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('current_version', c.version));
  end if;
  select exists (select 1 from crm.contact_roles where contact_id = p_id and role = 'SUPPLIER' and active),
         exists (select 1 from crm.contact_roles where contact_id = p_id and role = 'CUSTOMER' and active)
    into v_is_supplier, v_is_customer;
  if (v_is_supplier or p ?| array['trade_name', 'cnpj', 'address']) and not ('suppliers.write' = any(identity.role_permissions(v_role))) then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('permission', 'suppliers.write'));
  end if;
  if p ? 'owner_id' and v_role <> 'OWNER' then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('permission', 'crm.manage'));
  end if;
  if p ? 'birthday_day' then perform crm.check_birthday_not_future(p); end if;
  update crm.contacts set
    name = case when p ? 'name' then btrim(p->>'name') else name end,
    mobile_e164 = case when p ? 'mobile_e164' then p->>'mobile_e164' else mobile_e164 end,
    phone = case when p ? 'phone' then p->>'phone' else phone end,
    cpf = case when p ? 'cpf' then p->>'cpf' else cpf end,
    cnpj = case when p ? 'cnpj' then p->>'cnpj' else cnpj end,
    email = case when p ? 'email' then p->>'email' else email end,
    note = case when p ? 'note' then p->>'note' else note end,
    person_type = case when p ? 'person_type' then p->>'person_type' else person_type end,
    trade_name = case when p ? 'trade_name' then p->>'trade_name' else trade_name end,
    address = case when p ? 'address' then nullif(p->'address', 'null'::jsonb) else address end,
    owner_id = case when p ? 'owner_id' then (p->>'owner_id')::uuid else owner_id end,
    birthday_day = case when p ? 'birthday_day' then (p->>'birthday_day')::smallint else birthday_day end,
    birthday_month = case when p ? 'birthday_day' then (p->>'birthday_month')::smallint else birthday_month end,
    birthday_year = case when p ? 'birthday_day' then (p->>'birthday_year')::smallint else birthday_year end,
    version = version + 1, updated_at = now()
  where id = p_id returning * into v_new;
  if v_is_customer and not c.migration_pending then perform crm.require_customer_fields(v_new); end if;
  if v_is_supplier and v_new.person_type is null then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'person_type', 'reason', 'required_for_supplier'));
  end if;
  perform audit.record(p_ctx, 'contact.updated', 'contact', p_id,
    jsonb_build_object('fields', (select jsonb_agg(k) from jsonb_object_keys(p - 'expected_version') k)));
  return jsonb_build_object('id', p_id, 'version', v_new.version);
end $$;

create or replace function sales.can_see_quote(p_actor uuid, p_role text, q sales.quotes) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_role in ('OWNER', 'MANAGER') or q.owner_id = p_actor
      or (q.opportunity_id is not null and crm.can_see_opportunity(p_actor, p_role, q.opportunity_id))
$$;

create or replace function api.order_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
        v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100); v_rows jsonb; v_more boolean;
begin
  with page as (
    select * from sales.orders o
     where (v_role in ('OWNER', 'MANAGER') or o.owner_id = p_actor)
       and (p->>'owner_id' is null or o.owner_id = (p->>'owner_id')::uuid)
       and (p->>'contact_id' is null or o.contact_id = (p->>'contact_id')::uuid)
       and (p->>'state' is null or o.commercial_state = p->>'state')
       and (p->>'from' is null or o.confirmed_at >= (p->>'from')::timestamptz)
       and (p->>'to' is null or o.confirmed_at < (p->>'to')::timestamptz)
       and (p->>'cursor_at' is null or (o.confirmed_at, o.id) < ((p->>'cursor_at')::timestamptz, (p->>'cursor_id')::uuid))
     order by o.confirmed_at desc, o.id desc limit v_limit + 1)
  select coalesce(jsonb_agg(sales.order_json(page, v_role, false) order by page.confirmed_at desc, page.id desc), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more,
    'totals', (select jsonb_build_object('count', count(*), 'total_cents', coalesce(sum(total_cents), 0)::text) from sales.orders o
      where (v_role in ('OWNER', 'MANAGER') or o.owner_id = p_actor) and o.commercial_state <> 'CANCELLED'
        and (p->>'owner_id' is null or o.owner_id = (p->>'owner_id')::uuid)
        and (p->>'from' is null or o.confirmed_at >= (p->>'from')::timestamptz)
        and (p->>'to' is null or o.confirmed_at < (p->>'to')::timestamptz)));
end $$;

create or replace function api.order_get(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o sales.orders;
begin
  select * into o from sales.orders where id = p_id;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> p_actor) then perform api.fail('NOT_FOUND'); end if;
  return sales.order_json(o, v_role, true);
end $$;

create or replace function fiscal.can_see(p_actor uuid, p_role text, d fiscal.fiscal_documents) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_role in ('OWNER', 'MANAGER') or exists (select 1 from sales.orders o where o.id = d.order_id and o.owner_id = p_actor)
$$;

create or replace function api.fiscal_document_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        o sales.orders; c crm.contacts; v_snap jsonb; v_id uuid; v_issuer jsonb;
begin
  select * into o from sales.orders where id = (p->>'order_id')::uuid for update;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> v_actor) then perform api.fail('NOT_FOUND'); end if;
  if o.commercial_state <> 'CONFIRMED' then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'order_not_confirmed')); end if;
  if exists (select 1 from fiscal.fiscal_documents where order_id = o.id and official_status <> 'CANCELLED') then
    perform api.fail('OPERATION_IN_PROGRESS', jsonb_build_object('reason', 'document_exists',
      'document_id', (select id from fiscal.fiscal_documents where order_id = o.id and official_status <> 'CANCELLED')));
  end if;
  select * into c from crm.contacts where id = o.contact_id;
  select issuer into v_issuer from fiscal.settings;
  v_snap := jsonb_build_object('model', coalesce(p->>'model', '55'), 'issuer', v_issuer, 'nature', 'Venda de mercadoria',
    'recipient', jsonb_build_object('name', o.customer_snapshot->>'name', 'person_type', c.person_type,
      'cpf', o.customer_snapshot->>'cpf', 'cnpj', o.customer_snapshot->>'cnpj', 'email', o.customer_snapshot->>'email',
      'address', coalesce(c.address, '{}'::jsonb)),
    'items', (select jsonb_agg(jsonb_build_object('position', i.position, 'description', i.description_snapshot,
        'sku', pr.sku, 'ncm', pr.ncm, 'cfop', null, 'unit', coalesce(pr.measurement_unit, 'UN'), 'quantity', i.quantity::text,
        'unit_price_cents', i.unit_price_cents::text, 'discount_cents', i.discount_cents::text,
        'total_cents', (i.unit_price_cents * i.quantity - i.discount_cents)::text,
        'serial_number', (select serial_normalized from inventory.inventory_units where id = i.unit_id)) order by i.position)
      from sales.order_items i join inventory.products pr on pr.id = i.product_id where i.order_id = o.id),
    'freight_cents', o.freight_cents::text, 'total_cents', o.total_cents::text,
    'payment', (select jsonb_agg(jsonb_build_object('mode', approved_method, 'principal_cents', principal_cents::text) order by position)
      from finance.payment_allocations where order_id = o.id and state = 'ACTIVE'),
    'additional_info', null);
  insert into fiscal.fiscal_documents (order_id, origin, model, business_snapshot, snapshot_hash, review_state, created_by)
  values (o.id, 'APP_CREATED', coalesce(p->>'model', '55'), v_snap, fiscal.hash(v_snap), 'DRAFT', v_actor) returning id into v_id;
  perform fiscal.sync_order(o.id);
  perform audit.record(p_ctx, 'fiscal.draft_created', 'fiscal_document', v_id, jsonb_build_object('order', o.display_number));
  return jsonb_build_object('id', v_id, 'version', 1);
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
    'low_stock', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'available', (inventory.counts(x)->>'available')::int,
                 'minimum', coalesce(x.minimum_stock, 0)) order by x.name)
              from inventory.products x where x.active and x.tracking is not null and x.inventory_opening_state = 'CONFIRMED'
               and (inventory.counts(x)->>'available')::int <= coalesce(x.minimum_stock, 0)), '[]'::jsonb),
    'active_reservations', (select count(*) from inventory.reservation_groups g join sales.quotes q on q.id = g.quote_id
              where g.state = 'ACTIVE' and g.expires_at > now() and (v_owner or q.owner_id = p_actor)),
    'fiscal_pending_review', case when v_owner then (select count(*) from fiscal.fiscal_documents where review_state in ('DRAFT', 'INVALID', 'READY_FOR_REVIEW')) end,
    'new_leads_7d', (select count(*) from crm.opportunities o where o.created_at > now() - interval '7 days'
              and o.source in ('landing', 'whatsapp_ai') and (v_owner or o.owner_id = p_actor)));
end $$;

create or replace function api.followups(p_actor uuid, p_days int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
begin
  return coalesce((select jsonb_agg(x order by x->>'last_touch') from (
    select jsonb_build_object('opportunity_id', o.id, 'contact_id', c.id, 'name', c.name, 'mobile_phone', c.mobile_e164,
      'stage', s.name, 'seller_name', pr.name,
      'interest', (select name from inventory.products where id = o.interest_product_id),
      'expected_value_cents', o.expected_value_cents::text, 'last_touch', t.last_touch,
      'days', extract(day from now() - t.last_touch)::int) x
      from crm.opportunities o join crm.pipeline_stages s on s.id = o.stage_id and s.kind = 'OPEN'
      join crm.contacts c on c.id = o.contact_id join identity.profiles pr on pr.id = o.owner_id,
      lateral (select greatest(o.updated_at, coalesce((select max(a.created_at) from crm.activities a where a.opportunity_id = o.id), o.updated_at)) last_touch) t
     where (v_role in ('OWNER', 'MANAGER') or o.owner_id = p_actor) and t.last_touch < now() - make_interval(days => greatest(p_days, 1))
     order by t.last_touch limit 30) q), '[]'::jsonb);
end $$;

create or replace function api.visit_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read');
begin
  return coalesce((select jsonb_agg(crm.visit_json(v) order by v.scheduled_at) from crm.visits v join crm.contacts c on c.id = v.contact_id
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
  return crm.visit_json(v);
end $$;

create or replace function api.expense_categories(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'finance.read');
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind) order by position, name), '[]'::jsonb)
            from finance.expense_categories where active);
end $$;

create or replace function api.expense_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_status text := p->>'status';
begin
  perform identity.require_actor(p_actor, 'finance.read');
  return (select coalesce(jsonb_agg(j order by (j->>'due_date'), j->>'id'), '[]'::jsonb) from (
    select finance.expense_json(e) j from finance.expenses e
     where (p->>'from' is null or e.due_date >= (p->>'from')::date) and (p->>'to' is null or e.due_date < (p->>'to')::date)
       and (p->>'category_id' is null or e.category_id = (p->>'category_id')::uuid)) t
   where v_status is null or (v_status = 'OPEN' and j->>'payment_state' in ('OPEN', 'PARTIAL'))
      or (v_status = 'OVERDUE' and (j->>'overdue')::boolean) or j->>'payment_state' = v_status);
end $$;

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
  select coalesce(sum(i.cost_snapshot_cents * i.quantity), 0), count(*) filter (where i.cost_snapshot_cents is null)
    into v_cogs, v_unknown
    from sales.order_items i join sales.orders o on o.id = i.order_id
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

create or replace function api.order_receive(p_ctx jsonb, p_order uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text; o sales.orders%rowtype; v_rec bigint; v_id uuid;
begin
  v_role := identity.require_actor(v_actor, 'crm.write');
  select * into o from sales.orders where id = p_order for update;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> v_actor) then perform api.fail('NOT_FOUND'); end if;
  if o.commercial_state = 'CANCELLED' then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'order_cancelled')); end if;
  select coalesce(sum(amount_cents), 0) into v_rec from finance.cash_entries where order_id = p_order and direction = 'IN' and reversed_at is null;
  if v_rec + (p->>'amount_cents')::bigint > o.total_cents then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_cents', 'reason', 'exceeds_order_balance', 'open_cents', (o.total_cents - v_rec)::text));
  end if;
  v_id := finance.add_cash_entry(v_actor, 'IN', 'RECEIPT', p->>'method', (p->>'amount_cents')::bigint,
    coalesce(nullif(btrim(p->>'description'), ''), format('Recebimento pedido #%s', o.display_number)), p_order, (p->>'installments')::smallint);
  perform audit.record(p_ctx, 'order.received', 'order', p_order, jsonb_build_object('entry_id', v_id, 'amount_cents', p->>'amount_cents', 'method', p->>'method'));
  return jsonb_build_object('entry_id', v_id, 'received_cents', (v_rec + (p->>'amount_cents')::bigint)::text, 'open_cents', (o.total_cents - v_rec - (p->>'amount_cents')::bigint)::text);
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
        'amount_cents', e.amount_cents::text, 'created_at', e.created_at, 'by', pr.name, 'reversed_at', e.reversed_at) order by e.created_at)
      from finance.cash_entries e join identity.profiles pr on pr.id = e.created_by where e.order_id = p_order), '[]'::jsonb));
end $$;

create or replace function api.cash_day(p_actor uuid, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); s finance.cash_sessions%rowtype; v_d date := coalesce(p_date, finance.today_sp());
begin
  if v_role not in ('OWNER', 'MANAGER') and v_d <> finance.today_sp() then perform api.fail('PERMISSION_DENIED', jsonb_build_object('reason', 'only_today')); end if;
  select * into s from finance.cash_sessions where business_date = v_d;
  if not found then return jsonb_build_object('business_date', v_d, 'session', null, 'entries', '[]'::jsonb, 'by_method', '[]'::jsonb); end if;
  return jsonb_build_object('business_date', v_d,
    'session', jsonb_build_object('id', s.id, 'opening_cents', s.opening_cents::text, 'opened_at', s.opened_at,
      'opened_by', (select name from identity.profiles where id = s.opened_by), 'closed_at', s.closed_at,
      'closed_by', (select name from identity.profiles where id = s.closed_by), 'counted_cents', s.counted_cents::text,
      'expected_cash_cents', s.expected_cash_cents::text, 'close_note', s.close_note, 'version', s.version),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'direction', e.direction, 'kind', e.kind, 'method', e.method,
        'installments', e.installments, 'amount_cents', e.amount_cents::text, 'description', e.description, 'order_id', e.order_id,
        'by', pr.name, 'created_at', e.created_at, 'reversed_at', e.reversed_at, 'reversed_reason', e.reversed_reason) order by e.created_at desc)
      from finance.cash_entries e join identity.profiles pr on pr.id = e.created_by where e.session_id = s.id), '[]'::jsonb),
    'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', m, 'in_cents', i::text, 'out_cents', o::text) order by m)
      from (select method m, coalesce(sum(amount_cents) filter (where direction = 'IN'), 0) i, coalesce(sum(amount_cents) filter (where direction = 'OUT'), 0) o
              from finance.cash_entries where session_id = s.id and reversed_at is null group by method) t), '[]'::jsonb),
    'expected_cash_now_cents', (s.opening_cents + (select coalesce(sum(case direction when 'IN' then amount_cents else -amount_cents end), 0)
      from finance.cash_entries where session_id = s.id and method = 'CASH' and reversed_at is null))::text);
end $$;

create or replace function api.order_receipt_print(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o sales.orders%rowtype; c crm.contacts%rowtype;
begin
  select * into o from sales.orders where id = p_id;
  if not found or (v_role not in ('OWNER', 'MANAGER') and o.owner_id <> p_actor) then perform api.fail('NOT_FOUND'); end if;
  select * into c from crm.contacts where id = o.contact_id;
  return jsonb_build_object('store', identity.store_json(),
    'order', jsonb_build_object('id', o.id, 'number', o.display_number, 'confirmed_at', o.confirmed_at, 'state', o.commercial_state,
      'seller', o.seller_snapshot->>'name', 'customer_name', coalesce(o.customer_snapshot->>'name', c.name), 'customer_phone', c.mobile_e164,
      'customer_cpf', c.cpf, 'fiscal_state', o.fiscal_state),
    'items', coalesce((select jsonb_agg(jsonb_build_object('description', i.description_snapshot, 'quantity', i.quantity,
        'unit_price_cents', i.unit_price_cents::text, 'discount_cents', i.discount_cents::text,
        'total_cents', (i.unit_price_cents * i.quantity - i.discount_cents)::text,
        'serial', (select coalesce(u.serial_normalized, u.internal_code) from inventory.inventory_units u where u.id = i.unit_id)) order by i.position)
      from sales.order_items i where i.order_id = o.id), '[]'::jsonb),
    'subtotal_cents', (select coalesce(sum(unit_price_cents * quantity), 0) from sales.order_items where order_id = o.id)::text,
    'discount_cents', (select coalesce(sum(discount_cents), 0) from sales.order_items where order_id = o.id)::text,
    'freight_cents', o.freight_cents::text, 'total_cents', o.total_cents::text,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', a.approved_method, 'installments', a.requested_installment_count,
        'amount_cents', a.principal_cents::text, 'due_date', a.due_date) order by a.position)
      from finance.payment_allocations a where a.order_id = o.id and a.state = 'ACTIVE'), '[]'::jsonb),
    'received_cents', (select coalesce(sum(amount_cents), 0) from finance.cash_entries where order_id = o.id and direction = 'IN' and reversed_at is null)::text);
end $$;
