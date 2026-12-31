-- E-mail opcional informado na conversa entra no cadastro de quem já é cliente.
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
  -- O que o cliente contou à Karen completa o cadastro; o que já está preenchido nunca é trocado.
  if (c.email is null and s.email is not null) or (c.mobile_e164 is null and s.mobile_e164 is not null) then
    update crm.contacts set email = coalesce(email, s.email), mobile_e164 = coalesce(mobile_e164, s.mobile_e164),
      version = version + 1, updated_at = now() where id = c.id returning * into c;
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
