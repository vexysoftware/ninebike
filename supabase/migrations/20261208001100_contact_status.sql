alter table crm.contacts add column directory_status text check (directory_status in ('active', 'inactive'));

create function crm.contact_status(c crm.contacts) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(c.directory_status,
    (select case lower(btrim(o.source->'source_fields'->>'Situação'))
      when 'inativo' then 'inactive' when 'excluído' then 'deleted' else 'active' end
     from integrations.olist_contact_import o where o.contact_id = c.id), 'active')
$$;

create function api.contact_set_status(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  role text := identity.require_actor(actor, 'suppliers.write');
  c crm.contacts%rowtype;
  previous_status text;
  next_status text := p->>'status';
begin
  select * into c from crm.contacts where id = p_id for update;
  if not found or c.merged_into_id is not null or not crm.can_see_contact(actor, role, p_id) then perform api.fail('NOT_FOUND'); end if;
  if c.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  previous_status := crm.contact_status(c);
  if previous_status = 'deleted' or next_status not in ('active', 'inactive') then perform api.fail('VALIDATION_FAILED'); end if;
  if previous_status = next_status then return crm.contact_json(c, role); end if;
  if next_status = 'active' and c.directory_status is null then
    update crm.contact_roles set active = true where contact_id = p_id;
  end if;
  update crm.contacts set directory_status = next_status, version = version + 1, updated_at = now()
  where id = p_id returning * into c;
  perform audit.record(p_ctx, 'contact.status_changed', 'contact', p_id,
    jsonb_build_object('before', previous_status, 'after', next_status, 'reason', p->>'reason'));
  return crm.contact_json(c, role);
end $$;

create function crm.require_active_contact_for_new_record() returns trigger
language plpgsql set search_path = '' as $$
declare
  c crm.contacts%rowtype;
begin
  select * into c from crm.contacts where id = new.contact_id for share;
  if found and crm.contact_status(c) <> 'active' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'contact_id', 'reason', 'inactive_contact'));
  end if;
  return new;
end $$;

create trigger opportunity_requires_active_contact before insert on crm.opportunities
for each row execute function crm.require_active_contact_for_new_record();
create trigger quote_requires_active_contact before insert on sales.quotes
for each row when (new.revision = 1) execute function crm.require_active_contact_for_new_record();
create trigger workshop_requires_active_contact before insert on crm.workshop_orders
for each row execute function crm.require_active_contact_for_new_record();

revoke all on function crm.contact_status(crm.contacts), crm.require_active_contact_for_new_record(), api.contact_set_status(jsonb, uuid, jsonb)
  from public, anon, authenticated, ninebike_api;
grant execute on function api.contact_set_status(jsonb, uuid, jsonb) to ninebike_api;

create or replace function crm.contact_json(c crm.contacts, p_role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'person_type', c.person_type, 'trade_name', c.trade_name,
    'mobile_phone', c.mobile_e164, 'phone', c.phone, 'cpf', c.cpf, 'cnpj', c.cnpj, 'email', c.email,
    'notes', c.note, 'address', c.address, 'owner_id', c.owner_id,
    'billing_address', case when p_role in ('OWNER', 'MANAGER') then c.billing_address end,
    'tax_details', case when p_role in ('OWNER', 'MANAGER') then c.tax_details end,
    'owner_name', (select name from identity.profiles where id = c.owner_id),
    'migration_pending', c.migration_pending, 'status', crm.contact_status(c),
    'birthday', case when c.birthday_day is null then null else
       jsonb_build_object('day', c.birthday_day, 'month', c.birthday_month, 'year', c.birthday_year) end,
    'roles', coalesce((select jsonb_agg(r.role order by r.role) from crm.contact_roles r
                        where r.contact_id = c.id and r.active), '[]'::jsonb),
    'version', c.version, 'created_at', c.created_at, 'updated_at', c.updated_at)
$$;

create or replace function api.contact_list(p_actor uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, 'crm.read');
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100);
  v_q text := nullif(btrim(p->>'q'), '');
  v_digits text := nullif(regexp_replace(coalesce(p->>'q', ''), '\D', '', 'g'), '');
  v_status text := p->>'status';
  v_city text := p->>'city';
  v_by_name boolean := coalesce(p->>'sort' = 'name', false);
  v_rows jsonb; v_more boolean; v_total int;
begin
  if p->>'role' = 'SUPPLIER' and not ('suppliers.read' = any(identity.role_permissions(v_role))) then
    perform api.fail('PERMISSION_DENIED');
  end if;
  with filtered as (
    select c as contact, c.id, c.created_at, lower(c.name) as sort_name, legacy.status, legacy.code
      from crm.contacts c
      left join integrations.olist_contact_import o on o.contact_id = c.id
      cross join lateral (select crm.contact_status(c) as status,
        nullif(btrim(o.source->'source_fields'->>'Código'), '') as code) legacy
     where c.merged_into_id is null
       and crm.can_see_contact(p_actor, v_role, c.id)
       and (p->>'role' is null or exists (select 1 from crm.contact_roles r where r.contact_id = c.id
            and r.role = p->>'role' and (r.active or (v_status is not null and legacy.status <> 'active'))))
       and (p->>'owner_id' is null or c.owner_id = (p->>'owner_id')::uuid)
       and (v_status = 'all' or legacy.status = coalesce(v_status, 'active') or
            (v_status = 'review' and legacy.status = 'active' and c.migration_pending))
       and (v_city is null or strpos(lower(c.address->>'city'), lower(v_city)) > 0)
       and (v_q is null or c.name ilike '%' || v_q || '%' or c.trade_name ilike '%' || v_q || '%'
            or c.email ilike '%' || v_q || '%' or legacy.code ilike v_q
            or (v_digits is not null and length(v_digits) >= 4
                and (c.mobile_e164 like '%' || v_digits || '%' or c.cpf like v_digits || '%'
                     or c.cnpj like v_digits || '%' or regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')))
  ), page as (
    select * from filtered
     where p->>'cursor_id' is null
        or (v_by_name and (sort_name, id) > (lower(p->>'cursor_name'), (p->>'cursor_id')::uuid))
        or (not v_by_name and (created_at, id) < ((p->>'cursor_created_at')::timestamptz, (p->>'cursor_id')::uuid))
     order by case when v_by_name then sort_name end, case when v_by_name then id end,
              case when not v_by_name then created_at end desc, id desc
     limit v_limit + 1
  )
  select coalesce(jsonb_agg(crm.contact_json(contact, v_role) || case when v_status is null then '{}'::jsonb else
           jsonb_build_object('status', status, 'registration_code', code) || case when status <> 'active' then
             jsonb_build_object('roles', (select coalesce(jsonb_agg(r.role order by r.role), '[]'::jsonb)
               from crm.contact_roles r where r.contact_id = page.id)) else '{}'::jsonb end end
           order by case when v_by_name then sort_name end, case when v_by_name then id end,
                    case when not v_by_name then created_at end desc, id desc), '[]'::jsonb),
         count(*) > v_limit, case when v_status is not null then (select count(*) from filtered) end
    into v_rows, v_more, v_total from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more, 'total', v_total);
end $$;
