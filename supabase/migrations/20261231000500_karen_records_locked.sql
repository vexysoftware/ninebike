-- A conversa pode trazer celular, e-mail ou os dois.
alter table integrations.whatsapp_lead_signals add column email text check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254);
alter table integrations.whatsapp_lead_signals alter column mobile_e164 drop not null,
  add constraint whatsapp_lead_signals_identified check (mobile_e164 is not null or email is not null);
create index whatsapp_lead_signals_email on integrations.whatsapp_lead_signals (email, occurred_at desc) where email is not null;
create index if not exists contacts_email on crm.contacts (email) where email is not null;
create index if not exists contacts_cpf on crm.contacts (cpf) where cpf is not null;

-- O que a Karen registra não pode ser alterado por ninguém da loja, nem pelo proprietário: é a base da venda da IA.
drop function api.whatsapp_signal_update(jsonb, uuid, jsonb);
drop function api.ai_attribution_remove(jsonb, uuid, jsonb);

create function integrations.protect_signal() returns trigger language plpgsql set search_path = '' as $$
begin
  -- Só o próprio sistema liga a conversa ao cartão e ao cliente, uma única vez.
  if tg_op = 'UPDATE' and to_jsonb(new) - 'opportunity_id' - 'created_contact_id' = to_jsonb(old) - 'opportunity_id' - 'created_contact_id'
     and (old.opportunity_id is null or new.opportunity_id = old.opportunity_id)
     and (old.created_contact_id is null or new.created_contact_id = old.created_contact_id) then
    return new;
  end if;
  raise exception 'registro da Karen é imutável' using errcode = 'insufficient_privilege';
end $$;
create trigger whatsapp_signal_locked before update or delete on integrations.whatsapp_lead_signals
  for each row execute function integrations.protect_signal();
create trigger ai_attribution_locked before update or delete on integrations.ai_attributions
  for each row execute function audit.forbid_mutation();

-- A conferência "caiu na conta" é feita uma vez só.
create or replace function api.ai_charge_review(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x finance.ai_charges%rowtype; v_before jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'ai.manage');
  select * into x from finance.ai_charges where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if x.confirmation <> 'PENDING' then perform api.fail('VERSION_CONFLICT', jsonb_build_object('reason', 'charge_already_reviewed')); end if;
  if p->>'order_id' is not null and not exists (select 1 from sales.orders where id = (p->>'order_id')::uuid and contact_id = x.contact_id) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'order_id', 'reason', 'order_of_other_customer'));
  end if;
  v_before := jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id);
  update finance.ai_charges set confirmation = p->>'confirmation', confirmed_by = (p_ctx->>'actor_id')::uuid, confirmed_at = now(),
         confirmation_note = nullif(btrim(p->>'note'), ''), order_id = coalesce((p->>'order_id')::uuid, order_id), version = version + 1
   where id = p_id returning * into x;
  perform audit.record(p_ctx, 'ai_charge.reviewed', 'ai_charge', p_id, audit.diff(v_before,
    jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id)));
  return finance.ai_charge_json(x);
end $$;

-- Venda reconhecida como da Karen no momento em que acontece. Trocar o celular do cliente ou criar outro cadastro depois não desfaz.
create table integrations.karen_sales (
  origin text not null check (origin in ('NINEBIKE', 'OLIST')),
  sale_id text not null,
  label text,
  contact_id uuid references crm.contacts(id),
  customer_name text,
  sold_at timestamptz not null,
  total_cents bigint,
  kind text not null,
  occurred_at timestamptz not null,
  recognized_at timestamptz not null default now(),
  primary key (origin, sale_id)
);
alter table integrations.karen_sales enable row level security;
revoke all on integrations.karen_sales from public, anon, authenticated, ninebike_api;
create trigger karen_sales_locked before update or delete on integrations.karen_sales
  for each row execute function audit.forbid_mutation();

