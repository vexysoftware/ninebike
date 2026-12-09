"""Prepara capas reais dos CSVs do Olist. --apply vincula apenas cadastros confirmados."""
import argparse
import csv
import json
import os
import re
import subprocess
import tempfile
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MAX_BYTES = 20 * 1024 * 1024
VEHICLE = re.compile(r"\b(bicicleta|bike|scooter|patinete)\b", re.IGNORECASE)
FILE_HOST = "anexos.tiny.com.br"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def canonical(text):
    return " ".join(unicodedata.normalize("NFC", text).casefold().split())


def read_catalog(paths):
    rows = {}
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            header = stream.readline()
            stream.seek(0)
            for row in csv.DictReader(stream, delimiter=max((";", ","), key=header.count)):
                identity = row["ID"].strip()
                if not identity.isdecimal() or identity in rows:
                    raise ValueError("ID do Olist ausente ou duplicado.")
                rows[identity] = row
    return rows


def prepare(task):
    identity, row, folder = task
    name = row["Descrição"].strip()
    sku = row["Código (SKU)"].strip() or "OLIST-" + identity
    url = row["URL imagem 1"].strip()
    if not url:
        return {"id": identity, "sku": sku, "name": name, "status": "sem_foto"}
    origin = urllib.parse.urlsplit(url)
    if origin.scheme != "https" or origin.hostname != FILE_HOST or origin.username or origin.port:
        return {"id": identity, "sku": sku, "name": name, "status": "origem_nao_confirmada"}
    try:
        with urllib.request.build_opener(NoRedirect).open(url, timeout=15) as response:
            source = response.read(MAX_BYTES + 1)
        if len(source) > MAX_BYTES:
            raise ValueError("imagem muito grande")
        target = folder / (identity + ".webp")
        with tempfile.TemporaryDirectory() as temporary:
            raw = Path(temporary) / "original"
            raw.write_bytes(source)
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-protocol_whitelist", "file",
                "-i", str(raw), "-frames:v", "1", "-vf",
                "scale=960:960:force_original_aspect_ratio=decrease,pad=960:960:(ow-iw)/2:(oh-ih)/2:color=white",
                "-c:v", "libwebp", "-quality", "84", "-map_metadata", "-1", str(target),
            ], check=True, capture_output=True, timeout=30)
        return {"id": identity, "sku": sku, "name": name, "status": "preparada", "filename": target.name}
    except (OSError, subprocess.SubprocessError, ValueError):
        return {"id": identity, "sku": sku, "name": name, "status": "imagem_indisponivel"}


def upload(row, folder, origin, token):
    from uuid import uuid4

    def call(path, body=None):
        headers = {"Authorization": "Bearer " + token}
        if body is not None:
            headers.update({"Content-Type": "application/json", "Idempotency-Key": str(uuid4())})
        req = urllib.request.Request(origin + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        with urllib.request.urlopen(req, timeout=20) as res:
            return json.load(res)["data"]

    search = urllib.parse.urlencode({"q": row["sku"], "catalog_status": "ALL", "limit": 100})
    matches = [p for p in call("/api/v1/catalog/products?" + search)
               if p["sku"].casefold() == row["sku"].casefold() and canonical(p["name"]) == canonical(row["name"])]
    if len(matches) != 1:
        return "vinculo_nao_confirmado"
    product = matches[0]
    if product.get("primary_photo_id"):
        return "capa_existente"
    image = (folder / row["filename"]).read_bytes()
    target = call("/api/v1/attachments", {"product_id": product["id"], "content_type": "image/webp", "size_bytes": len(image)})
    signed = urllib.parse.urlsplit(target["upload_url"])
    if signed.scheme != "https" or not (signed.hostname or "").endswith(".supabase.co"):
        raise ValueError("endereço de armazenamento inesperado")
    with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(
            target["upload_url"], data=image, method="PUT", headers={"Content-Type": "image/webp"}), timeout=20):
        pass
    result = call("/api/v1/attachments/" + target["id"] + "/complete", {})
    return "importada" if result["state"] == "READY" else "recusada"


def main():
    from collections import Counter
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("csv", nargs="+", type=Path)
    args = parser.parse_args()
    origin = os.environ.get("NINEBIKE_ORIGIN", "").rstrip("/")
    token = os.environ.get("NINEBIKE_IMPORT_TOKEN")
    if args.apply and (not origin.startswith("https://") or not token):
        parser.error("--apply exige NINEBIKE_ORIGIN HTTPS e NINEBIKE_IMPORT_TOKEN.")
    rows = read_catalog(args.csv)
    folder = args.out.resolve()
    folder.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=4) as workers:
        prepared = list(workers.map(prepare, [(i, row, folder) for i, row in rows.items() if VEHICLE.search(row["Descrição"])]))
    if args.apply:
        for row in prepared:
            if row["status"] == "preparada":
                try:
                    row["upload"] = upload(row, folder, origin, token)
                except (OSError, ValueError):
                    row["upload"] = "falha_de_envio"
    (folder / "manifesto.json").write_text(json.dumps(prepared, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(dict(Counter(row.get("upload", row["status"]) for row in prepared)))


if __name__ == "__main__":
    main()
