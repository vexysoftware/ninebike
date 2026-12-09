"""Confere o lote inativo do Olist contra os CSVs de produtos ativos."""
import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal
import json
from pathlib import Path
import re


SKU = "Código (SKU)"
PARENT = "Código do pai"
DETAILS = "Variações"
KIND = "Tipo do produto"
STATUS = "Situação"
REQUIRED = {"ID", "Descrição", "Estoque", SKU, PARENT, DETAILS, KIND, STATUS}


def load_products(files, status, expected):
    products = {}
    for path in files:
        with path.open(encoding="utf-8-sig", newline="") as source:
            header = source.readline()
            source.seek(0)
            reader = csv.DictReader(source, delimiter=max((";", ","), key=header.count), strict=True)
            columns = reader.fieldnames or []
            if len(columns) != len(set(columns)) or not REQUIRED.issubset(columns):
                raise ValueError(f"{path.name} não é um CSV de produtos do Olist.")
            for row in reader:
                location = f"{path.name}, linha {reader.line_num}"
                if None in row or None in row.values():
                    raise ValueError(f"{location}: quantidade de colunas inválida.")
                external_id = row["ID"].strip()
                if not re.fullmatch(r"[0-9]+", external_id) or not row["Descrição"].strip():
                    raise ValueError(f"{location}: ID ou descrição ausente ou inválida.")
                if row[STATUS].strip() != status:
                    raise ValueError(f"{location}: situação diferente de {status}.")
                if external_id in products:
                    raise ValueError(f"{location}: ID de origem repetido.")
                products[external_id] = (row, location)
    if len(products) != expected:
        raise ValueError(f"Lote {status}: {len(products)} IDs únicos, esperados {expected}.")
    return products


def preview(inactive_files, active_files, expected_inactive, expected_active):
    inactive = load_products(inactive_files, "Inativo", expected_inactive)
    active = load_products(active_files, "Ativo", expected_active)
    if inactive.keys() & active.keys():
        raise ValueError("Há IDs de origem presentes nos lotes ativo e inativo.")

    by_sku = defaultdict(list)
    for external_id, (row, _) in (active | inactive).items():
        if sku := row[SKU].strip():
            by_sku[sku].append(external_id)

    sku_review = Counter()
    parents = Counter()
    stock = Counter()
    amounts = []
    image_rows = 0
    for external_id, (row, location) in inactive.items():
        sku = row[SKU].strip()
        if not sku:
            sku_review["sem_sku"] += 1
        else:
            candidates = by_sku[sku]
            if len(candidates) > 1:
                sku_review["sku_repetido"] += 1
            if any(candidate in active for candidate in candidates):
                sku_review["sku_presente_nos_ativos"] += 1

        parent_sku = row[PARENT].strip()
        if parent_sku or row[DETAILS].strip():
            candidates = by_sku.get(parent_sku, [])
            if not parent_sku:
                parents["sem_codigo_do_pai"] += 1
            elif not candidates:
                parents["pai_ausente"] += 1
            elif len(candidates) > 1:
                parents["pai_ambiguo"] += 1
            elif candidates[0] == external_id:
                parents["referencia_ao_proprio_sku"] += 1
            else:
                parent_id = candidates[0]
                parent_row, _ = (active if parent_id in active else inactive)[parent_id]
                if parent_row[KIND].strip() != "V":
                    parents["candidato_sem_tipo_de_pai"] += 1
                else:
                    parents["candidato_ativo" if parent_id in active else "candidato_inativo"] += 1

        raw_stock = row["Estoque"].strip()
        if not raw_stock:
            stock["ausente"] += 1
        else:
            if not re.fullmatch(r"[+-]?[0-9]+(?:[,.][0-9]+)?", raw_stock):
                raise ValueError(f"{location}: saldo de origem inválido.")
            amount = Decimal(raw_stock.replace(",", "."))
            amounts.append(amount)
            if amount % 1:
                stock["fracionario"] += 1
            stock["negativo" if amount < 0 else "positivo" if amount > 0 else "zero"] += 1
        image_rows += any(value.strip() for column, value in row.items() if column.startswith("URL imagem "))

    return {
        "ids_ativos": len(active),
        "ids_inativos": len(inactive),
        "skus_a_revisar": sku_review,
        "variacoes": sum(parents.values()),
        "referencias_ao_pai": parents,
        "saldos_de_origem": stock,
        "soma_dos_saldos_informados": str(sum(amounts)) if amounts else None,
        "registros_com_url_de_imagem": image_rows,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inativos", nargs="+", type=Path)
    parser.add_argument("--ativos", required=True, nargs="+", type=Path)
    parser.add_argument("--total-inativos", required=True, type=int)
    parser.add_argument("--total-ativos", required=True, type=int)
    args = parser.parse_args()
    try:
        result = preview(args.inativos, args.ativos, args.total_inativos, args.total_ativos)
    except (OSError, ValueError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
