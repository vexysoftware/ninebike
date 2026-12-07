alter table inventory.products
  add column technical_details jsonb not null default '{}'::jsonb
  check (jsonb_typeof(technical_details) = 'object');

-- A carga legada é opcional e guarda números como células numéricas da planilha.
do $$
begin
  if to_regclass('integrations.olist_catalog_import') is null then return; end if;
  with details as (
    select i.product_id, jsonb_object_agg(f.field, f.val) as data
      from integrations.olist_catalog_import i
      cross join lateral (
        select 'gtin' as field, to_jsonb(btrim(i.source_payload->>'GTIN/EAN')) as val
          where btrim(i.source_payload->>'GTIN/EAN') ~ '^([0-9]{8}|[0-9]{12,14})$'
        union all
        select m.field, to_jsonb(value.amount)
          from (values ('net_weight_kg', 'Peso líquido (Kg)'), ('gross_weight_kg', 'Peso bruto (Kg)'),
                       ('package_width_cm', 'Largura embalagem'), ('package_height_cm', 'Altura embalagem'),
                       ('package_length_cm', 'Comprimento embalagem'), ('package_diameter_cm', 'Diâmetro embalagem')) m(field, header)
          cross join lateral (select case when jsonb_typeof(i.source_payload->m.header) = 'number'
                                     then (i.source_payload->>m.header)::numeric end as amount) value
          where value.amount between 0.001 and 99999.999 and value.amount = round(value.amount, 3)
      ) f
      where i.product_id is not null
      group by i.product_id
  )
  update inventory.products p
     set technical_details = d.data
    from details d where d.product_id = p.id;
end $$;

create or replace function api.product_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'catalog.read'); x inventory.products%rowtype;
        v_cost boolean;
begin
  select * into x from inventory.products where id = p_id;
  if not found then perform api.fail('NOT_FOUND'); end if;
  v_cost := 'inventory.cost.read' = any(identity.role_permissions(v_role));
  return inventory.product_json(x, v_role) || jsonb_build_object(
    'technical_details', x.technical_details,
    'photos', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'position', f.position, 'caption', f.caption)
                 order by f.position, f.created_at) from integrations.files f where f.product_id = p_id and f.state = 'READY'), '[]'::jsonb),
    'units', case when x.tracking = 'UNIT' then coalesce((select jsonb_agg(jsonb_build_object(
                 'id', u.id, 'internal_code', u.internal_code, 'serial_number', u.serial_normalized,
                 'chassis_number', u.chassis_normalized, 'state', u.state, 'version', u.version, 'created_at', u.created_at)
                 || case when v_cost then jsonb_build_object('acquisition_cost_cents', u.acquisition_cost_cents::text,
                         'supplier_contact_id', u.supplier_contact_id) else '{}'::jsonb end
                 order by u.created_at, u.internal_code)
               from inventory.inventory_units u where u.product_id = p_id and u.state not in ('DELIVERED', 'WRITTEN_OFF')), '[]'::jsonb)
             else null end,
    'movements', case when 'inventory.manage' = any(identity.role_permissions(v_role)) then coalesce((select jsonb_agg(
                 jsonb_build_object('id', m.id, 'kind', m.kind, 'quantity_delta', m.quantity_delta, 'quantity', m.quantity,
                   'unit_code', u.internal_code, 'reason', m.reason, 'actor_name', pr.name, 'created_at', m.created_at,
                   'cost_snapshot_cents', m.cost_snapshot_cents::text, 'purchase_document_reference', m.purchase_document_reference)
                 order by m.created_at desc, m.id)
               from (select * from inventory.inventory_movements where product_id = p_id order by created_at desc limit 200) m
               left join inventory.inventory_units u on u.id = m.unit_id
               join identity.profiles pr on pr.id = m.actor_id), '[]'::jsonb) else null end);
end $$;

create or replace function api.product_create(p_ctx jsonb, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_qty int := coalesce((p->>'initial_quantity')::int, 0);
        x inventory.products%rowtype;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  if v_qty > 0 then perform identity.require_actor(v_actor, 'inventory.manage'); end if;
  perform inventory.check_supplier((p->>'supplier_contact_id')::uuid);
  begin
    insert into inventory.products (name, sku, tracking, inventory_opening_state, sale_price_cents, reference_cost_cents,
      brand, category, size, color, measurement_unit, warranty_note, preferred_supplier_contact_id, minimum_stock, location,
      variant_description, technical_details)
    values (btrim(p->>'name'), coalesce(nullif(btrim(p->>'sku'), ''), 'NB-' || lpad(nextval('inventory.sku_seq')::text, 5, '0')),
      p->>'tracking', 'CONFIRMED', (p->>'sale_price_cents')::bigint, (p->>'acquisition_cost_cents')::bigint,
      p->>'brand', p->>'category', p->>'size', p->>'color', p->>'measurement_unit', p->>'warranty_note',
      (p->>'supplier_contact_id')::uuid, (p->>'minimum_stock')::int, p->>'location', p->>'variant_description',
      jsonb_strip_nulls(coalesce(p->'technical_details', '{}'::jsonb)))
    returning * into x;
  exception when unique_violation then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'sku', 'reason', 'duplicate'));
  end;
  if x.tracking = 'QUANTITY' then insert into inventory.quantity_balances (product_id) values (x.id); end if;
  perform inventory.receive(p_ctx, x, v_qty, 'RECEIPT', 'Quantidade inicial do cadastro', p->'initial_units',
                            (p->>'acquisition_cost_cents')::bigint, (p->>'supplier_contact_id')::uuid, null);
  perform audit.record(p_ctx, 'product.created', 'product', x.id, jsonb_build_object('initial_quantity', v_qty));
  return jsonb_build_object('id', x.id, 'version', x.version, 'sku', x.sku);
