-- O quadro de Negociações acompanha a conversa da Karen: ela abre e move o cartão, e a venda registrada fecha.
alter table crm.pipeline_stages add column karen_step text check (karen_step in ('INTEREST', 'VISIT'));
create unique index pipeline_stages_karen_step on crm.pipeline_stages (karen_step) where active;

-- Quatro etapas no lugar de oito. Quadro já personalizado pela loja fica como está.
do $$
declare v_first uuid; s record;
begin
  if (select array_agg(name order by position) from crm.pipeline_stages where active)
     is distinct from array['Novo', 'Contato', 'Qualificação', 'Proposta', 'Negociação', 'Aguardando pagamento', 'Ganho', 'Perdido'] then
    update crm.pipeline_stages set karen_step = 'INTEREST' where id = (select id from crm.pipeline_stages where active and kind = 'OPEN' order by position limit 1);
    return;
  end if;
  select id into v_first from crm.pipeline_stages where active and name = 'Novo';
  update crm.opportunities o set stage_id = v_first, position = 1000000 + x.n
    from (select op.id, row_number() over (order by st.position, op.position) n from crm.opportunities op join crm.pipeline_stages st on st.id = op.stage_id
           where st.active and st.name in ('Qualificação', 'Proposta', 'Negociação', 'Aguardando pagamento')) x where x.id = o.id;
  perform crm.renumber_stage(v_first, null, null, null);
  update crm.pipeline_stages set active = false, version = version + 1, updated_at = now() where active and name in ('Qualificação', 'Proposta', 'Negociação', 'Aguardando pagamento');
  for s in select * from (values ('Novo', 'Quer comprar', 0, 'INTEREST'), ('Contato', 'Vai à loja', 1, 'VISIT'), ('Ganho', 'Comprou', 2, null), ('Perdido', 'Não comprou', 3, null)) v(old, new, pos, step) loop
    update crm.pipeline_stages set name = s.new, position = s.pos, karen_step = s.step, version = version + 1, cards_version = cards_version + 1, updated_at = now()
     where active and name = s.old;
  end loop;
end $$;

create function crm.moved_by_karen(p_opportunity uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from crm.opportunities where id = p_opportunity and source = 'whatsapp_ai')
      or exists (select 1 from integrations.whatsapp_lead_signals where opportunity_id = p_opportunity)
$$;

