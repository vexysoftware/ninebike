-- Intenção comercial registrada pela Karen vira negociação para a equipe atender.
-- A venda só é atribuída à Karen depois do pedido confirmado (order_from_karen e whatsapp_lead_report).
alter table integrations.whatsapp_lead_signals
  add column opportunity_id uuid references crm.opportunities(id),
  add column created_contact_id uuid references crm.contacts(id);
create index whatsapp_lead_signals_created_contact on integrations.whatsapp_lead_signals (created_contact_id) where created_contact_id is not null;

-- O texto anterior ficava oculto para vendedores (crm.activities.internal_automation).
create or replace function crm.auto_task_on_lead() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source in ('landing', 'whatsapp_ai') and current_setting('ninebike.skip_lead_task', true) is distinct from 'on' then
    insert into crm.activities (contact_id, opportunity_id, author_id, kind, body, due_at)
    values (new.contact_id, new.id, new.owner_id, 'TASK',
            case new.source when 'whatsapp_ai' then 'Chamar cliente atendido pela Karen' else 'Responder lead do site' end,
            now() + interval '1 hour');
  end if;
  return new;
end $$;

create function integrations.signal_to_lead(s integrations.whatsapp_lead_signals) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c crm.contacts%rowtype; v_matches int; v_owner uuid; v_created uuid; v_opp uuid; v_stage uuid;
begin
  if s.kind = 'WORKSHOP' then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('agent-lead:' || s.mobile_e164, 0));
  select count(*) into v_matches from crm.contacts x where x.mobile_e164 = s.mobile_e164 and x.merged_into_id is null;
  -- Celular em dois cadastros, ou ainda em revisão na carga do Olist: alguém da loja decide de quem é.
  if v_matches > 1 or (v_matches = 0 and exists (
      select 1 from integrations.olist_contact_import i where i.source->'phone_candidates' ? s.mobile_e164)) then
    return;
  end if;
  if v_matches = 1 then
    select * into c from crm.contacts x where x.mobile_e164 = s.mobile_e164 and x.merged_into_id is null;
    if crm.contact_status(c) <> 'active' then return; end if;
  else
    select st.default_lead_owner_id into v_owner from crm.settings st
      join identity.profiles p on p.id = st.default_lead_owner_id and p.active;
    if v_owner is null then return; end if;
    insert into crm.contacts (name, mobile_e164, owner_id)
    values (coalesce(nullif(btrim(s.name), ''), 'Cliente WhatsApp ' || right(s.mobile_e164, 4)), s.mobile_e164, v_owner)
    returning * into c;
    v_created := c.id;
  end if;
  insert into crm.contact_roles (contact_id, role) values (c.id, 'CUSTOMER') on conflict do nothing;
  if c.owner_id is null then return; end if;

  select o.id into v_opp from crm.opportunities o join crm.pipeline_stages st on st.id = o.stage_id
   where o.contact_id = c.id and st.kind = 'OPEN' order by o.updated_at desc limit 1;
  if v_opp is null then
    select id into v_stage from crm.pipeline_stages where active and kind = 'OPEN' order by position limit 1 for update;
    if v_stage is null then return; end if;
    insert into crm.opportunities (contact_id, stage_id, position, owner_id, title, source, expected_value_cents, expected_purchase_date)
    values (c.id, v_stage, (select coalesce(max(position) + 1, 0) from crm.opportunities where stage_id = v_stage), c.owner_id,
            coalesce(nullif(btrim(s.product_interest), ''), case s.kind when 'VISIT_INTENT' then 'Quer visitar a loja' else 'Quer comprar' end),
            'whatsapp_ai', s.budget_cents, s.expected_purchase_date)
    returning id into v_opp;
    update crm.pipeline_stages set cards_version = cards_version + 1 where id = v_stage;
  else
    update crm.opportunities set expected_value_cents = coalesce(expected_value_cents, s.budget_cents),
      expected_purchase_date = coalesce(expected_purchase_date, s.expected_purchase_date),
      version = version + 1, updated_at = now() where id = v_opp;
  end if;
  insert into crm.activities (contact_id, opportunity_id, author_id, kind, body, created_at)
  values (c.id, v_opp, c.owner_id, 'NOTE', left('Karen: ' || s.note, 5000), s.occurred_at);
  update integrations.whatsapp_lead_signals set opportunity_id = v_opp, created_contact_id = v_created where id = s.id;
