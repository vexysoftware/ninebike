alter table crm.contact_roles drop constraint contact_roles_role_check;
alter table crm.contact_roles add constraint contact_roles_role_check
  check (role in ('CUSTOMER', 'SUPPLIER', 'SALESPERSON', 'CARRIER', 'OTHER'));

create table integrations.olist_contact_import (
  external_id text primary key check (external_id ~ '^[0-9]+$'),
  contact_id uuid not null unique references crm.contacts(id) on delete restrict,
  source jsonb not null,
  imported_at timestamptz not null default now()
);
alter table integrations.olist_contact_import enable row level security;
revoke all on integrations.olist_contact_import from public, anon, authenticated, ninebike_api;

create function crm.finish_olist_contact_review() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.migration_pending and new.mobile_e164 is distinct from old.mobile_e164
     and new.mobile_e164 ~ '^\+55[1-9]{2}9[0-9]{8}$' and new.owner_id is not null
     and exists (select 1 from integrations.olist_contact_import where contact_id = old.id) then
    new.migration_pending := false;
  end if;
  return new;
end $$;
create trigger finish_olist_contact_review before update of mobile_e164 on crm.contacts
for each row execute function crm.finish_olist_contact_review();
revoke execute on function crm.finish_olist_contact_review() from public, anon, authenticated, ninebike_api;
