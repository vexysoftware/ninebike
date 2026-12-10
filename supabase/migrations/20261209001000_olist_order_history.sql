create table integrations.olist_order_history (
  external_id text primary key check (external_id ~ '^[0-9]+$'),
  order_number text not null check (order_number ~ '^[0-9]+$'),
  ordered_on date not null,
  status text not null check (btrim(status) <> ''),
  external_contact_id text check (external_contact_id is null or external_contact_id ~ '^[0-9]+$'),
  customer_name text not null,
  total_cents bigint not null check (total_cents >= 0),
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  source jsonb not null,
  imported_at timestamptz not null default now()
);
create index olist_order_history_date on integrations.olist_order_history (ordered_on desc, external_id desc);
create index olist_order_history_number on integrations.olist_order_history (order_number);
alter table integrations.olist_order_history enable row level security;
revoke all on integrations.olist_order_history from public, anon, authenticated, ninebike_api;

create function api.olist_order_history_list(p_actor uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  query text := nullif(btrim(p->>'q'), '');
  page_size int := least(100, greatest(1, coalesce((p->>'limit')::int, 50)));
  results jsonb;
  more boolean;
begin
  perform identity.require_actor(p_actor, 'crm.read');
  with page as (
    select h.external_id, h.order_number, h.ordered_on, h.status, h.customer_name,
           h.total_cents::text, i.contact_id, h.items
      from integrations.olist_order_history h
      left join integrations.olist_contact_import i on i.external_id = h.external_contact_id
     where (query is null or h.order_number = query or strpos(lower(h.customer_name), lower(query)) > 0)
       and (p->>'before_date' is null or (h.ordered_on, h.external_id)
          < ((p->>'before_date')::date, p->>'before_id'))
     order by h.ordered_on desc, h.external_id desc limit page_size + 1
  )
  select coalesce(jsonb_agg(to_jsonb(page) order by ordered_on desc, external_id desc), '[]'::jsonb),
         count(*) > page_size into results, more from page;
  if more then results := results - page_size; end if;
  return jsonb_build_object('data', results, 'has_more', more);
end $$;

revoke all on function api.olist_order_history_list(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.olist_order_history_list(uuid, jsonb) to ninebike_api;
