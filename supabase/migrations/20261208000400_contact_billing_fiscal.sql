alter table crm.contacts
  add column billing_address jsonb check (jsonb_typeof(billing_address) = 'object'),
  add column tax_details jsonb check (jsonb_typeof(tax_details) = 'object');

create or replace function crm.contact_json(c crm.contacts, p_role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'person_type', c.person_type, 'trade_name', c.trade_name,
    'mobile_phone', c.mobile_e164, 'phone', c.phone, 'cpf', c.cpf, 'cnpj', c.cnpj, 'email', c.email,
    'notes', c.note, 'address', c.address, 'owner_id', c.owner_id,
    'billing_address', case when p_role in ('OWNER', 'MANAGER') then c.billing_address end,
    'tax_details', case when p_role in ('OWNER', 'MANAGER') then c.tax_details end,
    'owner_name', (select name from identity.profiles where id = c.owner_id),
    'migration_pending', c.migration_pending,
    'birthday', case when c.birthday_day is null then null else
       jsonb_build_object('day', c.birthday_day, 'month', c.birthday_month, 'year', c.birthday_year) end,
    'roles', coalesce((select jsonb_agg(r.role order by r.role) from crm.contact_roles r
                        where r.contact_id = c.id and r.active), '[]'::jsonb),
    'version', c.version, 'created_at', c.created_at, 'updated_at', c.updated_at)
$$;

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
  if (v_is_supplier or p ?| array['trade_name', 'cnpj', 'address', 'billing_address', 'tax_details']) and not ('suppliers.write' = any(identity.role_permissions(v_role))) then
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
    billing_address = case when p ? 'billing_address' then nullif(jsonb_strip_nulls(nullif(p->'billing_address', 'null'::jsonb)), '{}'::jsonb) else billing_address end,
    tax_details = case when p ? 'tax_details' then nullif(jsonb_strip_nulls(nullif(p->'tax_details', 'null'::jsonb)), '{}'::jsonb) else tax_details end,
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