end $$;

create function integrations.on_signal_lead() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Uma falha no CRM não pode fazer a Karen perder o registro da conversa.
  begin
    perform integrations.signal_to_lead(new);
  exception when others then
    raise warning 'signal_to_lead %: %', new.id, sqlerrm;
  end;
  return new;
end $$;
-- O nome vem antes de whatsapp_signal_visit: a visita com horário já encontra o cliente e a negociação.
create trigger whatsapp_signal_lead after insert on integrations.whatsapp_lead_signals
  for each row execute function integrations.on_signal_lead();

-- Cadastro feito na loja completa o cliente que a Karen criou, enquanto ele ainda não comprou.
create or replace function api.contact_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(v_actor, 'crm.write');
  c crm.contacts%rowtype;
begin
  perform crm.check_birthday_not_future(p);
  update crm.contacts x set name = btrim(p->>'name'), cpf = coalesce(p->>'cpf', x.cpf), email = coalesce(p->>'email', x.email),
      note = coalesce(p->>'note', x.note), person_type = coalesce(p->>'person_type', x.person_type),
      birthday_day = coalesce((p->>'birthday_day')::smallint, x.birthday_day),
      birthday_month = coalesce((p->>'birthday_month')::smallint, x.birthday_month),
      birthday_year = coalesce((p->>'birthday_year')::smallint, x.birthday_year),
      version = x.version + 1, updated_at = now()
   where x.mobile_e164 = p->>'mobile_e164' and x.merged_into_id is null
     and exists (select 1 from integrations.whatsapp_lead_signals s where s.created_contact_id = x.id)
     and not exists (select 1 from sales.orders o where o.contact_id = x.id)
     and not exists (select 1 from crm.contacts y where y.mobile_e164 = x.mobile_e164 and y.merged_into_id is null and y.id <> x.id)
     and crm.can_see_contact(v_actor, v_role, x.id)
  returning * into c;
  if found then
    perform audit.record(p_ctx, 'contact.completed_from_karen', 'contact', c.id);
  else
    insert into crm.contacts (name, mobile_e164, cpf, email, note, person_type, birthday_day, birthday_month,
                              birthday_year, owner_id)
    values (btrim(p->>'name'), p->>'mobile_e164', p->>'cpf', p->>'email', p->>'note', p->>'person_type',
            (p->>'birthday_day')::smallint, (p->>'birthday_month')::smallint, (p->>'birthday_year')::smallint, v_actor)
    returning * into c;
    perform crm.require_customer_fields(c);
    insert into crm.contact_roles (contact_id, role) values (c.id, 'CUSTOMER');
    perform audit.record(p_ctx, 'contact.created', 'contact', c.id, jsonb_build_object('roles', array['CUSTOMER']));
  end if;
  return jsonb_build_object('id', c.id, 'version', c.version,
    'possible_duplicates', crm.duplicates(v_actor, v_role, c.mobile_e164, c.cpf, c.email, null, c.id));
end $$;

