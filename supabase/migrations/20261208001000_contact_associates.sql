create table crm.contact_associates (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 200),
  department text check (length(department) <= 120),
  email text check (length(email) <= 320),
  phone text check (length(phone) <= 80),
  extension text check (length(extension) <= 40),
  version integer not null default 1 check (version > 0),
  deleted_at timestamptz
);
create index contact_associates_by_contact on crm.contact_associates (contact_id);
alter table crm.contact_associates enable row level security;
revoke all on crm.contact_associates from public, anon, authenticated, ninebike_api;

create table integrations.olist_contact_associate_import (
  external_id text primary key check (external_id ~ '^[0-9]+$'),
  contact_external_id text not null references integrations.olist_contact_import(external_id),
  associate_id uuid not null unique references crm.contact_associates(id),
  source jsonb not null,
  imported_at timestamptz not null default now()
);
alter table integrations.olist_contact_associate_import enable row level security;
revoke all on integrations.olist_contact_associate_import from public, anon, authenticated, ninebike_api;

create function crm.require_contact_associate_scope(p_actor uuid, p_contact uuid, p_write boolean)
returns void language plpgsql set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, case when p_write then 'crm.write' else 'crm.read' end);
begin
  if p_write then
    perform 1 from crm.contacts where id = p_contact for share;
  end if;
  if not exists (select 1 from crm.contacts where id = p_contact and merged_into_id is null)
      or not crm.can_see_contact(p_actor, v_role, p_contact) then
    perform api.fail('NOT_FOUND');
  end if;
  if p_write and not ('suppliers.write' = any(identity.role_permissions(v_role)))
      and exists (select 1 from crm.contact_roles where contact_id = p_contact and role = 'SUPPLIER' and active) then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('permission', 'suppliers.write'));
  end if;
end $$;

create function crm.validate_contact_associate(p jsonb, p_require_name boolean)
returns void language plpgsql immutable set search_path = '' as $$
declare
  v_field text; v_limit int; v_type text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then perform api.fail('VALIDATION_FAILED'); end if;
  for v_field, v_limit in values ('name', 200), ('department', 120), ('email', 320), ('phone', 80), ('extension', 40) loop
    v_type := jsonb_typeof(p->v_field);
    if (v_type is not null and v_type not in ('string', 'null'))
        or ((p_require_name or p ? 'name') and v_field = 'name' and nullif(btrim(p->>v_field), '') is null)
        or length(btrim(p->>v_field)) > v_limit then
      perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', v_field));
    end if;
  end loop;
end $$;

create function crm.contact_associate_json(a crm.contact_associates)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(a) - 'deleted_at'
$$;