create function crm.auto_move(p_opportunity uuid, p_stage uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare o crm.opportunities; a crm.pipeline_stages; b crm.pipeline_stages;
begin
  select * into o from crm.opportunities where id = p_opportunity;
  if not found or p_stage is null or o.stage_id = p_stage then return; end if;
  perform 1 from crm.pipeline_stages where id in (o.stage_id, p_stage) order by id for update;
  select * into o from crm.opportunities where id = p_opportunity for update;
  select * into a from crm.pipeline_stages where id = o.stage_id; select * into b from crm.pipeline_stages where id = p_stage;
  if a.id = b.id then return; end if;
  update crm.opportunities set stage_id = b.id, position = 2147483000, lost_reason = case when b.kind = 'LOST' then p_reason end,
    version = version + 1, updated_at = now() where id = o.id;
  perform crm.renumber_stage(b.id, o.id, null, null);
  perform crm.renumber_stage(a.id, null, null, null);
  update crm.pipeline_stages set cards_version = cards_version + 1 where id in (a.id, b.id);
  insert into audit.audit_events (actor_kind, action, resource_type, resource_id, decision, before_after)
  values ('SYSTEM', 'opportunity.moved', 'opportunity', o.id, 'ALLOW', jsonb_build_object('from', a.name, 'to', b.name, 'loss_reason', case when b.kind = 'LOST' then p_reason end, 'by', 'KAREN'));
end $$;

create function crm.karen_stage(p_kind text) returns uuid language sql stable security definer set search_path = '' as $$
  select id from crm.pipeline_stages where active and kind = 'OPEN'
   order by (karen_step is not distinct from case p_kind when 'VISIT_INTENT' then 'VISIT' else 'INTEREST' end) desc, position limit 1
$$;

-- Cartão parado há 30 dias sai da frente. Se a pessoa voltar a falar ou comprar, ele volta.
create function crm.close_quiet_cards() returns void language plpgsql security definer set search_path = '' as $$
declare r record; v_lost uuid := (select id from crm.pipeline_stages where active and kind = 'LOST' order by position limit 1);
begin
  for r in select o.id from crm.opportunities o join crm.pipeline_stages st on st.id = o.stage_id and st.kind = 'OPEN'
            where o.source = 'whatsapp_ai' and o.created_at < now() - interval '30 days'
              and not exists (select 1 from integrations.whatsapp_lead_signals s where s.opportunity_id = o.id and s.occurred_at > now() - interval '30 days')
            order by o.id loop
    perform crm.auto_move(r.id, v_lost, 'Sem retorno há 30 dias');
  end loop;
end $$;

create or replace function integrations.signal_to_lead(s integrations.whatsapp_lead_signals) returns void
language plpgsql security definer set search_path = '' as $$
declare c crm.contacts%rowtype; v_owner uuid; v_created uuid; v_opp uuid; v_kind text; v_step text; v_stage uuid := crm.karen_stage(s.kind);
begin
  if s.kind = 'WORKSHOP' or v_stage is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('agent-lead:' || coalesce(s.mobile_e164, s.email), 0));
  select st.default_lead_owner_id into v_owner from crm.settings st join identity.profiles p on p.id = st.default_lead_owner_id and p.active;
  -- Celular ou e-mail em mais de um cadastro: fica com o que já tem cartão da Karen e, depois, com o mais antigo.
  select x.* into c from crm.contacts x
   where x.merged_into_id is null and (x.mobile_e164 = s.mobile_e164 or x.email = s.email
     or exists (select 1 from integrations.olist_contact_import i where i.contact_id = x.id and i.source->'phone_candidates' ? s.mobile_e164))
   order by exists (select 1 from crm.opportunities o where o.contact_id = x.id and o.source = 'whatsapp_ai') desc,
     (x.mobile_e164 = s.mobile_e164) desc nulls last, x.created_at, x.id limit 1;
  if c.id is null then
    if v_owner is null then return; end if;
    insert into crm.contacts (name, mobile_e164, email, owner_id)
    values (coalesce(nullif(btrim(s.name), ''), 'Cliente ' || coalesce('WhatsApp ' || right(s.mobile_e164, 4), s.email)), s.mobile_e164, s.email, v_owner) returning * into c;
    v_created := c.id;
  elsif crm.contact_status(c) <> 'active' then
    -- Quem voltou a conversar está ativo: inativar o cadastro não pode esconder a conversa.
    update crm.contacts set directory_status = 'active', version = version + 1, updated_at = now() where id = c.id returning * into c;
  end if;
  insert into crm.contact_roles (contact_id, role) values (c.id, 'CUSTOMER') on conflict do nothing;
  v_owner := coalesce(v_owner, c.owner_id);
  if v_owner is null then return; end if;

  -- Um cartão por cliente: o aberto anda, o "não comprou" reabre. Depois de uma compra, começa outro.
  select o.id, st.kind, st.karen_step into v_opp, v_kind, v_step from crm.opportunities o join crm.pipeline_stages st on st.id = o.stage_id
   where o.contact_id = c.id and (st.kind = 'OPEN' or (st.kind = 'LOST' and o.source = 'whatsapp_ai')) order by (st.kind = 'OPEN') desc, o.updated_at desc limit 1;
  if v_opp is null then
    perform 1 from crm.pipeline_stages where id = v_stage for update;
    insert into crm.opportunities (contact_id, stage_id, position, owner_id, title, source, expected_value_cents, expected_purchase_date)
    values (c.id, v_stage, (select coalesce(max(position) + 1, 0) from crm.opportunities where stage_id = v_stage), v_owner,
            coalesce(nullif(btrim(s.product_interest), ''), case s.kind when 'VISIT_INTENT' then 'Quer visitar a loja' else 'Quer comprar' end),
            'whatsapp_ai', s.budget_cents, s.expected_purchase_date) returning id into v_opp;
    update crm.pipeline_stages set cards_version = cards_version + 1 where id = v_stage;
  else
    update crm.opportunities set expected_value_cents = coalesce(expected_value_cents, s.budget_cents),
      expected_purchase_date = coalesce(expected_purchase_date, s.expected_purchase_date), version = version + 1, updated_at = now() where id = v_opp;
    -- Quem já vai à loja não volta para "quer comprar" só porque mandou outra mensagem.
    if v_kind = 'LOST' or not (v_step is not distinct from 'VISIT' and s.kind = 'PURCHASE_INTENT') then perform crm.auto_move(v_opp, v_stage); end if;
  end if;
  insert into crm.activities (contact_id, opportunity_id, author_id, kind, body, created_at)
  values (c.id, v_opp, v_owner, 'NOTE', left('Karen: ' || s.note, 5000), s.occurred_at);
  update integrations.whatsapp_lead_signals set opportunity_id = v_opp, created_contact_id = v_created where client_id = s.client_id and event_id = s.event_id;
  perform crm.close_quiet_cards();
