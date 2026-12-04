create table identity.confirmation_devices (
  user_id uuid primary key references identity.profiles(id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null check (counter >= 0),
  legacy_allowed boolean not null
);

create table identity.device_confirmations (
  user_id uuid not null references identity.profiles(id) on delete cascade,
  session_id uuid not null,
  challenge text,
  registration boolean not null,
  expires_at timestamptz not null,
  verified_at timestamptz,
  primary key (user_id, session_id)
);

alter table identity.confirmation_devices enable row level security;
alter table identity.device_confirmations enable row level security;
revoke all on identity.confirmation_devices, identity.device_confirmations from public, anon, authenticated;

create function api.device_factor(p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_device identity.confirmation_devices%rowtype;
  v_legacy boolean := false;
begin
  perform identity.require_actor(p_actor, 'users.manage');
  select * into v_device from identity.confirmation_devices where user_id = p_actor;
  if to_regclass('auth.mfa_factors') is not null then
    execute 'select exists(select 1 from auth.mfa_factors where user_id = $1 and status = ''verified'')'
      into v_legacy using p_actor;
  end if;
  return jsonb_build_object('id', v_device.credential_id, 'public_key', v_device.public_key,
    'counter', v_device.counter, 'legacy_factor', v_legacy, 'legacy_allowed', coalesce(v_device.legacy_allowed, true));
end $$;

create function api.device_recent(p_actor uuid, p_session uuid, p_totp boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select (p_totp and not exists (select 1 from identity.confirmation_devices d where d.user_id = p_actor and not d.legacy_allowed))
    or exists (select 1 from identity.device_confirmations c
    where c.user_id = p_actor and c.session_id = p_session
      and c.verified_at > now() - interval '5 minutes' and c.verified_at <= now())
$$;

create function api.device_start(p_actor uuid, p_session uuid, p_registration boolean, p_challenge text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'users.manage');
  delete from identity.device_confirmations where user_id = p_actor
    and expires_at < now() and coalesce(verified_at, '-infinity') <= now() - interval '5 minutes';
  insert into identity.device_confirmations (user_id, session_id, registration, challenge, expires_at)
    values (p_actor, p_session, p_registration, p_challenge, now() + interval '3 minutes')
    on conflict (user_id, session_id) do update set registration = excluded.registration,
      challenge = excluded.challenge, expires_at = excluded.expires_at;
  return true;
end $$;

create function api.device_take_challenge(p_actor uuid, p_session uuid, p_registration boolean, p_challenge text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'users.manage');
  update identity.device_confirmations set challenge = null
    where user_id = p_actor and session_id = p_session and registration = p_registration
      and challenge = p_challenge and expires_at > now();
  return found;
end $$;

create function api.device_finish(p_actor uuid, p_session uuid, p_registration boolean, p_factor jsonb, p_request uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_id text := p_factor->>'id';
begin
  perform identity.require_actor(p_actor, 'users.manage');
  if p_registration then
    insert into identity.confirmation_devices (user_id, credential_id, public_key, counter, legacy_allowed)
      values (p_actor, v_id, p_factor->>'public_key', (p_factor->>'counter')::bigint, (p_factor->>'legacy_allowed')::boolean)
      on conflict (user_id) do nothing;
    if not found then perform api.fail('VERSION_CONFLICT'); end if;
    perform audit.record(jsonb_build_object('actor_id', p_actor, 'request_id', p_request),
      'device.registered', 'profile', p_actor, '{}'::jsonb);
  else
    update identity.confirmation_devices set counter = (p_factor->>'counter')::bigint
      where user_id = p_actor and credential_id = v_id and counter = (p_factor->>'previous_counter')::bigint;
    if not found then perform api.fail('VERSION_CONFLICT'); end if;
  end if;
  update identity.device_confirmations set verified_at = now()
    where user_id = p_actor and session_id = p_session;
  return true;
end $$;

revoke execute on function api.device_factor(uuid), api.device_recent(uuid, uuid, boolean),
  api.device_start(uuid, uuid, boolean, text), api.device_take_challenge(uuid, uuid, boolean, text),
  api.device_finish(uuid, uuid, boolean, jsonb, uuid) from public, anon, authenticated;
grant execute on function api.device_factor(uuid), api.device_recent(uuid, uuid, boolean),
  api.device_start(uuid, uuid, boolean, text), api.device_take_challenge(uuid, uuid, boolean, text),
  api.device_finish(uuid, uuid, boolean, jsonb, uuid) to ninebike_api;
