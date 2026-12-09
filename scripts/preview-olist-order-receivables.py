"""Concilia exportações de pedidos e contas a receber do Olist sem gravar dados."""
import argparse
from collections import Counter, defaultdict
import csv
from io import TextIOWrapper
import json
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile


ORDER_FIELDS = {"ID", "Número do pedido", "ID contato", "Situação"}
RECEIVABLE_FIELDS = {"ID", "Histórico", "Situação"}
ORDER_REFERENCE = re.compile(r"\bpedido(?:\s+de\s+venda)?\s*(?:n[º°o.]\s*|[#:]\s*)?(\d+)\b", re.IGNORECASE)


def read_csv(stream, label, required):
    reader = csv.DictReader(stream, strict=True)
    header = reader.fieldnames or []
    if len(header) != len(set(header)) or not required.issubset(header):
        raise ValueError(f"{label}: colunas incompatíveis com a exportação.")
    for row in reader:
        location = f"{label}, linha {reader.line_num}"
        if None in row or None in row.values():
            raise ValueError(f"{location}: quantidade de colunas inválida.")
        fields = {key: row[key].strip() for key in required}
        if not re.fullmatch(r"[0-9]+", fields["ID"]) or not fields["Situação"]:
            raise ValueError(f"{location}: ID ou situação ausente ou inválida.")
        yield fields


def read_orders(path):
    if path.suffix.lower() != ".zip":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            yield from read_csv(stream, path.name, ORDER_FIELDS)
        return
    with ZipFile(path) as archive:
        members = [info for info in archive.infolist() if not info.is_dir() and info.filename.lower().endswith(".csv")]
        if not members:
            raise ValueError(f"{path.name}: nenhum CSV de pedidos no arquivo.")
        for info in members:
            with archive.open(info) as source, TextIOWrapper(source, encoding="utf-8-sig", newline="") as stream:
                yield from read_csv(stream, path.name, ORDER_FIELDS)


def preview(order_files, receivable_files):
    orders = {}
    order_lines = 0
    for path in order_files:
        for order in read_orders(path):
            order_lines += 1
            if not order["Número do pedido"].isdigit():
                raise ValueError(f"{path.name}: número de pedido ausente ou inválido.")
            previous = orders.setdefault(order["ID"], order)
            if order != previous:
                raise ValueError(f"{path.name}: cabeçalho de pedido divergente para o mesmo ID de origem.")

    by_number = defaultdict(list)
    for order in orders.values():
        by_number[order["Número do pedido"]].append(order)
    seen = set()
    linked_orders = set()
    statuses = Counter()
    links = Counter()
    for path in receivable_files:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            for entry in read_csv(stream, path.name, RECEIVABLE_FIELDS):
                external_id = entry["ID"]
                if external_id in seen:
                    raise ValueError(f"{path.name}: ID de conta a receber repetido.")
                seen.add(external_id)
                statuses[entry["Situação"]] += 1
                references = set(ORDER_REFERENCE.findall(entry["Histórico"]))
                if not references:
                    links["sem_referencia_ao_pedido"] += 1
                    continue
                if len(references) > 1:
                    links["varias_referencias_no_historico"] += 1
                    continue
                candidates = by_number.get(references.pop(), [])
                if not candidates:
                    links["pedido_fora_da_exportacao"] += 1
                elif len(candidates) > 1:
                    links["numero_de_pedido_ambiguo"] += 1
                else:
                    order = candidates[0]
                    linked_orders.add(order["ID"])
                    links["pedido_identificado"] += 1
                    if not re.fullmatch(r"[1-9][0-9]*", order["ID contato"]):
                        links["pedido_identificado_sem_id_de_contato"] += 1

    return {
        "linhas_de_itens": order_lines,
        "pedidos_distintos": len(orders),
        "pedidos_por_situacao": Counter(order["Situação"] for order in orders.values()),
        "recebiveis_distintos": len(seen),
        "recebiveis_por_situacao": statuses,
        "pedidos_distintos_identificados_nos_recebiveis": len(linked_orders),
        "vinculos": links,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pedidos", required=True, nargs="+", type=Path, metavar="CSV_OU_ZIP")
    parser.add_argument("--recebiveis", required=True, nargs="+", type=Path, metavar="CSV")
    args = parser.parse_args()
    try:
        result = preview(args.pedidos, args.recebiveis)
    except (OSError, ValueError, csv.Error, BadZipFile) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
