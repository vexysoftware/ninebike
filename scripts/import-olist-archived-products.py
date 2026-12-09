"""Prepara a carga dos produtos inativos do Olist para a aba Arquivados."""
import argparse
from collections import Counter
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
from pathlib import Path
import re
from runpy import run_path


products = run_path(str(Path(__file__).with_name("preview-olist-products.py")))


def decimal(value):
    value = value.strip()
    if not value:
        return None
    if re.fullmatch(r"[+-]?(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+),[0-9]+", value):
        value = value.replace(".", "").replace(",", ".")
    if not re.fullmatch(r"[+-]?[0-9]+(?:\.[0-9]+)?", value):
        raise ValueError("Valor de produto inválido.")
    return Decimal(value)


def cents(value):
    result = decimal(value)
    if result is None or result <= 0:
        return None
    amount = result * 100
    if amount % 1 or amount > 9223372036854775807:
        raise ValueError("Preço ou custo fora do formato em centavos.")
    return int(amount)


def generate(inactive_files, active_files, expected_inactive, expected_active, apply):
    inactive = products["load_products"](inactive_files, "Inativo", expected_inactive)
    active = products["load_products"](active_files, "Ativo", expected_active)
    if inactive.keys() & active.keys():
        raise ValueError("Há IDs de origem presentes nos lotes ativo e inativo.")
    sku_field = products["SKU"]
    codes = Counter(row[sku_field].strip().casefold() for row, _ in (active | inactive).values())
    checksums = {p.name: sha256(p.read_bytes()).hexdigest() for p in inactive_files}
    if len(checksums) != len(inactive_files):
        raise ValueError("Os nomes dos arquivos de origem precisam ser distintos.")
    batch = []
    for external_id, (row, location) in inactive.items():
        source_file, line = location.rsplit(", linha ", 1)
        name, code = row["Descrição"].strip(), row[sku_field].strip()
        if len(name) > 200 or len(external_id) > 54:
            raise ValueError(f"{location}: identificador ou descrição excede o limite.")
        minimum = decimal(row.get("Estoque mínimo", ""))
        unit = row.get("Unidade", "").strip().upper()
        batch.append(dict(external_id=external_id, source_file=source_file, source_row=int(line),
                          source_sha256=checksums[source_file], source_payload=row, name=name,
                          sku=code if 0 < len(code) <= 60 and codes[code.casefold()] == 1
                          and not code.upper().startswith("OLIST-") else None,
                          sale_price_cents=cents(row.get("Preço", "")),
                          reference_cost_cents=cents(row.get("Preço de custo", "")),
                          brand=row.get("Marca", "").strip() or None,
                          category=row.get("Categoria", "").strip() or None,
                          measurement_unit=unit if unit in {"UN", "PC", "SACO"} else None,
                          minimum_stock=int(minimum) if minimum and 0 < minimum <= 2147483647 and not minimum % 1 else None,
                          variant_description=row[products["DETAILS"]].strip() or None))
    payload = json.dumps(batch, ensure_ascii=False, allow_nan=False).replace("$", r"\u0024")
    return f"""
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table integrations.olist_catalog_import, inventory.products in share row exclusive mode;
do $$
declare
  batch jsonb := $batch${payload}$batch$::jsonb;
  created_count int;
  archived_count int;
  movement_count int;
begin
  execute 'create temporary table olist_archived_input on commit drop as
select * from jsonb_to_recordset($1) as f(
  external_id text, source_file text, source_row int, source_sha256 text, source_payload jsonb, name text, sku text,
  sale_price_cents bigint, reference_cost_cents bigint, brand text, category text, measurement_unit text,
  minimum_stock int, variant_description text
)' using batch;
  if exists (
    select 1 from pg_temp.olist_archived_input b join integrations.olist_catalog_import i using(external_id)
    where i.product_id is null or i.source_payload is distinct from b.source_payload
  ) then raise exception 'ID do Olist já registrado com conteúdo ou vínculo diferente'; end if;
with candidates as (
  select b.*, gen_random_uuid() as product_id,
    case when b.sku is not null and not exists (select 1 from inventory.products p where lower(p.sku)=lower(b.sku))
      then b.sku else 'OLIST-'||b.external_id end as internal_sku
  from pg_temp.olist_archived_input b
  where not exists (select 1 from integrations.olist_catalog_import i where i.external_id=b.external_id)
), created as (
  insert into inventory.products (id, name, sku, tracking, active, migration_pending, archived_reason,
      sale_price_cents, reference_cost_cents, brand, category, measurement_unit, minimum_stock, variant_description)
  select product_id, name, internal_sku, null, false, true, 'Inativo no catálogo de origem',
      sale_price_cents, reference_cost_cents, brand, category, measurement_unit, minimum_stock, variant_description
  from candidates
  returning id
), linked as (
  insert into integrations.olist_catalog_import (external_id, source_file, source_row, source_sha256, source_payload, product_id)
  select b.external_id, b.source_file, b.source_row, b.source_sha256, b.source_payload, b.product_id
  from candidates b join created c on c.id=b.product_id
  returning product_id
), recorded as (
  insert into audit.audit_events (actor_kind, action, resource_type, decision, before_after)
  select 'SYSTEM', 'catalog.olist_archived_imported', 'product_catalog', 'ALLOW', jsonb_build_object('created',count(*))
  from linked having count(*)>0
  returning id
)
select count(*) into created_count from linked;
select
       count(*) filter (where not p.active and p.archived_reason is not null) as arquivados,
       count(*) filter (where exists (select 1 from inventory.inventory_movements m where m.product_id=p.id)) as com_movimentos
into archived_count, movement_count
from pg_temp.olist_archived_input b join integrations.olist_catalog_import i using(external_id)
join inventory.products p on p.id=i.product_id;
if archived_count <> jsonb_array_length(batch) or movement_count <> 0 then
  raise exception 'Contagem de produtos arquivados ou de movimentos divergente';
end if;
perform set_config('ninebike.archived_preview', jsonb_build_object('criados', created_count,
  'arquivados', archived_count, 'com_movimentos', movement_count)::text, true);
end $$;
select current_setting('ninebike.archived_preview')::jsonb as resultado;
{"commit" if apply else "rollback"};
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inativos", nargs="+", type=Path)
    parser.add_argument("--ativos", required=True, nargs="+", type=Path)
    parser.add_argument("--total-inativos", required=True, type=int)
    parser.add_argument("--total-ativos", required=True, type=int)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        print(generate(args.inativos, args.ativos, args.total_inativos, args.total_ativos, args.apply))
    except (OSError, ValueError, InvalidOperation) as error:
        parser.exit(1, f"{error}\n")
