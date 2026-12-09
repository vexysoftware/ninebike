create table identity.password_confirmations (
  user_id uuid not null references identity.profiles(id) on delete cascade,
  session_id uuid not null,
  verified_at timestamptz not null,
  primary key (user_id, session_id)
);
alter table identity.password_confirmations enable row level security;
revoke all on identity.password_confirmations from public, anon, authenticated, ninebike_api;

create function api.password_confirmation_target(p_actor uuid, p_aal2 boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_totp boolean := false; v_hits int;
begin
  perform identity.require_actor(p_actor, 'users.manage');
  if not p_aal2 and to_regclass('auth.mfa_factors') is not null then
    execute 'select exists(select 1 from auth.mfa_factors where user_id = $1 and status = ''verified'')' into v_totp using p_actor;
    if v_totp then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  end if;
  insert into integrations.api_rate (actor_id, window_start, hits)
    values (md5('confirm-password:' || p_actor)::uuid, date_trunc('minute', now()), 1)
    on conflict (actor_id, window_start) do update set hits = integrations.api_rate.hits + 1 returning hits into v_hits;
  if v_hits > 10 then return '{"limited":true}'::jsonb; end if;
  return (select jsonb_build_object('email', email) from identity.profiles where id = p_actor);
end $$;

create function api.password_confirmation_recent(p_actor uuid, p_session uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from identity.password_confirmations where user_id = p_actor
    and session_id = p_session and verified_at > now() - interval '5 minutes' and verified_at <= now())
$$;

create function api.password_confirmation_record(p_actor uuid, p_session uuid, p_request uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor, 'users.manage');
  delete from identity.password_confirmations where user_id = p_actor and verified_at <= now() - interval '5 minutes';
  insert into identity.password_confirmations (user_id, session_id, verified_at) values (p_actor, p_session, now())
    on conflict (user_id, session_id) do update set verified_at = excluded.verified_at;
  perform audit.record(jsonb_build_object('actor_id', p_actor, 'request_id', p_request),
    'password.confirmed', 'profile', p_actor, '{}'::jsonb);
  return true;
end $$;

revoke all on function api.password_confirmation_target(uuid, boolean), api.password_confirmation_recent(uuid, uuid),
  api.password_confirmation_record(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function api.password_confirmation_target(uuid, boolean), api.password_confirmation_recent(uuid, uuid),
  api.password_confirmation_record(uuid, uuid, uuid) to ninebike_api;

-- A função antiga ainda é chamada pelo deploy anterior enquanto a Vercel publica o novo bundle.
drop function api.device_factor(uuid),
  api.device_start(uuid, uuid, boolean, text), api.device_take_challenge(uuid, uuid, boolean, text),
  api.device_finish(uuid, uuid, boolean, jsonb, uuid);
