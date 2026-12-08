-- Trilha de alterações dos registros da IA: autor, data/hora (audit_events), antes, depois e campos alterados.
-- Antes, conferência de cobrança, contestação de atribuição, desligamento de webhook e revogação de chave
-- gravavam só o pedido (valor novo) ou nada.

-- {before, after, changed[]}: compara campo a campo, ignorando controle interno (versão).
create or replace function audit.diff(p_before jsonb, p_after jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('before', p_before, 'after', p_after,
    'changed', coalesce((select jsonb_agg(k order by k) from (
      select key k from jsonb_each(coalesce(p_after, '{}'::jsonb))
      union select key from jsonb_each(coalesce(p_before, '{}'::jsonb))) keys
      where k <> 'version' and (p_before->k) is distinct from (p_after->k)), '[]'::jsonb)) || coalesce(p_extra, '{}'::jsonb)
$$;

create or replace function api.ai_charge_review(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x finance.ai_charges%rowtype; v_before jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'finance.manage');
  select * into x from finance.ai_charges where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  if p->>'order_id' is not null and not exists (select 1 from sales.orders where id = (p->>'order_id')::uuid and contact_id = x.contact_id) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'order_id', 'reason', 'order_of_other_customer'));
  end if;
  v_before := jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id);
  update finance.ai_charges set confirmation = p->>'confirmation', confirmed_by = (p_ctx->>'actor_id')::uuid, confirmed_at = now(),
         confirmation_note = nullif(btrim(p->>'note'), ''), order_id = coalesce((p->>'order_id')::uuid, order_id), version = version + 1
   where id = p_id returning * into x;
  perform audit.record(p_ctx, 'ai_charge.reviewed', 'ai_charge', p_id, audit.diff(v_before,
    jsonb_build_object('confirmation', x.confirmation, 'confirmation_note', x.confirmation_note, 'order_id', x.order_id)));
  return finance.ai_charge_json(x);
end $$;

create or replace function api.ai_attribution_remove(p_ctx jsonb, p_contact uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a integrations.ai_attributions%rowtype; v_before jsonb;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'finance.manage');
  select * into a from integrations.ai_attributions where contact_id = p_contact and removed_at is null for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  v_before := jsonb_build_object('attributed', true, 'first_reason', a.first_reason, 'attributed_at', a.attributed_at, 'removed_reason', null);
  update integrations.ai_attributions set removed_at = now(), removed_by = (p_ctx->>'actor_id')::uuid, removed_reason = btrim(p->>'reason')
   where contact_id = p_contact;
  perform audit.record(p_ctx, 'ai_attribution.removed', 'contact', p_contact, audit.diff(v_before,
    jsonb_build_object('attributed', false, 'first_reason', a.first_reason, 'attributed_at', a.attributed_at, 'removed_reason', btrim(p->>'reason'))));
  return jsonb_build_object('contact_id', p_contact, 'removed', true);
end $$;

create or replace function api.webhook_set_active(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare w integrations.webhook_endpoints%rowtype;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'users.manage');
  select * into w from integrations.webhook_endpoints where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  update integrations.webhook_endpoints set active = (p->>'active')::boolean where id = p_id;
  if not (p->>'active')::boolean then
    update integrations.outbox set failed_at = now(), last_error = 'endpoint desativado'
     where endpoint_id = p_id and delivered_at is null and failed_at is null;
  end if;
  perform audit.record(p_ctx, 'webhook.active_changed', 'webhook', p_id, audit.diff(
    jsonb_build_object('name', w.name, 'active', w.active), jsonb_build_object('name', w.name, 'active', (p->>'active')::boolean)));
  return jsonb_build_object('id', p_id, 'active', (p->>'active')::boolean);
end $$;

create or replace function api.agent_client_revoke(p_ctx jsonb, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; k integrations.agent_clients%rowtype;
begin
  perform identity.require_actor(v_actor, 'users.manage');
  select * into k from integrations.agent_clients where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  update integrations.agent_clients set revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, v_actor) where id = p_id;
  if k.revoked_at is null then
    perform audit.record(p_ctx, 'agent_client.revoked', 'agent_client', p_id, audit.diff(
      jsonb_build_object('name', k.name, 'token_prefix', k.token_prefix, 'active', true),
      jsonb_build_object('name', k.name, 'token_prefix', k.token_prefix, 'active', false)));
  end if;
  return jsonb_build_object('id', p_id, 'revoked', true);
end $$;
