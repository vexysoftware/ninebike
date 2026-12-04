-- Lançar despesas e registrar baixas é operação de loja. Cancelamentos e estornos usam finance.manage.

create or replace function identity.role_permissions(p_role text)
returns text[] language sql immutable as $$
  select case p_role
    when 'SELLER' then array['crm.read','crm.write','catalog.read','inventory.read']
    when 'MANAGER' then array['crm.read','crm.write','pipeline.manage','suppliers.read','suppliers.write',
      'catalog.read','catalog.manage','inventory.read','inventory.manage','inventory.cost.read','finance.read','finance.operate']
    when 'OWNER' then array['crm.read','crm.write','crm.manage','pipeline.manage','suppliers.read','suppliers.write',
      'catalog.read','catalog.manage','inventory.read','inventory.manage','inventory.cost.read',
      'users.manage','audit.read','finance.read','finance.operate','finance.manage']
    else array[]::text[] end
$$;

create or replace function api.expense_create(p_ctx jsonb, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (p_ctx->>'actor_id')::uuid; e finance.expenses%rowtype; i int; v_n int := coalesce((p->>'installments')::int, 1);
        v_ids jsonb := '[]'::jsonb; v_part bigint; v_total bigint := (p->>'amount_cents')::bigint;
begin
  perform identity.require_actor(v_actor, 'finance.operate');
  if not exists (select 1 from finance.expense_categories where id = (p->>'category_id')::uuid and active) then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'category_id', 'reason', 'unknown'));
  end if;
  if p->>'supplier_contact_id' is not null and not exists (select 1 from crm.contact_roles where contact_id = (p->>'supplier_contact_id')::uuid and role = 'SUPPLIER') then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'supplier_contact_id', 'reason', 'not_a_supplier'));
  end if;
  -- Parcelas mensais: o resto dos centavos vai para a primeira; competência e vencimento avançam um mês cada.
  for i in 0 .. v_n - 1 loop
    v_part := v_total / v_n + case when i = 0 then v_total % v_n else 0 end;
    insert into finance.expenses (description, category_id, supplier_contact_id, amount_cents, competence_month, due_date, note, created_by)
    values (btrim(p->>'description') || case when v_n > 1 then format(' (%s/%s)', i + 1, v_n) else '' end,
            (p->>'category_id')::uuid, (p->>'supplier_contact_id')::uuid, v_part,
            (date_trunc('month', (p->>'competence_month')::date) + make_interval(months => i))::date,
            ((p->>'due_date')::date + make_interval(months => i))::date, nullif(btrim(p->>'note'), ''), v_actor)
    returning * into e;
    v_ids := v_ids || to_jsonb(e.id);
    perform audit.record(p_ctx, 'expense.created', 'expense', e.id, jsonb_build_object('amount_cents', v_part::text));
  end loop;
  return jsonb_build_object('ids', v_ids);
end $$;

create or replace function api.expense_pay(p_ctx jsonb, p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e finance.expenses%rowtype; v_paid bigint; v_id uuid;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'finance.operate');
  select * into e from finance.expenses where id = p_id for update;
  if not found then perform api.fail('NOT_FOUND'); end if;
  if e.state <> 'OPEN' or e.version <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  select coalesce(sum(amount_cents), 0) into v_paid from finance.expense_payments where expense_id = p_id and reversed_at is null;
  if v_paid + (p->>'amount_cents')::bigint > e.amount_cents then
    perform api.fail('VALIDATION_FAILED', jsonb_build_object('field', 'amount_cents', 'reason', 'exceeds_open_amount'));
  end if;
  insert into finance.expense_payments (expense_id, amount_cents, paid_on, method, note, created_by)
  values (p_id, (p->>'amount_cents')::bigint, (p->>'paid_on')::date, p->>'method', nullif(btrim(p->>'note'), ''), (p_ctx->>'actor_id')::uuid)
  returning id into v_id;
  update finance.expenses set version = version + 1 where id = p_id;
  perform audit.record(p_ctx, 'expense.paid', 'expense', p_id, jsonb_build_object('payment_id', v_id, 'amount_cents', p->>'amount_cents'));
  return jsonb_build_object('payment_id', v_id, 'version', e.version + 1);
end $$;
