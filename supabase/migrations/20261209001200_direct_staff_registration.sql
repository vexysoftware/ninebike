create or replace function api.admin_create_invitation(p_ctx jsonb, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  target identity.invitations%rowtype;
  target_email text := lower(btrim(p->>'email'));
  target_username text := p->>'username';
begin
  perform identity.require_actor(actor, 'users.manage');
  if coalesce((p_ctx->>'mfa_recent')::boolean, false) is not true then perform api.fail('MFA_RECENCY_REQUIRED'); end if;
  if exists (select 1 from identity.profiles where lower(email) = target_email) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'email', 'reason', 'already_member'));
  end if;
  select * into target from identity.invitations where email=target_email and state='PENDING';
  if found then
    if coalesce((p->>'password_account')::boolean,false) and target_username is not null
       and target.username=target_username and target.role=p->>'profile' and target.invited_by=actor then
      return jsonb_build_object('id', target.id, 'email', target_email);
    end if;
    perform api.fail('OPERATION_IN_PROGRESS', jsonb_build_object('reason', 'invitation_pending'));
  end if;
  if target_username is not null and exists (select 1 from identity.profiles where username=target_username) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'username', 'reason', 'duplicate'));
  end if;
  insert into identity.invitations (email, name, role, invited_by, username)
    values (target_email, btrim(p->>'name'), p->>'profile', actor, target_username) returning * into target;
  perform audit.record(p_ctx, 'invitation.created', 'invitation', target.id, jsonb_build_object('profile', target.role));
  return jsonb_build_object('id', target.id, 'email', target_email);
exception when unique_violation then
  perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'login_or_invitation_already_exists'));
end $$;
