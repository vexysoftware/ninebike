"""Gera SQL transacional para importar ordens exportadas pelo Olist. A prévia reverte tudo."""
import argparse
from collections import defaultdict
import csv
from datetime import datetime
from decimal import Decimal
import json
from pathlib import Path
import re

COLUMNS = (
    "ID", "Número da Ordem de Serviço", "Data", "Data prevista", "Total peças", "Total serviços", "Total",
    "ID contato", "Nome do contato", "Situação", "Vendedor", "ID produto", "Descrição", "Quantidade",
    "Unidade", "Valor unitário", "Tipo", "Total item", "Desconto item", "Desconto serviço", "Desconto geral",
)
STATES = {"Em aberto": "OPEN", "Finalizada": "COMPLETED", "Cancelada": "CANCELLED",
          "Em andamento": "IN_PROGRESS", "Em orçamento": "QUOTE", "Orçada": "QUOTE"}


def date(value):
    return datetime.strptime(value, "%d/%m/%Y").date().isoformat() if value else None


def decimal(value):
    if not re.fullmatch(r"(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)(?:,[0-9]{1,2})?", value):
        raise ValueError("Número de origem fora do formato esperado.")
    return Decimal(value.replace(".", "").replace(",", "."))


def cents(value):
    return int(100 * decimal(value))


def load(path, expected):
    groups = defaultdict(list)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        header = stream.readline()
        stream.seek(0)
        rows = csv.DictReader(stream, delimiter=max((";", ","), key=header.count), strict=True)
        if tuple(rows.fieldnames or ()) != COLUMNS:
            raise ValueError("Confira as colunas da exportação de ordens do Olist.")
        for row in rows:
            if None in row or None in row.values() or not re.fullmatch(r"[0-9]+", row["ID"]):
                raise ValueError(f"Linha {rows.line_num} inválida.")
            groups[row["ID"]].append(row)
    if len(groups) != expected:
        raise ValueError(f"Encontradas {len(groups)} ordens distintas, esperadas {expected}.")

    batch = []
    for source_id, rows in groups.items():
        first = rows[0]
        if any(any(row[key] != first[key] for key in COLUMNS[:11] + ("Desconto geral",)) for row in rows):
            raise ValueError(f"Cabeçalhos incompatíveis na ordem de origem {source_id}.")
        number = int(first["Número da Ordem de Serviço"])
        contact = first["ID contato"]
        if not re.fullmatch(r"[0-9]+", contact) or number <= 0:
            raise ValueError(f"Número ou ID do cliente inválido na ordem {source_id}.")
        items = []
        for row in rows:
            quantity = decimal(row["Quantidade"])
            price = cents(row["Valor unitário"])
            if not row["Descrição"] and not quantity and not price and not cents(row["Total item"]):
                continue
            if (row["Tipo"] not in ("P", "S") or not row["Descrição"].strip()
                    or quantity % 1 or not 0 <= quantity <= 999 or quantity * price != cents(row["Total item"])
                    or cents(row["Desconto item"]) or cents(row["Desconto serviço"])):
                raise ValueError(f"Item da ordem {source_id} exige revisão de quantidade, tipo ou valor.")
            items.append({"kind": "PART" if row["Tipo"] == "P" else "LABOR", "description": row["Descrição"],
                          "quantity": int(quantity), "unit_price_cents": str(price)})
        parts, labor = (sum(item["quantity"] * int(item["unit_price_cents"]) for item in items if item["kind"] == kind)
                        for kind in ("PART", "LABOR"))
        discount, total = map(cents, (first["Desconto geral"], first["Total"]))
        if [parts, labor, parts + labor - discount] != list(map(cents, (first["Total peças"], first["Total serviços"], first["Total"]))):
            raise ValueError(f"Valores da ordem {source_id} não reconciliam.")
        batch.append(dict(source_id=source_id, source_number=number, contact_source_id=contact,
                          received_on=date(first["Data"]), due_on=date(first["Data prevista"]), state=STATES[first["Situação"]],
                          items=items, discount_cents=discount, parts_cents=parts, labor_cents=labor, total_cents=total))
    return sorted(batch, key=lambda row: row["source_number"])


if __name__ == "__main__":
    import base64

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--expected", type=int, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        batch = load(args.csv, args.expected)
    except (ValueError, OSError, KeyError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    encoded = base64.b64encode(json.dumps(batch, ensure_ascii=False).encode()).decode()
    print("""begin;
set local lock_timeout = '5s';
lock table crm.workshop_orders in share row exclusive mode;
create temporary table olist_workshop_batch (
  source_id text primary key, source_number integer not null unique, contact_source_id text not null,
  received_on date not null, due_on date, state text not null, items jsonb not null, discount_cents bigint not null,
  parts_cents bigint not null, labor_cents bigint not null, total_cents bigint not null
) on commit drop;
""")
    print(f"insert into olist_workshop_batch select * from jsonb_populate_recordset(null::olist_workshop_batch,"
          f" convert_from(decode('{encoded}', 'base64'), 'UTF8')::jsonb);")
    print("""
do $$
begin
  if (select count(*) from identity.user_roles r join identity.profiles p on p.id = r.user_id
      where r.role = 'OWNER' and p.active) <> 1 then
    raise exception 'A carga requer um proprietário responsável identificado.';
  end if;
end $$;
with created as (
  insert into crm.workshop_orders (olist_id, olist_number, contact_id, received_on, due_on,
                                   state, items, discount_cents, created_by)
  select b.source_id, b.source_number, c.id, b.received_on, b.due_on, b.state, b.items, b.discount_cents, owner.id
    from olist_workshop_batch b
    join integrations.olist_contact_import s on s.external_id = b.contact_source_id
    join crm.contacts c on c.id = s.contact_id and c.merged_into_id is null
    cross join (select p.id from identity.user_roles r join identity.profiles p on p.id = r.user_id
                where r.role = 'OWNER' and p.active) owner
   order by b.source_number
  on conflict (olist_id) do nothing
  returning id, olist_id
)
insert into audit.audit_events (actor_kind, action, resource_type, resource_id, decision, before_after)
select 'SYSTEM', 'workshop.olist_imported', 'workshop_order', id, 'ALLOW', jsonb_build_object('olist_id', olist_id)
from created;

do $$
begin
  if exists (
    select 1 from olist_workshop_batch b
    join crm.workshop_orders o on o.olist_id = b.source_id
    join integrations.olist_contact_import s on s.external_id = b.contact_source_id
    where o.contact_id <> s.contact_id or o.olist_number <> b.source_number
  ) then raise exception 'Vínculo de origem divergente.'; end if;
end $$;
select count(*) as exportadas, count(o.id) as vinculadas,
       count(*) filter (where o.id is null) as aguardando_contato,
       sum(b.total_cents) filter (where o.id is not null) as total_origem_centavos
from olist_workshop_batch b left join crm.workshop_orders o on o.olist_id = b.source_id;
""")
    print("commit;" if args.apply else "rollback;")
