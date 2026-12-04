create or replace function inventory.product_json(p inventory.products, p_role text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku,
    'type', case p.tracking when 'UNIT' then 'BIKE' when 'QUANTITY' then 'ACCESSORY' end,
    'active', p.active, 'migration_pending', p.migration_pending, 'opening_state', p.inventory_opening_state,
    'archived_reason', p.archived_reason,
    'sale_price_cents', case when p.sale_price_cents is null then null else p.sale_price_cents::text end,
    'brand', p.brand, 'category', p.category, 'size', p.size, 'color', p.color,
    'measurement_unit', p.measurement_unit, 'warranty_note', p.warranty_note,
    'minimum_stock', p.minimum_stock, 'location', p.location, 'variant_description', p.variant_description,
    'primary_photo_id', p.primary_photo_id,
    'counts', inventory.counts(p),
    'inventory_version', p.inventory_version, 'version', p.version,
    'created_at', p.created_at, 'updated_at', p.updated_at)
  || case when 'inventory.cost.read' = any(identity.role_permissions(p_role)) then jsonb_build_object(
       'reference_cost_cents', case when p.reference_cost_cents is null then null else p.reference_cost_cents::text end,
       'supplier_contact_id', p.preferred_supplier_contact_id,
       'supplier_name', (select name from crm.contacts where id = p.preferred_supplier_contact_id))
     else '{}'::jsonb end
$$;

create or replace function api.product_list(p_actor uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'catalog.read');
        v_limit int := least(greatest(coalesce((p->>'limit')::int, 50), 1), 100);
        v_q text := nullif(btrim(p->>'q'), ''); v_rows jsonb; v_more boolean;
begin
  with page as (
    select * from inventory.products x
     where (case p->>'catalog_status'
       when 'ALL' then x.active or (x.migration_pending and x.archived_reason is null)
       when 'ACTIVE' then x.active
       when 'PENDING' then x.migration_pending and x.archived_reason is null
       when 'ARCHIVED' then not x.active and x.archived_reason is not null
       else coalesce((p->>'include_archived')::boolean, false) or x.active end)
       and (v_q is null or x.name ilike '%' || v_q || '%' or x.sku ilike '%' || v_q || '%' or x.brand ilike '%' || v_q || '%')
       and (p->>'type' is null or x.tracking = case p->>'type' when 'BIKE' then 'UNIT' else 'QUANTITY' end)
       and (p->>'cursor_name' is null or (x.name, x.id) > (p->>'cursor_name', (p->>'cursor_id')::uuid))
     order by x.name, x.id limit v_limit + 1)
  select coalesce(jsonb_agg(inventory.product_json(page, v_role) order by page.name, page.id), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;

create or replace function api.imported_product_open(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (p_ctx->>'actor_id')::uuid;
  x inventory.products%rowtype;
  v_qty int := (p->>'counted_quantity')::int;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  perform identity.require_actor(v_actor, 'inventory.manage');
  select * into x from inventory.products where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int or x.inventory_version <> (p->>'expected_inventory_version')::int then
    perform api.fail('VERSION_CONFLICT');
  end if;
  if not x.migration_pending or x.active or x.archived_reason is not null or x.inventory_opening_state <> 'UNKNOWN' then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('reason', 'product_not_pending'));
  end if;
  if p->>'type' not in ('BIKE', 'ACCESSORY') or v_qty not between 0 and 200 then
    perform api.fail('VALIDATION_FAILED');
  end if;

  update inventory.products set tracking = case p->>'type' when 'BIKE' then 'UNIT' else 'QUANTITY' end,
    active = true, migration_pending = false, version = version + 1, updated_at = now() where id = p_id;
  return api.stock_recount(p_ctx, jsonb_build_object('product_id', p_id, 'expected_inventory_version', x.inventory_version,
    'confirm_initial_opening', true, 'counted_quantity', v_qty, 'reason', p->>'reason'));
end $$;

revoke execute on function api.imported_product_open(jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function api.imported_product_open(jsonb, uuid, jsonb) to ninebike_api;
