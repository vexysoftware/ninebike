create or replace function sales.write_quote(p_ctx jsonb, p jsonb, p_series uuid, p_revision int, p_owner uuid, p_role text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; v_pol identity.commercial_policies; v_id uuid := gen_random_uuid();
        it jsonb; pr inventory.products; v_pos int := 0; v_sub bigint := 0; v_disc bigint := 0; v_price bigint; v_d bigint;
        v_reduction bigint := 0;
        v_freight bigint := coalesce((p->>'freight_cents')::bigint, 0); v_unit inventory.inventory_units;
begin
  v_pol := identity.current_policy();
  if v_pol.id is null then perform api.fail('CAPABILITY_UNAVAILABLE', jsonb_build_object('reason', 'commercial_policy_not_configured')); end if;
  insert into sales.quotes (id, series_id, revision, contact_id, opportunity_id, owner_id, policy_id, valid_until, state,
                            subtotal_cents, discount_cents, freight_cents, total_cents, created_by)
  values (v_id, p_series, p_revision, (p->>'contact_id')::uuid, (p->>'opportunity_id')::uuid, p_owner, v_pol.id,
          now() + make_interval(mins => v_pol.quote_validity_minutes), 'DRAFT', 0, 0, v_freight, 0, v_actor);
  for it in select * from jsonb_array_elements(p->'items') loop
    select * into pr from inventory.products where id = (it->>'product_id')::uuid;
    if not found or not pr.active then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'product_unavailable', 'index', v_pos)); end if;
    if pr.sale_price_cents is null then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'product_without_price', 'index', v_pos)); end if;
    if it->>'unit_id' is not null then
      select * into v_unit from inventory.inventory_units where id = (it->>'unit_id')::uuid;
      if not found or v_unit.product_id <> pr.id or (it->>'quantity')::int <> 1 then
        perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'unit_mismatch', 'index', v_pos));
      end if;
    end if;
    v_price := coalesce((it->>'unit_price_cents')::bigint, pr.sale_price_cents);
    if it ? 'unit_price_cents' and (v_price <= 0 or pr.sale_price_cents <= 0) then
      perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'invalid_unit_price', 'index', v_pos));
    end if;
    -- A redução de preço também consome a alçada, sem duplicar o desconto no pedido.
    v_reduction := v_reduction + greatest(pr.sale_price_cents - v_price, 0) * (it->>'quantity')::int;
    v_d := coalesce((it->>'discount_cents')::bigint, 0);
    if v_d > v_price * (it->>'quantity')::int then perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'items', 'reason', 'discount_above_price', 'index', v_pos)); end if;
    insert into sales.quote_items (quote_id, position, product_id, unit_id, quantity, unit_price_cents, discount_cents, description_snapshot)
    values (v_id, v_pos, pr.id, (it->>'unit_id')::uuid, (it->>'quantity')::int, v_price, v_d, pr.name);
    v_sub := v_sub + v_price * (it->>'quantity')::int; v_disc := v_disc + v_d; v_pos := v_pos + 1;
  end loop;
  -- Alçada: SELLER até o limite da política; ausência de limite (0) nega desconto. OWNER aprova a própria exceção.
  if p_role <> 'OWNER' and (v_disc + v_reduction)::numeric * 10000 >
      (v_sub + v_reduction)::numeric * v_pol.seller_max_discount_bps then
    perform api.fail('APPROVAL_REQUIRED', jsonb_build_object('reason', 'discount_above_seller_limit', 'limit_bps', v_pol.seller_max_discount_bps));
  end if;
  update sales.quotes set subtotal_cents = v_sub, discount_cents = v_disc, total_cents = v_sub - v_disc + v_freight where id = v_id;
  return v_id;
end $$;
