"""Gera uma prévia ou carga do saldo inicial dos CSVs ativos do depósito geral do Olist."""
import argparse
from collections import Counter
from decimal import Decimal
import json
from pathlib import Path
import re
from runpy import run_path

products = run_path(str(Path(__file__).with_name("preview-olist-products.py")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", nargs="+", type=Path)
    parser.add_argument("--expected", required=True, type=int)
    parser.add_argument("--position", required=True, help="Data da posição exportada (AAAA-MM-DD).")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", args.position):
        parser.error("Data da posição inválida.")
    rows = products["load_products"](args.csv, "Ativo", args.expected)
    stock = Counter()
    batch = []
    for external_id, (row, _) in rows.items():
        raw = row["Estoque"].strip()
        if raw and not re.fullmatch(r"[+-]?[0-9]+(?:[,.][0-9]+)?", raw):
            parser.error("Saldo de origem fora do formato esperado.")
        amount = Decimal(raw.replace(",", ".")) if raw else None
        if row["Tipo do produto"] != "S":
            stock["agrupador_ou_tipo_especial"] += 1
        elif amount is None or amount < 0 or amount % 1 or amount > 200:
            stock["saldo_a_rever"] += 1
        elif row.get("Permitir inclusão nas vendas") != "Sim":
            stock["indisponivel_para_venda"] += 1
        else:
            name = row["Descrição"].strip()
            tracking = "BIKE" if re.match(r"^(?:bicicleta|bike|scooter|patinete)(?:\W|$)", name, re.I) else "ACCESSORY"
            batch.append({"external_id": external_id, "name": name, "sku": row[products["SKU"]].strip(),
                          "quantity": int(amount), "type": tracking})
            stock["zero" if not amount else "positivo"] += 1
    # JSON não contém dados de clientes. A tag não pode ser fechada por conteúdo do CSV.
    payload = json.dumps(batch, ensure_ascii=False).replace("$", r"\u0024")
    print(f"""
begin;
set local lock_timeout = '5s';
lock table inventory.products in share row exclusive mode;
create temporary table opening_candidates on commit drop as
select * from jsonb_to_recordset($olist${payload}$olist$::jsonb)
  as incoming(external_id text, name text, sku text, quantity int, type text);

create temporary table checked_openings on commit drop as
select b.*, p.id, p.version, p.inventory_version,
  case
    when p.id is null then 'id_sem_vinculo'
    when (p.sku <> coalesce(nullif(b.sku, ''), 'OLIST-' || b.external_id)
          and p.sku <> 'OLIST-' || b.external_id)
         or p.name is distinct from b.name then 'cadastro_divergente'
    when not p.migration_pending or p.active or p.archived_reason is not null
         or p.inventory_opening_state <> 'UNKNOWN' or p.inventory_version <> 1
         or exists (select 1 from inventory.inventory_movements m where m.product_id = p.id)
      then 'saldo_local_preservado'
    when p.tracking is not null and p.tracking <> case b.type when 'BIKE' then 'UNIT' else 'QUANTITY' end
      then 'tipo_divergente'
    else 'elegivel'
  end as status
from opening_candidates b
left join integrations.olist_catalog_import i using (external_id)
left join inventory.products p on p.id = i.product_id;

do $$
declare owner_id uuid; owner_count int; item record;
begin
  select (array_agg(p.id))[1], count(*) into owner_id, owner_count
    from identity.profiles p join identity.user_roles r on r.user_id = p.id
    where r.role = 'OWNER' and p.active;
  if owner_count <> 1 then raise exception 'Identifique o proprietário responsável pela carga.'; end if;
  for item in select * from checked_openings where status = 'elegivel' order by id loop
    perform api.imported_product_open(
      jsonb_build_object('actor_id', owner_id, 'effect_base', 'olist-opening:' || item.external_id), item.id,
      jsonb_build_object('expected_version', item.version, 'expected_inventory_version', item.inventory_version,
        'type', item.type, 'counted_quantity', item.quantity, 'reason', 'Saldo inicial do depósito geral do Olist em ${args.position}'));
    if (select (inventory.counts(p)->>'available')::int from inventory.products p where p.id = item.id)
        is distinct from item.quantity then raise exception 'Saldo inicial divergente.'; end if;
  end loop;
end $$;

select status, count(*) as produtos, count(*) filter (where quantity > 0) as com_saldo,
       sum(quantity) as unidades, count(*) filter (where p.sale_price_cents > 0 and quantity > 0) as com_preco_e_saldo
from checked_openings left join inventory.products p using (id)
group by status order by status;
""")
    print("commit;" if args.apply else "rollback;")
