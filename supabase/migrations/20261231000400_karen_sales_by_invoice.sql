-- No Olist quase todo pedido sai como "Consumidor Final". A nota da mesma venda traz o celular de quem comprou:
-- ele liga a compra à conversa da Karen, pela mesma regra do cadastro.
create index olist_records_invoice_mobile on integrations.olist_records ((source->>'celular'), happened_on) where kind = 'INVOICE';

create function integrations.olist_purchases(p_contact uuid, p_mobile text)
returns table (external_id text, label text, sold_at timestamptz, total_cents bigint)
language sql stable security definer set search_path = '' as $$
  select h.external_id, 'Pedido ' || h.order_number, integrations.olist_sold_at(h.ordered_on), h.total_cents
    from integrations.olist_contact_import i join integrations.olist_order_history h on h.external_contact_id = i.external_id
   where i.contact_id = p_contact and h.status <> 'Cancelado'
  union all
  select r.external_id, 'NF-e ' || r.number, integrations.olist_sold_at(r.happened_on), r.amount_cents
    from integrations.olist_records r
   where r.kind = 'INVOICE' and r.source->>'celular' = p_mobile and r.status <> 'Cancelada' and r.description ~* 'venda'
$$;

-- Primeira compra depois da conversa, em até 90 dias. Pedido e nota do mesmo dia são a mesma compra: vale o pedido.
create or replace function integrations.karen_olist_sales() returns table (external_id text, order_number text, contact_id uuid, customer_name text,
  sold_at timestamptz, total_cents bigint, kind text, occurred_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select distinct on (b.external_id) b.external_id, b.label, c.id, c.name, b.sold_at, b.total_cents, s.kind, s.occurred_at
    from integrations.whatsapp_lead_signals s
    join crm.contacts c on c.mobile_e164 = s.mobile_e164 and c.merged_into_id is null
     and exists (select 1 from crm.contact_roles r where r.contact_id = c.id and r.role = 'CUSTOMER' and r.active)
     and not exists (select 1 from crm.contacts y where y.mobile_e164 = c.mobile_e164 and y.merged_into_id is null and y.id <> c.id)
    cross join lateral (select p.* from integrations.olist_purchases(c.id, s.mobile_e164) p where p.sold_at >= s.occurred_at
       order by p.sold_at, p.label desc, p.external_id limit 1) b
   where s.kind <> 'WORKSHOP' and b.sold_at < s.occurred_at + interval '90 days'
     and not exists (select 1 from sales.orders o where o.contact_id = c.id and o.commercial_state <> 'CANCELLED'
       and o.confirmed_at >= s.occurred_at and o.confirmed_at < b.sold_at)
   order by b.external_id, s.occurred_at desc
$$;

create or replace function integrations.order_from_karen(o sales.orders) returns boolean
language sql stable security definer set search_path = '' as $$
  select o.commercial_state <> 'CANCELLED'
    and exists (select 1 from crm.contacts c join crm.contact_roles r on r.contact_id = c.id and r.role = 'CUSTOMER' and r.active
      where c.id = o.contact_id and c.merged_into_id is null and c.mobile_e164 = o.customer_snapshot->>'mobile'
        and not exists (select 1 from crm.contacts y where y.mobile_e164 = c.mobile_e164 and y.merged_into_id is null and y.id <> c.id))
    and exists (select 1 from integrations.whatsapp_lead_signals s
      where s.mobile_e164 = o.customer_snapshot->>'mobile' and s.kind <> 'WORKSHOP'
        and s.occurred_at <= o.confirmed_at and s.occurred_at > o.confirmed_at - interval '90 days'
        and not exists (select 1 from sales.orders e where e.contact_id = o.contact_id and e.commercial_state <> 'CANCELLED'
          and e.confirmed_at >= s.occurred_at and (e.confirmed_at, e.id) < (o.confirmed_at, o.id))
        and not exists (select 1 from integrations.olist_purchases(o.contact_id, s.mobile_e164) b
          where b.sold_at >= s.occurred_at and b.sold_at < o.confirmed_at))
$$;

revoke all on function integrations.olist_purchases(uuid, text) from public, anon, authenticated, ninebike_api;
