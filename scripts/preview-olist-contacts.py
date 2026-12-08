"""Prepara a carga de contatos do Olist, sem conexão com o banco."""
import argparse
import csv
from collections import Counter
import json
from pathlib import Path
import re
from xml.etree import ElementTree
from zipfile import ZipFile


def read_rows(path):
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as source:
            header = source.readline()
            source.seek(0)
            yield from csv.DictReader(source, delimiter=max((";", ","), key=header.count))
        return
    if path.suffix.lower() != ".xlsx":
        raise ValueError("Use arquivos de exportação no formato CSV ou XLSX.")
    # Os arquivos XLSX do Olist têm uma única aba de dados.
    ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with ZipFile(path) as book:
        strings = []
        if "xl/sharedStrings.xml" in book.namelist():
            strings = ["".join(cell.itertext()) for cell in ElementTree.fromstring(book.read("xl/sharedStrings.xml"))]
        sheet = ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml"))
        header = None
        for row in sheet.findall(".//x:sheetData/x:row", ns):
            cells = {}
            for cell in row.findall("x:c", ns):
                value = cell.findtext("x:v", default="", namespaces=ns)
                if cell.get("t") == "s":
                    value = strings[int(value)]
                if cell.get("t") == "inlineStr":
                    value = "".join(cell.itertext())
                cells[cell.attrib["r"].rstrip("0123456789")] = value
            if header is None:
                header = {column: value for column, value in cells.items() if value}
            else:
                yield {label: cells.get(column, "") for column, label in header.items()}


def digits(value):
    return re.sub(r"[^0-9]", "", value)


def mobile(value):
    number = digits(value)
    if len(number) == 13 and number.startswith("55"):
        number = number[2:]
    return "+55" + number if re.fullmatch(r"[1-9]{2}9[0-9]{8}", number) else None


def preview(files, expected):
    records = {}
    for path in files:
        for line, row in enumerate(read_rows(path), 2):
            if not {"ID", "Nome", "Celular", "Fone", "CNPJ / CPF", "Tipos de Contatos"} <= row.keys():
                raise ValueError(f"{path.name} não é uma exportação de clientes e fornecedores.")
            if not any(row.values()):
                continue
            external_id = (row["ID"] or "").strip()
            if not re.fullmatch(r"[0-9]+", external_id) or not (row["Nome"] or "").strip():
                raise ValueError(f"{path.name}, linha {line}: ID ou nome ausente ou inválido.")
            if external_id in records:
                raise ValueError(f"{path.name}, linha {line}: ID de origem repetido entre os arquivos.")
            direct = mobile(row["Celular"] or "")
            alternate = mobile(row["Fone"] or "")
            ambiguous = bool(direct and alternate and direct != alternate)
            document = row["CNPJ / CPF"] or ""
            flags = []
            if ambiguous:
                flags.append("telefones_divergentes")
            elif not (direct or alternate):
                flags.append("sem_celular")
            records[external_id] = {
                "external_id": external_id,
                "source": {"file": path.name, "line": line},
                "contact_type": (row["Tipos de Contatos"] or "").strip(),
                "suggested_mobile": None if ambiguous else direct or alternate,
                "mobile_source": None if ambiguous else "Celular" if direct else "Fone" if alternate else None,
                "phone_candidates": sorted({phone for phone in (direct, alternate) if phone}),
                "document_key": re.sub(r"[^0-9A-Za-z]", "", document).upper() or None,
                "source_fields": row,
                "flags": flags,
            }
    if len(records) != expected:
        raise ValueError(f"Lote incompleto: {len(records)} registros únicos, esperados {expected}.")
    rows = sorted(records.values(), key=lambda r: int(r["external_id"]))
    phones = Counter(phone for row in rows for phone in row["phone_candidates"])
    documents = Counter(row["document_key"] for row in rows if row["document_key"])
    for row in rows:
        if any(phones[phone] > 1 for phone in row["phone_candidates"]):
            row["flags"].append("celular_compartilhado")
        if row["document_key"] and documents[row["document_key"]] > 1:
            row["flags"].append("documento_repetido")
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", required=True, type=int)
    parser.add_argument("--private-output", type=Path, help="JSON com dados pessoais. Use fora do checkout.")
    parser.add_argument("files", nargs="+", type=Path)
    args = parser.parse_args()
    if args.private_output and Path(__file__).resolve().parents[1] in args.private_output.resolve().parents:
        parser.error("--private-output precisa ficar fora do checkout.")
    try:
        contacts = preview(args.files, args.expected)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    if args.private_output:
        with args.private_output.open("x", encoding="utf-8") as destination:
            json.dump(contacts, destination, ensure_ascii=False, indent=2)
    print(json.dumps({
        "registros": len(contacts),
        "tipos": Counter(row["contact_type"] or "Sem tipo" for row in contacts),
        "origem_celular": Counter(row["mobile_source"] or "Sem sugestão" for row in contacts),
        "revisao": Counter(flag for row in contacts for flag in row["flags"]),
    }, ensure_ascii=False, indent=2))
