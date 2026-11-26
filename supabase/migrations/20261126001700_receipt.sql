-- Cupom da venda (não fiscal) para impressora térmica e dados da loja que aparecem nele.
create table identity.store_profile (
  id boolean primary key default true check (id),
  trade_name text not null default 'Ninebike' check (length(trade_name) between 1 and 80),
  document text check (length(document) <= 30),
  address_line text check (length(address_line) <= 160),
  city_line text check (length(city_line) <= 120),
  phone text check (length(phone) <= 40),
  instagram text check (length(instagram) <= 60),
  receipt_footer text check (length(receipt_footer) <= 400),
  paper_width_mm smallint not null default 80 check (paper_width_mm in (58, 80)),
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
insert into identity.store_profile (id, receipt_footer) values (true, 'Obrigado pela preferência! Revisão gratuita em 30 dias.');
alter table identity.store_profile enable row level security;

create or replace function identity.store_json() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('trade_name', s.trade_name,
    'document', coalesce(s.document, (select f.issuer->>'cnpj' from fiscal.settings f limit 1)),
    'legal_name', (select f.issuer->>'legal_name' from fiscal.settings f limit 1),
    'address_line', s.address_line, 'city_line', s.city_line, 'phone', s.phone, 'instagram', s.instagram,
    'receipt_footer', s.receipt_footer, 'paper_width_mm', s.paper_width_mm, 'version', s.version)
  from identity.store_profile s
$$;

create or replace function api.store_get(p_actor uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform identity.require_actor(p_actor);
  return identity.store_json();
end $$;

create or replace function api.store_update(p_ctx jsonb, p jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  perform identity.require_actor((p_ctx->>'actor_id')::uuid, 'users.manage');
  select version into v from identity.store_profile for update;
  if v <> (p->>'expected_version')::int then perform api.fail('VERSION_CONFLICT'); end if;
  update identity.store_profile set trade_name = btrim(p->>'trade_name'), document = nullif(btrim(p->>'document'), ''),
    address_line = nullif(btrim(p->>'address_line'), ''), city_line = nullif(btrim(p->>'city_line'), ''),
    phone = nullif(btrim(p->>'phone'), ''), instagram = nullif(btrim(p->>'instagram'), ''),
    receipt_footer = nullif(btrim(p->>'receipt_footer'), ''), paper_width_mm = (p->>'paper_width_mm')::smallint,
    version = version + 1, updated_at = now();
  perform audit.record(p_ctx, 'store.updated', 'store', null, p);
  return identity.store_json();
end $$;

-- Tudo o que o cupom precisa, num único JSON (vendedor só imprime as próprias vendas).
create or replace function api.order_receipt_print(p_actor uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_role text := identity.require_actor(p_actor, 'crm.read'); o sales.orders%rowtype; c crm.contacts%rowtype;
begin
  select * into o from sales.orders where id = p_id;
  if not found or (v_role <> 'OWNER' and o.owner_id <> p_actor) then perform api.fail('NOT_FOUND'); end if;
  select * into c from crm.contacts where id = o.contact_id;
  return jsonb_build_object('store', identity.store_json(),
    'order', jsonb_build_object('id', o.id, 'number', o.display_number, 'confirmed_at', o.confirmed_at, 'state', o.commercial_state,
      'seller', o.seller_snapshot->>'name', 'customer_name', coalesce(o.customer_snapshot->>'name', c.name), 'customer_phone', c.mobile_e164,
      'customer_cpf', c.cpf, 'fiscal_state', o.fiscal_state),
    'items', coalesce((select jsonb_agg(jsonb_build_object('description', i.description_snapshot, 'quantity', i.quantity,
        'unit_price_cents', i.unit_price_cents::text, 'discount_cents', i.discount_cents::text,
        'total_cents', (i.unit_price_cents * i.quantity - i.discount_cents)::text,
        'serial', (select coalesce(u.serial_normalized, u.internal_code) from inventory.inventory_units u where u.id = i.unit_id)) order by i.position)
      from sales.order_items i where i.order_id = o.id), '[]'::jsonb),
    'subtotal_cents', (select coalesce(sum(unit_price_cents * quantity), 0) from sales.order_items where order_id = o.id)::text,
    'discount_cents', (select coalesce(sum(discount_cents), 0) from sales.order_items where order_id = o.id)::text,
    'freight_cents', o.freight_cents::text, 'total_cents', o.total_cents::text,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', a.approved_method, 'installments', a.requested_installment_count,
        'amount_cents', a.principal_cents::text, 'due_date', a.due_date) order by a.position)
      from finance.payment_allocations a where a.order_id = o.id and a.state = 'ACTIVE'), '[]'::jsonb),
    'received_cents', (select coalesce(sum(amount_cents), 0) from finance.cash_entries where order_id = o.id and direction = 'IN' and reversed_at is null)::text);
end $$;

grant execute on function api.store_get(uuid), api.store_update(jsonb, jsonb), api.order_receipt_print(uuid, uuid) to ninebike_api;
