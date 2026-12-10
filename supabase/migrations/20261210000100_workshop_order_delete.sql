-- Apagar ordem de serviço: exclusão lógica auditada, só para ordens sem efeito operacional.
-- Elegível: orçamento, aberta ou cancelada, criada no Ninebike (não importada do Olist).
-- Preservadas: em andamento ou finalizada (trabalho feito), e as importadas do Olist (histórico).
-- Quem apaga: proprietário ou gerente; o vendedor só a ordem que ele mesmo criou.
alter table crm.workshop_orders add column deleted_at timestamptz,
  add column deleted_by uuid references identity.profiles(id),
  add column deleted_reason text check (length(deleted_reason) <= 300);

-- Ordem apagada não muda mais (edição e troca de situação passam por aqui).
create or replace function crm.workshop_order_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.deleted_at is not null then perform api.fail('NOT_FOUND'); end if;
  return new;
end $$;
create trigger workshop_order_frozen before update on crm.workshop_orders
  for each row execute function crm.workshop_order_frozen();

-- Motivo pelo qual a ordem não pode ser apagada (null = pode). Usa o perfil real: require_actor
-- devolve o escopo de operação (vendedor opera como gerência), mas apagar a ordem de outra pessoa
-- continua restrito a proprietário e gerente.
create or replace function crm.workshop_delete_block(o crm.workshop_orders, p_actor uuid, p_role text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when o.olist_id is not null then 'imported_history'
    when o.state = 'COMPLETED' then 'completed'
    when o.state = 'IN_PROGRESS' then 'in_progress'
    when (select r.role from identity.user_roles r where r.user_id = p_actor) not in ('OWNER', 'MANAGER')
         and o.created_by <> p_actor then 'not_creator'
  end
$$;

create or replace function api.workshop_order_delete(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (p_ctx->>'actor_id')::uuid;
  v_role text := identity.require_actor(actor, 'crm.write');
  v_order crm.workshop_orders%rowtype; v_block text;
begin
  select * into v_order from crm.workshop_orders where id = p_id and deleted_at is null for update;
  if not found or not crm.can_see_contact(actor, v_role, v_order.contact_id) then perform api.fail('NOT_FOUND'); end if;
  if v_order.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  v_block := crm.workshop_delete_block(v_order, actor, v_role);
  if v_block = 'not_creator' then perform api.fail('PERMISSION_DENIED', jsonb_build_object('reason', 'workshop_delete_not_creator')); end if;
  if v_block is not null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'workshop_delete_' || v_block)); end if;
  update crm.workshop_orders set deleted_at = now(), deleted_by = actor, deleted_reason = nullif(btrim(p->>'reason'), ''),
    version = version + 1, updated_at = now() where id = p_id;
  perform audit.record(p_ctx, 'workshop.deleted', 'workshop_order', p_id, audit.diff(
    jsonb_build_object('number', v_order.number, 'state', v_order.state, 'deleted', false),
    jsonb_build_object('number', v_order.number, 'state', v_order.state, 'deleted', true, 'reason', nullif(btrim(p->>'reason'), ''))));
  return jsonb_build_object('id', p_id, 'deleted', true);
end $$;

-- Leitura sem as apagadas; a ficha informa se pode ser apagada e por quê.
create or replace function api.workshop_order_get(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); v_result jsonb;
begin
  select crm.workshop_order_json(o, c.name) || jsonb_build_object('delete_block', crm.workshop_delete_block(o, p_actor, v_role))
    into v_result
    from crm.workshop_orders o join crm.contacts c on c.id = o.contact_id
    where o.id = p_id and o.deleted_at is null and crm.can_see_contact(p_actor, v_role, c.id);
  if not found then perform api.fail('NOT_FOUND'); end if;
  return v_result;
end $$;

create or replace function api.workshop_order_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_role text := identity.require_actor(p_actor, 'crm.read');
  v_limit int := least(greatest(coalesce((p->>'limit')::int, 40), 1), 100);
  v_query text := nullif(lower(btrim(p->>'q')), '');
  v_data jsonb; v_more boolean;
begin
  with page as (
    select o, o.number, c.name
    from crm.workshop_orders o join crm.contacts c on c.id = o.contact_id
    where o.deleted_at is null and crm.can_see_contact(p_actor, v_role, c.id)
      and (p->>'state' is null or o.state = p->>'state')
      and (p->>'contact_id' is null or o.contact_id = (p->>'contact_id')::uuid)
      and (p->>'before' is null or o.number < (p->>'before')::int)
      and (v_query is null or o.number::text = ltrim(v_query, '#')
        or o.olist_number::text = ltrim(v_query, '#')
        or strpos(lower(c.name), v_query) > 0 or strpos(lower(o.equipment), v_query) > 0
        or strpos(lower(o.serial_number), v_query) > 0)
    order by o.number desc limit v_limit + 1
  )
  select coalesce(jsonb_agg(crm.workshop_order_json(o, name) order by number desc), '[]'::jsonb), count(*) > v_limit
    into v_data, v_more from page;
  if v_more then v_data := v_data - (jsonb_array_length(v_data) - 1); end if;
  return jsonb_build_object('data', v_data, 'has_more', v_more);
end $$;

revoke all on function crm.workshop_delete_block(crm.workshop_orders, uuid, text) from public;
revoke execute on function api.workshop_order_delete(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.workshop_order_delete(jsonb, uuid, jsonb), api.workshop_order_get(uuid, uuid),
  api.workshop_order_list(uuid, jsonb) to ninebike_api;