-- Celular ou telefone escrito de qualquer jeito vira +55DDD9XXXXXXXX; o que não é celular brasileiro vira nulo.
create function integrations.norm_mobile(p text) returns text language sql immutable set search_path = '' as $$
  select case when d ~ '^[1-9]{2}9[0-9]{8}$' then '+55' || d when d ~ '^[1-9]{2}[6-9][0-9]{7}$' then '+55' || left(d, 2) || '9' || substr(d, 3) end
    from (select case when length(x) in (12, 13) and x like '55%' then substr(x, 3) else x end d
            from (select ltrim(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '0') x) a) b
$$;
create function integrations.norm_email(p text) returns text language sql immutable set search_path = '' as $$
  select case when e ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then e end from (select lower(btrim(coalesce(p, ''))) e) x
$$;

-- Tudo que identifica o comprador: o que foi gravado no pedido, o cadastro de hoje e as pessoas vinculadas a ele.
create function integrations.contact_keys(p_contact uuid) returns table (mobile text, email text)
language sql stable security definer set search_path = '' as $$
  select c.mobile_e164, c.email from crm.contacts c where c.id = p_contact
  union select integrations.norm_mobile(c.phone), null from crm.contacts c where c.id = p_contact
  union select integrations.norm_mobile(a.phone), integrations.norm_email(a.email) from crm.contact_associates a where a.contact_id = p_contact and a.deleted_at is null
$$;

-- Todos os cadastros da mesma pessoa. E-mail ou CPF repetido em mais de três cadastros é preenchimento genérico e não liga ninguém.
create function integrations.same_person(p_contact uuid, p_mobiles text[], p_emails text[]) returns table (contact_id uuid)
language sql stable security definer set search_path = '' as $$
  select p_contact where p_contact is not null
  union select c.id from crm.contacts c where c.mobile_e164 = any (p_mobiles)
  union select c.id from crm.contacts c where c.email = any (p_emails) and (select count(*) from crm.contacts y where y.email = c.email) <= 3
  union select c.id from crm.contacts me join crm.contacts c on (c.cpf = me.cpf or c.cnpj = me.cnpj)
    where me.id = p_contact and (select count(*) from crm.contacts y where y.cpf = me.cpf or y.cnpj = me.cnpj) <= 3
$$;

-- É venda da Karen quando o celular OU o e-mail do comprador é o da conversa, ou quando é a mesma pessoa do cartão que ela abriu.
-- Vale toda compra em até 90 dias: contar só a primeira deixaria registrar uma venda pequena antes para esconder a grande.
create function integrations.karen_match(o sales.orders) returns table (kind text, occurred_at timestamptz, opportunity_id uuid)
language sql stable security definer set search_path = '' as $$
  with keys as (
    select array_remove(array_agg(k.mobile), null) mobiles, array_remove(array_agg(k.email), null) emails from (
      select integrations.norm_mobile(o.customer_snapshot->>'mobile') mobile, integrations.norm_email(o.customer_snapshot->>'email') email
      union select x.mobile, x.email from integrations.contact_keys(o.contact_id) x) k
  ), people as (
    select p.contact_id from keys, integrations.same_person(o.contact_id, keys.mobiles, keys.emails) p
  )
  select s.kind, s.occurred_at, s.opportunity_id
    from keys, integrations.whatsapp_lead_signals s left join crm.opportunities p on p.id = s.opportunity_id
   where s.kind <> 'WORKSHOP' and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
     and (s.mobile_e164 = any (keys.mobiles) or s.email = any (keys.emails)
       or p.contact_id in (select contact_id from people) or s.created_contact_id in (select contact_id from people))
   order by s.occurred_at desc limit 1
$$;

