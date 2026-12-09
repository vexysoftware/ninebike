alter table identity.profiles add column avatar_webp bytea
  check (octet_length(avatar_webp) <= 131072);

create function api.profile_update(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := (p_ctx->>'actor_id')::uuid;
begin
  perform identity.require_actor(actor);
  update identity.profiles set name = btrim(p->>'name'),
    avatar_webp = case when p ? 'avatar' then decode(p->>'avatar', 'base64') else avatar_webp end,
    version = version + 1, updated_at = now()
  where id = actor;
  perform audit.record(p_ctx, 'profile.updated', 'profile', actor,
    jsonb_build_object('avatar_changed', p ? 'avatar'));
  return jsonb_build_object('id', actor);
end $$;

revoke execute on function api.profile_update(jsonb, jsonb) from public, anon, authenticated;
grant execute on function api.profile_update(jsonb, jsonb) to ninebike_api;

create or replace function api.session(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text; v jsonb;
begin
  perform identity.require_actor(p_actor);
  select r.role into v_role from identity.user_roles r where r.user_id = p_actor;
  select jsonb_build_object('user_id', p.id, 'name', p.name, 'email', p.email, 'avatar', case when p.avatar_webp is not null then replace(encode(p.avatar_webp, 'base64'), chr(10), '') end, 'profile', v_role,
         'scope', 'STORE',
         'permissions', to_jsonb(identity.role_permissions(v_role)))
    into v from identity.profiles p where p.id = p_actor;
  return v;
end $$;

create or replace function api.file_complete(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; f integrations.files%rowtype;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  select * into f from integrations.files where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if f.state <> 'PENDING' then return jsonb_build_object('id', p_id, 'state', f.state); end if;
  update integrations.files set state = case when (p->>'accepted')::boolean then 'READY' else 'REJECTED' end,
         content_type = p->>'content_type', size_bytes = (p->>'size_bytes')::int, sha256 = p->>'sha256', completed_at = now()
   where id = p_id;
  if (p->>'accepted')::boolean then
    update inventory.products set primary_photo_id = p_id, version = version + 1, updated_at = now()
     where id = f.product_id and (primary_photo_id is null or coalesce((p->>'make_cover')::boolean, false));
    perform audit.record(p_ctx, 'product.photo_added', 'product', f.product_id, jsonb_build_object('file_id', p_id));
  end if;
  return jsonb_build_object('id', p_id, 'state', case when (p->>'accepted')::boolean then 'READY' else 'REJECTED' end);
end $$;