end $$;

create or replace function api.whatsapp_lead_signal_create(p_token_hash text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid := integrations.agent_require(p_token_hash, 'leads.write', 'whatsapp.lead_signal');
  v_event uuid := (p->>'event_id')::uuid;
  v_seen text;
begin
  if (p->>'occurred_at')::timestamptz > now() + interval '5 minutes' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'occurred_at', 'reason', 'in_the_future'));
  end if;
  if integrations.whatsapp_workshop_request(p->>'note', p->>'product_interest')
     and not exists (select 1 from integrations.whatsapp_lead_signals where client_id = v_client and event_id = v_event) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'note', 'reason', 'workshop_not_commercial'));
  end if;
  insert into integrations.whatsapp_lead_signals (
    client_id, event_id, request_hash, mobile_e164, email, kind, occurred_at, name, product_interest,
    budget_cents, expected_purchase_date, scheduled_at, note
  ) values (
    v_client, v_event, p->>'request_hash', p->>'mobile_e164', p->>'email', p->>'kind', (p->>'occurred_at')::timestamptz,
    p->>'name', p->>'product_interest', (p->>'budget_cents')::bigint, (p->>'expected_purchase_date')::date,
    (p->>'scheduled_at')::timestamptz, p->>'note'
  ) on conflict (client_id, event_id) do nothing;

  if found then return jsonb_build_object('event_id', v_event, 'replayed', false); end if;
  select request_hash into v_seen from integrations.whatsapp_lead_signals
  where client_id = v_client and event_id = v_event;
  if v_seen is distinct from p->>'request_hash' then perform api.fail('IDEMPOTENCY_CONFLICT'); end if;
  return jsonb_build_object('event_id', v_event, 'replayed', true);
end $$;

create or replace function api.opportunity_move(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
  o crm.opportunities%rowtype; v_src crm.pipeline_stages%rowtype; v_dst crm.pipeline_stages%rowtype;
  v_target uuid := (p->>'stage_id')::uuid;
begin
  select * into o from crm.opportunities where id = p_id;
  if not found or not crm.can_see_opportunity(v_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  if crm.moved_by_karen(p_id) then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'card_moved_by_karen')); end if;
  -- Trava etapas em ordem estável de ID para evitar deadlock entre movimentos cruzados.
  perform 1 from crm.pipeline_stages where id in (o.stage_id, v_target) order by id for update;
  select * into o from crm.opportunities where id = p_id for update;
  if o.version <> (p->>'expected_version')::int then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('resource', 'opportunity', 'current_version', o.version));
  end if;
  select * into v_src from crm.pipeline_stages where id = o.stage_id;
  select * into v_dst from crm.pipeline_stages where id = v_target and active;
  if not found then perform api.fail('NOT_FOUND', jsonb_build_object('resource', 'stage')); end if;
  if v_dst.version <> (p->>'expected_stage_version')::int
     or v_src.cards_version <> (p->>'expected_source_cards_version')::bigint
     or v_dst.cards_version <> (p->>'expected_target_cards_version')::bigint then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('resource', 'stage'));
  end if;
  if v_dst.kind = 'LOST' and v_src.kind <> 'LOST' and nullif(btrim(p->>'loss_reason'), '') is null then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'loss_reason', 'reason', 'required'));
  end if;
  update crm.opportunities set stage_id = v_dst.id, position = 2147483000,
         lost_reason = case when v_dst.kind = 'LOST' then coalesce(nullif(btrim(p->>'loss_reason'), ''), lost_reason) else null end,
         version = version + 1, updated_at = now()
   where id = p_id;
  perform crm.renumber_stage(v_dst.id, p_id, (p->>'before_opportunity_id')::uuid, (p->>'after_opportunity_id')::uuid);
  if v_src.id <> v_dst.id then perform crm.renumber_stage(v_src.id, null, null, null); end if;
  update crm.pipeline_stages set cards_version = cards_version + 1 where id in (v_src.id, v_dst.id);
  perform audit.record(p_ctx, 'opportunity.moved', 'opportunity', p_id,
    jsonb_build_object('from', v_src.name, 'to', v_dst.name, 'loss_reason', nullif(btrim(p->>'loss_reason'), '')));
  return jsonb_build_object('id', p_id, 'version', o.version + 1,
    'stages', (select jsonb_agg(jsonb_build_object('id', id, 'cards_version', cards_version))
                 from crm.pipeline_stages where id in (v_src.id, v_dst.id)));