-- Mesma regra de whatsapp_lead_report: primeiro pedido confirmado em até 90 dias depois da intenção.
create function integrations.order_from_karen(o sales.orders) returns boolean
language sql stable security definer set search_path = '' as $$
  select o.commercial_state <> 'CANCELLED'
    and exists (select 1 from crm.contacts c join crm.contact_roles r on r.contact_id = c.id and r.role = 'CUSTOMER' and r.active
      where c.id = o.contact_id and c.merged_into_id is null and c.mobile_e164 = o.customer_snapshot->>'mobile'
        and not exists (select 1 from crm.contacts y where y.mobile_e164 = c.mobile_e164 and y.merged_into_id is null and y.id <> c.id))
    and exists (select 1 from integrations.whatsapp_lead_signals s
      where s.mobile_e164 = o.customer_snapshot->>'mobile' and s.kind <> 'WORKSHOP'
        and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
        and not exists (select 1 from sales.orders e where e.contact_id = o.contact_id and e.commercial_state <> 'CANCELLED'
          and e.confirmed_at >= s.occurred_at and (e.confirmed_at, e.id) < (o.confirmed_at, o.id)))
$$;

create or replace function api.whatsapp_signal_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'ai.manage');
  return coalesce((select jsonb_agg(integrations.whatsapp_signal_details(s) || jsonb_build_object(
      'occurred_at', s.occurred_at, 'mobile_phone', s.mobile_e164, 'opportunity_id', s.opportunity_id) order by s.occurred_at desc, s.id)
    from (select * from integrations.whatsapp_lead_signals
      where occurred_at >= coalesce((p->>'from')::timestamptz, '-infinity')
        and occurred_at < coalesce((p->>'to')::timestamptz, 'infinity')
      order by occurred_at desc, id limit 100) s), '[]'::jsonb);
end $$;

create or replace function sales.order_json(o sales.orders, p_role text, p_detail boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'display_number', o.display_number, 'confirmed_at', o.confirmed_at,
    'seller', o.seller_snapshot, 'contact_id', o.contact_id, 'customer', o.customer_snapshot - 'cpf' - 'cnpj',
    'commercial_state', o.commercial_state, 'coverage_state', o.coverage_state, 'delivery_state', o.delivery_state,
    'fiscal_state', o.fiscal_state, 'total_cents', o.total_cents::text, 'quote_id', o.quote_id,
    'item_count', (select sum(quantity) from sales.order_items where order_id = o.id), 'version', o.version,
    'cancelled_reason', o.cancelled_reason, 'from_karen', integrations.order_from_karen(o),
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
        (select 'OLIST', null, h.order_number, h.customer_name, h.ordered_on::timestamp at time zone 'America/Sao_Paulo', h.total_cents::text, false
           from integrations.olist_order_history h where h.status <> 'Cancelado' order by h.ordered_on desc, h.external_id desc limit 6)
      ) u order by at desc, number desc limit 6) r), '[]'::jsonb),
    'karen', case when v_role = 'OWNER' then (select jsonb_build_object(
        'signals', (select count(*) from integrations.whatsapp_lead_signals s where s.kind <> 'WORKSHOP' and s.occurred_at >= v_from),
        'open_leads', (select count(*) from crm.opportunities p join crm.pipeline_stages st on st.id = p.stage_id where p.source = 'whatsapp_ai' and st.kind = 'OPEN'),
        'orders', count(*), 'total_cents', coalesce(sum(o.total_cents), 0)::text)
      from sales.orders o where o.confirmed_at >= v_from and integrations.order_from_karen(o)) end);
end $$;

revoke all on function integrations.signal_to_lead(integrations.whatsapp_lead_signals), integrations.on_signal_lead(),
  integrations.order_from_karen(sales.orders) from public, anon, authenticated, ninebike_api;

-- Intenções já registradas entram como negociações. Tarefa de retorno só para as dos últimos 7 dias.
do $$
declare s integrations.whatsapp_lead_signals%rowtype;
begin
  for s in select * from integrations.whatsapp_lead_signals where kind <> 'WORKSHOP' and opportunity_id is null order by occurred_at, id loop
    perform set_config('ninebike.skip_lead_task', case when s.occurred_at < now() - interval '7 days' then 'on' else 'off' end, true);
    perform integrations.signal_to_lead(s);
  end loop;
  perform set_config('ninebike.skip_lead_task', 'off', true);
end $$;
