create function crm.olist_birthday(raw_date text) returns date
language plpgsql stable set search_path = '' as $$
declare parts text[]; born date;
begin
  parts := regexp_match(btrim(raw_date), '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})$');
  if parts is null or parts[3]::int < 1900 then return null; end if;
  born := make_date(parts[3]::int, parts[2]::int, parts[1]::int);
  return case when born <= (now() at time zone 'America/Sao_Paulo')::date then born end;
exception when datetime_field_overflow then return null;
end $$;
revoke all on function crm.olist_birthday(text) from public, anon, authenticated, ninebike_api;

with candidates as (
  select c.id, crm.olist_birthday(s.source->'source_fields'->>'Data nascimento') as born
  from crm.contacts c join integrations.olist_contact_import s on s.contact_id = c.id
  where c.person_type = 'PF' and c.merged_into_id is null and c.birthday_day is null
)
update crm.contacts c
set birthday_day = extract(day from x.born), birthday_month = extract(month from x.born),
  birthday_year = extract(year from x.born), version = c.version + 1, updated_at = now()
from candidates x where c.id = x.id and x.born is not null and c.birthday_day is null;

-- O número externo é pesquisável e independente da sequência interna.
alter table crm.workshop_orders add column olist_id text unique check (olist_id ~ '^[0-9]+$'),
  add column olist_number integer unique check (olist_number > 0);
alter table crm.workshop_orders alter column equipment drop not null,
  alter column problem drop not null,
  add check (olist_id is not null or (equipment is not null and problem is not null));

create or replace function api.workshop_order_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, 'crm.read');
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 100);
  v_query text := nullif(lower(btrim(p->>'q')), '');
  v_data jsonb; v_more boolean;
begin
  with page as (
    select o, o.number, c.name
    from crm.workshop_orders o join crm.contacts c on c.id = o.contact_id
    where crm.can_see_contact(p_actor, v_role, c.id)
      and (p->>'state' is null or o.state = p->>'state')
      and (p->>'contact_id' is null or o.contact_id = (p->>'contact_id')::uuid)
      and (p->>'before' is null or o.number < (p->>'before')::int)
      and (v_query is null or o.number::text = ltrim(v_query, '#')
        or o.olist_number::text = ltrim(v_query, '#')
        or strpos(lower(c.name), v_query) > 0 or strpos(lower(o.equipment), v_query) > 0
        or strpos(lower(o.serial_number), v_query) > 0)
    order by o.number desc limit v_limit + 1
  )
  select coalesce(jsonb_agg(crm.workshop_order_json(o, name) order by number desc), '[]'::jsonb), count(*) > v_limit
    into v_data, v_more from page;
  if v_more then v_data := v_data - (jsonb_array_length(v_data) - 1); end if;
  return jsonb_build_object('data', v_data, 'has_more', v_more);
end $$;
