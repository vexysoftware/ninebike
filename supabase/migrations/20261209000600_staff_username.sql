alter table identity.profiles add column username text unique check (username ~ '^[a-z0-9._-]{3,32}$');
alter table identity.invitations add column username text check (username ~ '^[a-z0-9._-]{3,32}$');
create unique index invitations_pending_username on identity.invitations (username) where state = 'PENDING';

-- A resolução do identificador fica no servidor, atrás do limite por IP.
create function api.login_email(p_username text, p_rate_key uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_window timestamptz := date_trunc('minute', now()); v_hits int; v_email text;
begin
  insert into integrations.api_rate (actor_id, window_start, hits) values (p_rate_key, v_window, 1)
  on conflict (actor_id, window_start) do update set hits = integrations.api_rate.hits + 1 returning hits into v_hits;
  if v_hits > 30 then return '{"limited":true}'::jsonb; end if;
  select email into v_email from identity.profiles where username = p_username and active;
  return jsonb_build_object('email', v_email);
end $$;
revoke all on function api.login_email(text, uuid) from public, anon, authenticated;
grant execute on function api.login_email(text, uuid) to ninebike_api;

create function identity.sync_auth_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update identity.profiles set email = lower(new.email), version = version + 1, updated_at = now()
   where id = new.id and email is distinct from lower(new.email);
  return new;
end $$;
revoke all on function identity.sync_auth_email() from public, anon, authenticated, ninebike_api;
create trigger ninebike_sync_auth_email after update of email on auth.users
for each row when (old.email is distinct from new.email) execute function identity.sync_auth_email();

create function api.staff_email_target(p_actor uuid, p_user uuid, p_email text, p_recent boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_email text;
begin
  perform identity.require_actor(p_actor, 'users.manage');
  if not p_recent then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  select p.email into v_email from identity.profiles p join identity.user_roles r on r.user_id = p.id
   where p.id = p_user and r.role = 'SELLER' and p.username is not null and p.active;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if v_email = p_email then return '{"linked":true}'::jsonb; end if;
  if right(v_email, 17) is distinct from '@accounts.invalid' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'email', 'reason', 'email_already_linked'));
  end if;
  return '{"linked":false}'::jsonb;
end $$;
revoke all on function api.staff_email_target(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function api.staff_email_target(uuid, uuid, text, boolean) to ninebike_api;

create or replace function identity.on_auth_user_created()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_inv identity.invitations%rowtype; v_boot identity.bootstrap_owner%rowtype;
begin
  select * into v_inv from identity.invitations
   where email = lower(btrim(new.email)) and state = 'PENDING' for update;
  if found then
    insert into identity.profiles (id, name, email, username) values (new.id, v_inv.name, v_inv.email, v_inv.username);
    insert into identity.user_roles (user_id, role) values (new.id, v_inv.role);
    update identity.invitations set state = 'ACCEPTED', accepted_at = now(), profile_id = new.id where id = v_inv.id;
    insert into audit.audit_events (actor_id, actor_kind, action, resource_type, resource_id, decision, before_after)
    values (v_inv.invited_by, 'SYSTEM', 'invitation.accepted', 'profile', new.id, 'ALLOW', jsonb_build_object('role', v_inv.role));
    return new;
  end if;
  select * into v_boot from identity.bootstrap_owner where email = lower(btrim(new.email));
  if found and not exists (select 1 from identity.user_roles where role = 'OWNER') then
    insert into identity.profiles (id, name, email) values (new.id, v_boot.name, v_boot.email);
    insert into identity.user_roles (user_id, role) values (new.id, 'OWNER');
    delete from identity.bootstrap_owner;
    insert into audit.audit_events (actor_kind, action, resource_type, resource_id, decision) values ('SYSTEM', 'bootstrap.owner', 'profile', new.id, 'ALLOW');
  end if;
  return new;
end $$;
create or replace function api.admin_create_invitation(p_ctx jsonb, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_id uuid; v_email text := lower(btrim(p->>'email')); v_username text := p->>'username';
begin
  perform identity.require_actor(v_actor, 'users.manage');
  if coalesce((p_ctx->>'mfa_recent')::boolean, false) is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  if exists (select 1 from identity.profiles where lower(email) = v_email) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'email', 'reason', 'already_member'));
  end if;
  if exists (select 1 from identity.invitations where email = v_email and state = 'PENDING') then
    if v_username is not null and v_email = v_username || '@accounts.invalid' and p->>'profile' = 'SELLER' then
      select id into v_id from identity.invitations where email = v_email and state = 'PENDING'
        and username = v_username and role = 'SELLER';
      if found then return jsonb_build_object('id', v_id, 'email', v_email); end if;
    end if;
    perform api.fail('OPERATION_IN_PROGRESS', jsonb_build_object('reason', 'invitation_pending'));
  end if;
  if v_username is not null and exists (select 1 from identity.profiles where username = v_username) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'username', 'reason', 'duplicate'));
  end if;
  insert into identity.invitations (email, name, role, invited_by, username)
  values (v_email, btrim(p->>'name'), p->>'profile', v_actor, v_username) returning id into v_id;
  perform audit.record(p_ctx, 'invitation.created', 'invitation', v_id, jsonb_build_object('profile', p->>'profile'));
  return jsonb_build_object('id', v_id, 'email', v_email);
exception when unique_violation then
  perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'login_or_invitation_already_exists'));
end $$;
create or replace function api.session(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text; v jsonb;
begin
  perform identity.require_actor(p_actor);
  select r.role into v_role from identity.user_roles r where r.user_id = p_actor;
  select jsonb_build_object('user_id', p.id, 'name', p.name,
         'email', case when right(p.email, 17) <> '@accounts.invalid' then p.email end,
         'username', p.username, 'avatar', case when p.avatar_webp is not null then replace(encode(p.avatar_webp, 'base64'), chr(10), '') end, 'profile', v_role,
         'scope', 'STORE',
         'permissions', to_jsonb(identity.role_permissions(v_role)))
    into v from identity.profiles p where p.id = p_actor;
  return v;
end $$;