create function api.contact_associate_list(p_actor uuid, p_contact uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform crm.require_contact_associate_scope(p_actor, p_contact, false);
  return (select coalesce(jsonb_agg(crm.contact_associate_json(a) order by lower(a.name), a.id), '[]'::jsonb)
    from crm.contact_associates a where a.contact_id = p_contact and a.deleted_at is null);
end $$;

create function api.contact_associate_create(p_ctx jsonb, p_contact uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a crm.contact_associates%rowtype;
begin
  perform crm.require_contact_associate_scope((p_ctx->>'actor_id')::uuid, p_contact, true);
  perform crm.validate_contact_associate(p, true);
  insert into crm.contact_associates (contact_id, name, department, email, phone, extension)
  values (p_contact, btrim(p->>'name'), nullif(btrim(p->>'department'), ''), nullif(btrim(p->>'email'), ''),
    nullif(btrim(p->>'phone'), ''), nullif(btrim(p->>'extension'), ''))
  returning * into a;
  perform audit.record(p_ctx, 'contact_associate.created', 'contact_associate', a.id,
    jsonb_build_object('contact_id', p_contact));
  return crm.contact_associate_json(a);
end $$;

create function api.contact_associate_update(p_ctx jsonb, p_contact uuid, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a crm.contact_associates%rowtype;
begin
  perform crm.require_contact_associate_scope((p_ctx->>'actor_id')::uuid, p_contact, true);
  select * into a from crm.contact_associates where id = p_id and contact_id = p_contact and deleted_at is null for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if a.version is distinct from (p->>'expected_version')::int then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('current_version', a.version));
  end if;
  perform crm.validate_contact_associate(p, false);
  update crm.contact_associates set
    name = case when p ? 'name' then btrim(p->>'name') else name end,
    department = case when p ? 'department' then nullif(btrim(p->>'department'), '') else department end,
    email = case when p ? 'email' then nullif(btrim(p->>'email'), '') else email end,
    phone = case when p ? 'phone' then nullif(btrim(p->>'phone'), '') else phone end,
    extension = case when p ? 'extension' then nullif(btrim(p->>'extension'), '') else extension end,
    version = version + 1
  where id = p_id returning * into a;
  perform audit.record(p_ctx, 'contact_associate.updated', 'contact_associate', a.id,
    jsonb_build_object('contact_id', p_contact, 'version', a.version, 'fields',
      (select jsonb_agg(key order by key) from jsonb_object_keys(p) as keys(key)
        where key in ('name', 'department', 'email', 'phone', 'extension'))));
  return crm.contact_associate_json(a);
end $$;

create function api.contact_associate_delete(p_ctx jsonb, p_contact uuid, p_id uuid, p_expected_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a crm.contact_associates%rowtype;
begin
  perform crm.require_contact_associate_scope((p_ctx->>'actor_id')::uuid, p_contact, true);
  select * into a from crm.contact_associates where id = p_id and contact_id = p_contact and deleted_at is null for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if a.version is distinct from p_expected_version then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('current_version', a.version));
  end if;
  update crm.contact_associates set deleted_at = now(), version = version + 1 where id = p_id returning * into a;
  perform audit.record(p_ctx, 'contact_associate.deleted', 'contact_associate', a.id,
    jsonb_build_object('contact_id', p_contact, 'version', a.version));
  return crm.contact_associate_json(a);
end $$;

create function integrations.import_olist_contact_associate(
  p_ctx jsonb, p_contact_external_id text, p_source jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_external_id text := btrim(p_source->>'ID');
  v_document text := nullif(regexp_replace(p_source->>'CNPJ Cliente', '[^0-9]', '', 'g'), '');
  v_contact_name text := nullif(btrim(lower(regexp_replace(p_source->>'Nome Cliente', '\s+', ' ', 'g'))), '');
  v_contact uuid; v_parent_external_id text; v_parent_matches integer; v_record jsonb;
  v_existing integrations.olist_contact_associate_import%rowtype;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'crm.manage');
  if v_external_id is null or v_external_id !~ '^[0-9]+$' or jsonb_typeof(p_source) is distinct from 'object' then
    perform api.fail('VALIDATION_FAILED');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('olist_contact_associate:' || v_external_id, 0));
  select * into v_existing from integrations.olist_contact_associate_import where external_id = v_external_id;
  if found then
    if (p_contact_external_id is not null and v_existing.contact_external_id <> p_contact_external_id)
        or v_existing.source is distinct from p_source then
      perform api.fail('IDEMPOTENCY_CONFLICT');
    end if;
    return jsonb_build_object('id', v_existing.associate_id, 'created', false);
  end if;
  lock table integrations.olist_contact_import in share mode;
  select count(*), (array_agg(contact_id))[1], min(external_id)
    into v_parent_matches, v_contact, v_parent_external_id
    from integrations.olist_contact_import
    where regexp_replace(source->'source_fields'->>'CNPJ / CPF', '[^0-9]', '', 'g') = v_document
      and btrim(lower(regexp_replace(source->'source_fields'->>'Nome', '\s+', ' ', 'g'))) = v_contact_name;
  if v_parent_matches <> 1 or (p_contact_external_id is not null and v_parent_external_id <> p_contact_external_id) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'contact_id', 'reason', 'source_parent_not_confirmed'));
  end if;
  v_record := api.contact_associate_create(p_ctx, v_contact, jsonb_build_object(
    'name', p_source->'Contato', 'department', p_source->'Setor', 'email', p_source->'E-mail',
    'phone', p_source->'Telefone', 'extension', p_source->'Ramal'));
  insert into integrations.olist_contact_associate_import (external_id, contact_external_id, associate_id, source)
  values (v_external_id, v_parent_external_id, (v_record->>'id')::uuid, p_source);
  return jsonb_build_object('id', v_record->>'id', 'created', true);
end $$;

revoke all on function crm.require_contact_associate_scope(uuid, uuid, boolean),
  crm.validate_contact_associate(jsonb, boolean), crm.contact_associate_json(crm.contact_associates),
  integrations.import_olist_contact_associate(jsonb, text, jsonb)
  from public, anon, authenticated, ninebike_api;

revoke all on function api.contact_associate_list(uuid, uuid), api.contact_associate_create(jsonb, uuid, jsonb),
  api.contact_associate_update(jsonb, uuid, uuid, jsonb), api.contact_associate_delete(jsonb, uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function api.contact_associate_list(uuid, uuid), api.contact_associate_create(jsonb, uuid, jsonb),
  api.contact_associate_update(jsonb, uuid, uuid, jsonb), api.contact_associate_delete(jsonb, uuid, uuid, integer)
  to ninebike_api;
