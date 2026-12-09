-- Define uma regra inicial do sistema e preserva as revisões já aprovadas.
alter table identity.commercial_policies alter column approved_by drop not null;
insert into identity.commercial_policies (revision, reservation_minutes, quote_validity_minutes, seller_max_discount_bps)
values (1, 2880, 10080, 0)
on conflict (revision) do nothing;
