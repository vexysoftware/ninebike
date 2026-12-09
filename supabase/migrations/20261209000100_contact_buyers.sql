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
       and (not coalesce((p->>'buyers')::boolean, false) or exists (
         select 1 from sales.orders o where o.contact_id = c.id
           and o.commercial_state in ('CONFIRMED', 'CLOSED')
           and (v_role in ('OWNER', 'MANAGER') or o.owner_id = p_actor)
       ))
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