end $$;

create or replace function api.product_update(p_ctx jsonb, p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; x inventory.products%rowtype;
begin
  perform identity.require_actor(v_actor, 'catalog.manage');
  select * into x from inventory.products where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if x.version <> (p->>'expected_version')::int then
    perform api.fail('VERSION_CONFLICT', jsonb_build_object('current_version', x.version));
  end if;
  if p ? 'tracking' and x.tracking is not null and p->>'tracking' is distinct from x.tracking then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'type', 'reason', 'immutable_after_set'));
  end if;
  if p ? 'supplier_contact_id' then perform inventory.check_supplier((p->>'supplier_contact_id')::uuid); end if;
  if p->>'photo_attachment_id' is not null and not exists (select 1 from integrations.files
       where id = (p->>'photo_attachment_id')::uuid and product_id = p_id and state = 'READY') then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'photo_attachment_id', 'reason', 'not_ready'));
  end if;
  begin
    update inventory.products set
      name = case when p ? 'name' then btrim(p->>'name') else name end,
      sku = case when p ? 'sku' then coalesce(nullif(btrim(p->>'sku'), ''), sku) else sku end,
      tracking = case when p ? 'tracking' then p->>'tracking' else tracking end,
      sale_price_cents = case when p ? 'sale_price_cents' then (p->>'sale_price_cents')::bigint else sale_price_cents end,
      reference_cost_cents = case when p ? 'reference_cost_cents' then (p->>'reference_cost_cents')::bigint else reference_cost_cents end,
      primary_photo_id = case when p ? 'photo_attachment_id' then (p->>'photo_attachment_id')::uuid else primary_photo_id end,
      brand = case when p ? 'brand' then p->>'brand' else brand end,
      category = case when p ? 'category' then p->>'category' else category end,
      size = case when p ? 'size' then p->>'size' else size end,
      color = case when p ? 'color' then p->>'color' else color end,
      measurement_unit = case when p ? 'measurement_unit' then p->>'measurement_unit' else measurement_unit end,
      warranty_note = case when p ? 'warranty_note' then p->>'warranty_note' else warranty_note end,
      preferred_supplier_contact_id = case when p ? 'supplier_contact_id' then (p->>'supplier_contact_id')::uuid else preferred_supplier_contact_id end,
      minimum_stock = case when p ? 'minimum_stock' then (p->>'minimum_stock')::int else minimum_stock end,
      location = case when p ? 'location' then p->>'location' else location end,
      variant_description = case when p ? 'variant_description' then p->>'variant_description' else variant_description end,
      technical_details = jsonb_strip_nulls(technical_details || coalesce(p->'technical_details', '{}'::jsonb)),
      version = version + 1, updated_at = now()
    where id = p_id;
  exception when unique_violation then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'sku', 'reason', 'duplicate'));
  end;
  perform audit.record(p_ctx, 'product.updated', 'product', p_id,
    jsonb_build_object('fields', (select jsonb_agg(k) from jsonb_object_keys(p - 'expected_version') k)));
  return jsonb_build_object('id', p_id, 'version', x.version + 1);
end $$;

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
       and (v_q is null or x.name ilike '%' || v_q || '%' or x.sku ilike '%' || v_q || '%' or x.brand ilike '%' || v_q || '%'
         or x.technical_details->>'gtin' = v_q)
       and (p->>'type' is null or x.tracking = case p->>'type' when 'BIKE' then 'UNIT' else 'QUANTITY' end)
       and (p->>'cursor_name' is null or (x.name, x.id) > (p->>'cursor_name', (p->>'cursor_id')::uuid))
     order by x.name, x.id limit v_limit + 1)
  select coalesce(jsonb_agg(inventory.product_json(page, v_role) order by page.name, page.id), '[]'::jsonb), count(*) > v_limit
    into v_rows, v_more from page;
  if v_more then v_rows := v_rows - (jsonb_array_length(v_rows) - 1); end if;
  return jsonb_build_object('data', v_rows, 'has_more', v_more);
end $$;