create function integrations.karen_sale(o sales.orders) returns table (kind text, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select x.kind, x.occurred_at from (
    select 0 pick, k.kind, k.occurred_at from integrations.karen_sales k where k.origin = 'NINEBIKE' and k.sale_id = o.id::text
    union all select 1, m.kind, m.occurred_at from integrations.karen_match(o) m) x order by x.pick limit 1
$$;

create or replace function integrations.order_from_karen(o sales.orders) returns boolean
language sql stable security definer set search_path = '' as $$
  select o.commercial_state <> 'CANCELLED' and exists (select 1 from integrations.karen_sale(o))
$$;

create function integrations.recognize_karen_sale() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into integrations.karen_sales (origin, sale_id, label, contact_id, customer_name, sold_at, total_cents, kind, occurred_at)
  select 'NINEBIKE', new.id::text, new.display_number::text, new.contact_id, new.customer_snapshot->>'name', new.confirmed_at, new.total_cents, m.kind, m.occurred_at
    from integrations.karen_match(new) m on conflict do nothing;
  return new;
end $$;
create trigger order_karen_sale after insert on sales.orders for each row execute function integrations.recognize_karen_sale();

create function integrations.karen_history_match() returns table (external_id text, order_number text, contact_id uuid, customer_name text,
  sold_at timestamptz, total_cents bigint, kind text, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select distinct on (b.external_id) b.external_id, b.label, c.id, c.name, b.sold_at, b.total_cents, s.kind, s.occurred_at
    from integrations.whatsapp_lead_signals s
    left join crm.opportunities p on p.id = s.opportunity_id
    cross join lateral integrations.same_person(coalesce(p.contact_id, s.created_contact_id), array[s.mobile_e164], array[s.email]) who
    join crm.contacts c on c.id = who.contact_id
    cross join lateral integrations.olist_purchases(c.id, s.mobile_e164) b
   where s.kind <> 'WORKSHOP' and b.sold_at >= s.occurred_at and b.sold_at < s.occurred_at + interval '90 days'
     -- Pedido e nota do mesmo dia são a mesma compra: vale o pedido.
     and not (b.label like 'NF-e %' and exists (select 1 from integrations.olist_purchases(c.id, s.mobile_e164) d where d.label like 'Pedido %' and d.sold_at = b.sold_at))
   order by b.external_id, s.occurred_at desc, (c.mobile_e164 = s.mobile_e164) desc nulls last, c.created_at
$$;

insert into integrations.karen_sales (origin, sale_id, label, contact_id, customer_name, sold_at, total_cents, kind, occurred_at)
select 'OLIST', external_id, order_number, contact_id, customer_name, sold_at, total_cents, kind, occurred_at from integrations.karen_history_match();
insert into integrations.karen_sales (origin, sale_id, label, contact_id, customer_name, sold_at, total_cents, kind, occurred_at)
select 'NINEBIKE', o.id::text, o.display_number::text, o.contact_id, o.customer_snapshot->>'name', o.confirmed_at, o.total_cents, m.kind, m.occurred_at
  from sales.orders o cross join lateral integrations.karen_match(o) m where o.commercial_state <> 'CANCELLED' on conflict do nothing;

create or replace function integrations.karen_olist_sales() returns table (external_id text, order_number text, contact_id uuid, customer_name text,
  sold_at timestamptz, total_cents bigint, kind text, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select k.sale_id, k.label, k.contact_id, k.customer_name, k.sold_at, k.total_cents, k.kind, k.occurred_at
    from integrations.karen_sales k where k.origin = 'OLIST'
  union all
  select h.* from integrations.karen_history_match() h
   where not exists (select 1 from integrations.karen_sales k where k.origin = 'OLIST' and k.sale_id = h.external_id)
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
    from sales.orders o cross join lateral integrations.karen_sale(o) s
    where o.commercial_state <> 'CANCELLED' and o.confirmed_at >= v_from and o.confirmed_at < v_to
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

revoke all on function integrations.protect_signal(), integrations.norm_mobile(text), integrations.norm_email(text), integrations.contact_keys(uuid),
  integrations.same_person(uuid, text[], text[]), integrations.karen_match(sales.orders), integrations.karen_sale(sales.orders),
  integrations.recognize_karen_sale(), integrations.karen_history_match() from public, anon, authenticated, ninebike_api;

-- O sistema de origem não aparece mais nas telas.
update finance.expenses set note = regexp_replace(note, '^Olist ID \d+\. Consta em aberto no Olist desde', 'Em aberto desde'), version = version + 1
 where note ~ '^Olist ID \d+\. Consta em aberto no Olist desde';
-- Código provisório de quem não tem SKU: sai na nota fiscal, então não leva o nome do sistema anterior.
update inventory.products set sku = 'IMP-' || substr(sku, 7), version = version + 1 where sku like 'OLIST-%';