end $$;

-- Venda registrada leva o cartão para "Comprou"; cancelada, devolve para a etapa da conversa.
create or replace function integrations.recognize_karen_sale() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m record;
begin
  if tg_op = 'INSERT' then
    select * into m from integrations.karen_match(new);
    if not found then return new; end if;
    insert into integrations.karen_sales (origin, sale_id, label, contact_id, customer_name, sold_at, total_cents, kind, occurred_at)
    values ('NINEBIKE', new.id::text, new.display_number::text, new.contact_id, new.customer_snapshot->>'name', new.confirmed_at, new.total_cents, m.kind, m.occurred_at)
    on conflict do nothing;
    perform crm.auto_move(m.opportunity_id, (select id from crm.pipeline_stages where active and kind = 'WON' order by position limit 1));
  elsif new.commercial_state = 'CANCELLED' and old.commercial_state <> 'CANCELLED' then
    select * into m from integrations.karen_match(new);
    if found and exists (select 1 from crm.opportunities o join crm.pipeline_stages st on st.id = o.stage_id and st.kind = 'WON' where o.id = m.opportunity_id)
       and not exists (select 1 from sales.orders e where e.id <> new.id and e.contact_id = new.contact_id and e.commercial_state <> 'CANCELLED' and e.confirmed_at >= m.occurred_at) then
      perform crm.auto_move(m.opportunity_id, crm.karen_stage(case when exists (select 1 from integrations.whatsapp_lead_signals s
        where s.opportunity_id = m.opportunity_id and s.kind = 'VISIT_INTENT') then 'VISIT_INTENT' else 'PURCHASE_INTENT' end));
    end if;
  end if;
  return new;
end $$;
drop trigger order_karen_sale on sales.orders;
create trigger order_karen_sale after insert or update of commercial_state on sales.orders for each row execute function integrations.recognize_karen_sale();

-- ---------------------------------------------------------------- venda sem identificação e tentativas de desvio
-- A partir de R$ 500 a venda precisa do celular ou do e-mail de quem comprou: sem isso não há como saber se veio da Karen.
create function integrations.require_buyer() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.total_cents >= 50000 and not exists (select 1 from integrations.contact_keys(new.contact_id) k
      where (k.mobile is not null and right(k.mobile, 8) !~ '^(\d)\1{7}$') or k.email is not null) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'contact_id', 'reason', 'buyer_identification_required'));
  end if;
  return new;
end $$;
create trigger order_buyer_identified before insert on sales.orders for each row execute function integrations.require_buyer();

