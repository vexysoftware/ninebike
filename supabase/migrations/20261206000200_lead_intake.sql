create or replace function api.lead_create(p_ctx jsonb, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_contact_id uuid := (p->>'contact_id')::uuid;
  v_contact jsonb;
  v_opp jsonb;
  v_opp_id uuid;
  v_due text := p->>'next_contact_at';
  v_note text := p->>'note';
begin
  if p->>'interest_product_id' is not null and not exists (
    select 1 from inventory.products where id = (p->>'interest_product_id')::uuid
  ) then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'interest_product_id', 'reason', 'not_found')); end if;
  if v_contact_id is null then
    v_contact := api.contact_create(p_ctx, p->'contact');
    if jsonb_array_length(v_contact->'possible_duplicates') > 0 then
      perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'contact', 'reason', 'lead_existing_contact'));
    end if;
    v_contact_id := (v_contact->>'id')::uuid;
  end if;
  v_opp := api.opportunity_create(p_ctx, p || jsonb_build_object('contact_id', v_contact_id));
  v_opp_id := (v_opp->>'id')::uuid;
  if v_note is not null then
    perform api.activity_create(p_ctx, v_opp_id, jsonb_build_object('kind', 'NOTE', 'body', v_note));
  end if;
  if v_due is not null then
    perform api.activity_create(p_ctx, v_opp_id, jsonb_build_object('kind', 'TASK', 'body', 'Retornar ao cliente', 'due_at', v_due));
  end if;
  return v_opp || jsonb_build_object('contact_id', v_contact_id);
end $$;

revoke all on function api.lead_create(jsonb, jsonb) from public, anon, authenticated;
grant execute on function api.lead_create(jsonb, jsonb) to ninebike_api;

create or replace function api.opportunity_update(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_role text := identity.require_actor(v_actor, 'crm.write');
        o crm.opportunities%rowtype;
begin
  select * into o from crm.opportunities where id = p_id for update;
  if not found or not crm.can_see_opportunity(v_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  if o.version <> (p->>'expected_version')::int then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('current_version', o.version));
  end if;
  if p ? 'owner_id' and v_role <> 'OWNER' then
    perform api.fail('PERMISSION_DENIED', jsonb_build_object('permission', 'crm.manage'));
  end if;
  if p->>'interest_product_id' is not null and not exists (
    select 1 from inventory.products where id = (p->>'interest_product_id')::uuid
  ) then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'interest_product_id', 'reason', 'not_found')); end if;
  if p ? 'source' and o.source not in ('manual', 'store', 'phone', 'whatsapp_manual', 'instagram', 'referral', 'other') then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'source', 'reason', 'source_recorded_by_integration'));
  end if;
  update crm.opportunities set
    source = coalesce(p->>'source', source),
    title = case when p ? 'title' then btrim(p->>'title') else title end,
    owner_id = case when p ? 'owner_id' then (p->>'owner_id')::uuid else owner_id end,
    interest_product_id = case when p ? 'interest_product_id' then (p->>'interest_product_id')::uuid else interest_product_id end,
    expected_value_cents = case when p ? 'expected_value_cents' then (p->>'expected_value_cents')::bigint else expected_value_cents end,
    expected_purchase_date = case when p ? 'expected_purchase_date' then (p->>'expected_purchase_date')::date else expected_purchase_date end,
    next_contact_at = case when p ? 'next_contact_at' then (p->>'next_contact_at')::timestamptz else next_contact_at end,
    tags = case when p ? 'tags' then coalesce((select array_agg(t) from jsonb_array_elements_text(p->'tags') t), '{}') else tags end,
    version = version + 1, updated_at = now()
  where id = p_id;
  perform audit.record(p_ctx, 'opportunity.updated', 'opportunity', p_id,
    jsonb_build_object('fields', (select jsonb_agg(k) from jsonb_object_keys(p - 'expected_version') k)));
  return jsonb_build_object('id', p_id, 'version', o.version + 1);
end $$;

create or replace function api.opportunity_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o crm.opportunities%rowtype;
begin
  select * into o from crm.opportunities where id = p_id;
  if not found or not crm.can_see_opportunity(p_actor, v_role, p_id) then perform api.fail('NOT_FOUND'); end if;
  return crm.opportunity_json(o) || jsonb_build_object(
    'interest_product_name', (select name from inventory.products where id = o.interest_product_id),
    'stage', (select jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind) from crm.pipeline_stages s where s.id = o.stage_id),
    'activities', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'body', a.body,
        'due_at', a.due_at, 'completed_at', a.completed_at, 'author_name', pr.name, 'created_at', a.created_at)
        order by a.created_at desc)
      from crm.activities a join identity.profiles pr on pr.id = a.author_id where a.opportunity_id = p_id), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'occurred_at', e.occurred_at,
        'actor_name', pr.name, 'details', e.before_after) order by e.occurred_at desc)
      from audit.audit_events e left join identity.profiles pr on pr.id = e.actor_id
     where e.resource_type = 'opportunity' and e.resource_id = p_id), '[]'::jsonb));
end $$;
