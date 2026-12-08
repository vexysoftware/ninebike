-- Visitas com horário confirmado pela Karen (sinais VISIT_INTENT com scheduled_at) viram compromisso na agenda
-- e na ficha do cliente. Regras:
--   * vínculo pelo celular normalizado, somente quando existe exatamente um cliente ativo com esse número
--     (número compartilhado fica sem vínculo automático — o sinal continua no histórico);
--   * reenvio do mesmo evento não duplica (o sinal é único por chave + event_id) e eventos diferentes para o
--     mesmo cliente e mesmo horário reaproveitam o compromisso já existente;
--   * intenção sem horário não cria compromisso: aparece só no histórico de atendimento da ficha;
--   * edição do sinal pelo proprietário (horário ou tipo) atualiza ou cancela o compromisso ainda agendado.

alter table crm.visits add column signal_id uuid unique references integrations.whatsapp_lead_signals(id);

-- Único cliente ativo com o celular; null quando não existe ou quando o número é compartilhado.
create or replace function integrations.unique_contact_by_mobile(p_mobile text) returns uuid
language sql stable security definer set search_path = '' as $$
  select case when count(*) = 1 then (array_agg(c.id))[1] end
  from crm.contacts c
  join crm.contact_roles r on r.contact_id = c.id and r.role = 'CUSTOMER' and r.active
  where c.mobile_e164 = p_mobile and c.merged_into_id is null
$$;

create or replace function integrations.sync_signal_visit(s integrations.whatsapp_lead_signals) returns void
language plpgsql security definer set search_path = '' as $$
declare v_contact uuid; v crm.visits%rowtype; v_opp uuid;
        v_note text := left(coalesce(nullif(btrim(s.product_interest), '') || ' — ', '') || s.note, 1000);
begin
  select * into v from crm.visits where signal_id = s.id for update;
  -- Sinal deixou de ser visita com horário: cancela o compromisso ainda agendado.
  if s.kind <> 'VISIT_INTENT' or s.scheduled_at is null then
    if found and v.state = 'SCHEDULED' then
      update crm.visits set state = 'CANCELLED', state_changed_at = now(), version = version + 1 where id = v.id;
    end if;
    return;
  end if;
  if found then
    if v.state = 'SCHEDULED' and (v.scheduled_at is distinct from s.scheduled_at or v.note is distinct from v_note) then
      update crm.visits set scheduled_at = s.scheduled_at, note = v_note, version = version + 1 where id = v.id;
    end if;
    return;
  end if;
  v_contact := integrations.unique_contact_by_mobile(s.mobile_e164);
  if v_contact is null then return; end if;
  -- Mesmo cliente e mesmo horário vindos por outro evento: não duplica.
  if exists (select 1 from crm.visits x where x.contact_id = v_contact and x.scheduled_at = s.scheduled_at
               and x.source = 'whatsapp_ai' and x.state <> 'CANCELLED') then
    return;
  end if;
  select o.id into v_opp from crm.opportunities o join crm.pipeline_stages st on st.id = o.stage_id
   where o.contact_id = v_contact and st.kind = 'OPEN' order by o.updated_at desc limit 1;
  insert into crm.visits (signal_id, contact_id, opportunity_id, scheduled_at, source, agent_client_id, note)
  values (s.id, v_contact, v_opp, s.scheduled_at, 'whatsapp_ai', s.client_id, v_note);
end $$;

create or replace function integrations.on_signal_visit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform integrations.sync_signal_visit(new);
  return new;
end $$;
create trigger whatsapp_signal_visit after insert or update of kind, scheduled_at, note, product_interest on integrations.whatsapp_lead_signals
  for each row execute function integrations.on_signal_visit();

-- Cliente cadastrado (ou celular corrigido) depois do sinal: cria os compromissos futuros pendentes.
create or replace function integrations.on_contact_mobile_visit_for(p_mobile text) returns void
language plpgsql security definer set search_path = '' as $$
declare s integrations.whatsapp_lead_signals%rowtype;
begin
  if p_mobile is null then return; end if;
  for s in select * from integrations.whatsapp_lead_signals
            where mobile_e164 = p_mobile and kind = 'VISIT_INTENT' and scheduled_at >= now() - interval '1 day' loop
    perform integrations.sync_signal_visit(s);
  end loop;
end $$;

create or replace function integrations.on_contact_mobile_visit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform integrations.on_contact_mobile_visit_for(new.mobile_e164);
  return new;
end $$;
create trigger contact_mobile_visit after insert or update of mobile_e164, merged_into_id on crm.contacts
  for each row execute function integrations.on_contact_mobile_visit();
-- O papel de cliente é gravado logo depois do contato; o vínculo exige o papel ativo.
create or replace function integrations.on_contact_role_visit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c crm.contacts%rowtype;
begin
  if new.role <> 'CUSTOMER' or not new.active then return new; end if;
  select * into c from crm.contacts where id = new.contact_id;
  perform integrations.on_contact_mobile_visit_for(c.mobile_e164);
  return new;
end $$;

create trigger contact_role_visit after insert or update of active on crm.contact_roles
  for each row execute function integrations.on_contact_role_visit();

-- Sinais já recebidos: cria os compromissos de visitas futuras com cliente único.
do $$
declare s integrations.whatsapp_lead_signals%rowtype;
begin
  for s in select * from integrations.whatsapp_lead_signals where kind = 'VISIT_INTENT' and scheduled_at >= now() - interval '1 day' loop
    perform integrations.sync_signal_visit(s);
  end loop;
end $$;

-- Ficha do cliente: compromissos e histórico de atendimento da Karen.
create or replace function api.contact_whatsapp(p_actor uuid, p_contact uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); c crm.contacts%rowtype; v_unique boolean;
begin
  select * into c from crm.contacts where id = p_contact;
  if not found or not crm.can_see_contact(p_actor, v_role, p_contact) then perform api.fail('NOT_FOUND'); end if;
  v_unique := coalesce(integrations.unique_contact_by_mobile(c.mobile_e164) = c.id, false);
  return jsonb_build_object(
    'shared_number', c.mobile_e164 is not null and not v_unique,
    'visits', coalesce((select jsonb_agg(crm.visit_json(v) || jsonb_build_object('from_karen', v.signal_id is not null) order by v.scheduled_at desc)
      from crm.visits v where v.contact_id = c.id), '[]'::jsonb),
    'history', case when v_unique then coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'occurred_at', s.occurred_at,
        'scheduled_at', s.scheduled_at, 'product_interest', s.product_interest, 'budget_cents', s.budget_cents::text,
        'expected_purchase_date', s.expected_purchase_date, 'note', s.note,
        'visit_id', (select v.id from crm.visits v where v.signal_id = s.id)) order by s.occurred_at desc)
      from (select * from integrations.whatsapp_lead_signals where mobile_e164 = c.mobile_e164 order by occurred_at desc limit 50) s), '[]'::jsonb)
      else '[]'::jsonb end);
end $$;

revoke all on function integrations.unique_contact_by_mobile(text), integrations.sync_signal_visit(integrations.whatsapp_lead_signals),
  integrations.on_contact_mobile_visit_for(text) from public;
revoke execute on function api.contact_whatsapp(uuid, uuid) from public, anon, authenticated;
grant execute on function api.contact_whatsapp(uuid, uuid) to ninebike_api;