create function integrations.plain_name(p text) returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(translate(lower(coalesce(p, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z]+', ' ', 'g'))
$$;
create function integrations.digits_apart(a text, b text) returns int language sql immutable set search_path = '' as $$
  select case when length(a) <> length(b) then 99 else (select count(*)::int from generate_series(1, length(a)) i where substr(a, i, 1) <> substr(b, i, 1)) end
$$;

-- Só leitura, só para o proprietário: vendas que não bateram com a Karen, mas têm cara de que deveriam.
create function api.karen_suspect_sales(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from timestamptz := coalesce((p->>'from')::timestamptz, '-infinity'); v_to timestamptz := coalesce((p->>'to')::timestamptz, 'infinity');
begin
  perform identity.require_actor(p_actor, 'ai.manage');
  return coalesce((with sold as (
      select o.*, integrations.norm_mobile(o.customer_snapshot->>'mobile') mob from sales.orders o
       where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from and o.confirmed_at < v_to and not integrations.order_from_karen(o)
    ), hits as (
      select o.id, 'SIMILAR_PHONE' reason, s.occurred_at, s.name talked_as, null::text cancelled_number from sold o join integrations.whatsapp_lead_signals s
        on s.kind <> 'WORKSHOP' and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
       and integrations.digits_apart(right(s.mobile_e164, 8), right(o.mob, 8)) between 1 and 2
      union all
      select o.id, 'SAME_NAME', s.occurred_at, coalesce(s.name, c.name), null from sold o join integrations.whatsapp_lead_signals s
        on s.kind <> 'WORKSHOP' and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
        left join crm.opportunities p on p.id = s.opportunity_id left join crm.contacts c on c.id = p.contact_id
       where integrations.plain_name(o.customer_snapshot->>'name') like '% %'
         and integrations.plain_name(o.customer_snapshot->>'name') in (integrations.plain_name(s.name), integrations.plain_name(c.name))
      union all
      select o.id, 'CANCELLED_AND_REDONE', k.occurred_at, k.customer_name, k.label from sold o join integrations.karen_sales k on k.origin = 'NINEBIKE'
        join sales.orders x on x.id::text = k.sale_id and x.commercial_state = 'CANCELLED' and x.id <> o.id
         and o.confirmed_at > x.confirmed_at and o.confirmed_at < x.confirmed_at + interval '15 days'
       where exists (select 1 from sales.order_items i join sales.order_items j on j.product_id = i.product_id where i.order_id = o.id and j.order_id = x.id)
      union all
      select o.id, 'REUSED_PHONE', null, null, null from sold o where o.mob is not null
         and (select count(distinct y.id) from crm.contacts y where y.mobile_e164 = o.mob and y.merged_into_id is null) >= 3
    ), one as (select distinct on (id) * from hits order by id, array_position(array['CANCELLED_AND_REDONE', 'SAME_NAME', 'SIMILAR_PHONE', 'REUSED_PHONE'], reason), occurred_at desc nulls last)
    select jsonb_agg(jsonb_build_object('order_id', o.id, 'number', o.display_number::text, 'confirmed_at', o.confirmed_at, 'customer_name', o.customer_snapshot->>'name',
        'seller_name', o.seller_snapshot->>'name', 'total_cents', o.total_cents::text, 'reason', h.reason, 'talked_at', h.occurred_at, 'talked_as', h.talked_as,
        'cancelled_number', h.cancelled_number) order by o.confirmed_at desc) from one h join sold o on o.id = h.id), '[]'::jsonb);
end $$;
revoke all on function api.karen_suspect_sales(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.karen_suspect_sales(uuid, jsonb) to ninebike_api;
revoke all on function crm.moved_by_karen(uuid), crm.auto_move(uuid, uuid, text), crm.karen_stage(text), crm.close_quiet_cards(), integrations.require_buyer(),
  integrations.plain_name(text), integrations.digits_apart(text, text) from public, anon, authenticated, ninebike_api;

-- Conversas antigas que ficaram sem cartão por celular repetido ou cadastro em revisão.
do $$
declare s integrations.whatsapp_lead_signals%rowtype;
begin
  perform set_config('ninebike.skip_lead_task', 'on', true);
  for s in select * from integrations.whatsapp_lead_signals where kind <> 'WORKSHOP' and opportunity_id is null order by occurred_at loop perform integrations.signal_to_lead(s); end loop;
  perform set_config('ninebike.skip_lead_task', 'off', true);
end $$;

-- Cartões que já existem: anda para a etapa da última conversa e fecha quem já comprou.
do $$
declare r record;
begin
  for r in select distinct on (s.opportunity_id) s.opportunity_id id, s.kind from integrations.whatsapp_lead_signals s
            where s.opportunity_id is not null and s.kind <> 'WORKSHOP' order by s.opportunity_id, (s.kind = 'VISIT_INTENT') desc loop
    perform crm.auto_move(r.id, crm.karen_stage(r.kind));
  end loop;
  for r in select distinct o.id from integrations.karen_sales k join crm.opportunities o on o.contact_id = k.contact_id and o.source = 'whatsapp_ai' and o.created_at <= now() loop
    perform crm.auto_move(r.id, (select id from crm.pipeline_stages where active and kind = 'WON' order by position limit 1));
  end loop;
  perform crm.close_quiet_cards();
end $$;

create or replace function api.whatsapp_signal_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'ai.manage');
  return coalesce((select jsonb_agg(integrations.whatsapp_signal_details(s) || jsonb_build_object(
      'occurred_at', s.occurred_at, 'mobile_phone', s.mobile_e164, 'email', s.email, 'opportunity_id', s.opportunity_id) order by s.occurred_at desc, s.id)
    from (select * from integrations.whatsapp_lead_signals
      where occurred_at >= coalesce((p->>'from')::timestamptz, '-infinity')
        and occurred_at < coalesce((p->>'to')::timestamptz, 'infinity')
      order by occurred_at desc, id limit 100) s), '[]'::jsonb);
end $$;
