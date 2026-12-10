"""Gera uma prévia com reversão ou carrega pedidos históricos do Olist."""
import argparse
import csv
from datetime import datetime
from decimal import Decimal
from io import TextIOWrapper
import json
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile


HEAD = ("ID", "Número do pedido", "Data", "Situação", "ID contato", "Nome do contato")
ITEM = ("Descrição", "Quantidade", "Valor unitário", "Desconto item", "Desconto do pedido rateado",
        "Frete pedido rateado", "Despesas pedido rateado")
ORDER_ADJUSTMENTS = ("Desconto do pedido (% ou valor)", "Frete pedido", "Despesas pedido")
NUMBER = re.compile(r"(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)(?:,[0-9]+)?")


def amount(value):
    if value == "":
        return Decimal(0)
    if not NUMBER.fullmatch(value):
        raise ValueError("Valor numérico do pedido fora do formato do Olist.")
    return Decimal(value.replace(".", "").replace(",", "."))


def cents(value):
    result = value * 100
    if result % 1 or not 0 <= result <= 9223372036854775807:
        raise ValueError("Total histórico fora do formato em centavos.")
    return int(result)


def rows(stream, path):
    reader = csv.DictReader(stream, strict=True)
    columns = reader.fieldnames or []
    if len(columns) != len(set(columns)) or not set(HEAD + ITEM + ORDER_ADJUSTMENTS).issubset(columns):
        raise ValueError(f"{path.name}: colunas incompatíveis com a exportação.")
    for row in reader:
        if None in row or None in row.values():
            raise ValueError(f"{path.name}: quantidade de colunas inválida na linha {reader.line_num}.")
        yield {key: value.strip() for key, value in row.items()}


def export_rows(path):
    if path.suffix.lower() != ".zip":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            yield from rows(stream, path)
        return
    with ZipFile(path) as archive:
        parts = [entry for entry in archive.infolist() if not entry.is_dir() and entry.filename.lower().endswith(".csv")]
        if not parts:
            raise ValueError(f"{path.name}: nenhum CSV de pedidos.")
        for part in sorted(parts, key=lambda entry: entry.filename):
            with archive.open(part) as source, TextIOWrapper(source, encoding="utf-8-sig", newline="") as stream:
                yield from rows(stream, path)


def read_orders(files):
    orders = {}
    for source_index, path in enumerate(files):
        for row in export_rows(path):
            oid, number, day, status, contact, customer = [row[key] for key in HEAD]
            if not re.fullmatch(r"[0-9]+", oid) or not re.fullmatch(r"[0-9]+", number) or not status or not customer:
                raise ValueError(f"{path.name}: cabeçalho de pedido incompleto.")
            if contact and not re.fullmatch(r"[0-9]+", contact):
                raise ValueError(f"{path.name}: ID de contato inválido.")
            header = dict(external_id=oid, order_number=number, ordered_on=datetime.strptime(day, "%d/%m/%Y").date().isoformat(),
                          status=status, external_contact_id=contact if contact and int(contact) else None, customer_name=customer)
            order = orders.setdefault(oid, dict(header=header, items=[], total_cents=0, source=[], source_index=source_index))
            if order["header"] != header:
                raise ValueError(f"{path.name}: mesmo pedido com cabeçalhos divergentes.")
            if order["source_index"] != source_index:
                raise ValueError(f"{path.name}: pedido repetido em dois arquivos de entrada.")
            desc, qty, price, line_discount, shared_discount, freight, expense = [row[key] for key in ITEM]
            quantity = amount(qty)
            unit_price = amount(price)
            if not desc or quantity <= 0:
                raise ValueError(f"{path.name}: item sem descrição ou quantidade válida.")
            line_adjustments = (line_discount, shared_discount, freight, expense)
            if any(amount(value) for value in line_adjustments) or any(amount(row[column]) for column in ORDER_ADJUSTMENTS):
                order["total_cents"] = None
            order["items"].append(dict(description=desc, quantity=qty, unit_price_cents=str(cents(unit_price))))
            if order["total_cents"] is not None:
                order["total_cents"] += cents(quantity * unit_price)
            order["source"].append(row)
    return [dict(**o["header"], items=o["items"], source=o["source"], total_cents=o["total_cents"]) for o in orders.values()]


def generate(files, expected, apply):
    orders = read_orders(files)
    if len(orders) != expected or expected < 1:
        raise ValueError(f"Encontrados {len(orders)} pedidos distintos, esperados {expected}.")
    payload = json.dumps(orders, ensure_ascii=False, allow_nan=False).replace("$", r"\u0024")
    return f"""
begin;
set local lock_timeout = '5s';
lock table integrations.olist_order_history in share row exclusive mode;
do $$
declare
  batch jsonb := $batch${payload}$batch$::jsonb;
  added int;
  linked int;
  gross numeric;
  missing_totals int;
begin
  if exists (
    select 1 from jsonb_array_elements(batch) b
    join integrations.olist_order_history h on h.external_id=b->>'external_id'
    where to_jsonb(h)-'imported_at' is distinct from b
  ) then raise exception 'Pedido de origem já importado com conteúdo diferente'; end if;
  insert into integrations.olist_order_history
    (external_id, order_number, ordered_on, status, external_contact_id, customer_name, total_cents, items, source)
  select external_id, order_number, ordered_on, status, external_contact_id, customer_name, total_cents, items, source
  from jsonb_populate_recordset(null::integrations.olist_order_history, batch)
  on conflict (external_id) do nothing;
  get diagnostics added = row_count;
  select count(c.contact_id), sum(h.total_cents), count(*) filter (where h.total_cents is null) into linked,gross,missing_totals
    from integrations.olist_order_history h join jsonb_array_elements(batch) b on h.external_id=b->>'external_id'
    left join integrations.olist_contact_import c on c.external_id=h.external_contact_id;
  if added > 0 then
    insert into audit.audit_events (actor_kind,action,resource_type,decision,before_after)
    values ('SYSTEM','order.olist_imported','order_history','ALLOW',jsonb_build_object('created',added));
  end if;
  perform set_config('ninebike.olist_order_result',jsonb_build_object('pedidos',jsonb_array_length(batch),
    'criados',added,'vinculados_a_contatos',linked,'total_centavos_sem_desconto',gross,'totais_a_conferir',missing_totals)::text,true);
end $$;
select current_setting('ninebike.olist_order_result')::jsonb as resultado;
{"commit" if apply else "rollback"};
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", metavar="CSV_OU_ZIP", nargs="+", type=Path)
    parser.add_argument("--expected", required=True, type=int)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        print(generate(args.files, args.expected, args.apply))
    except (OSError, ValueError, csv.Error, BadZipFile) as error:
        parser.exit(1, f"{error}\n")
