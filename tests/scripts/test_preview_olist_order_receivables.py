import csv
from io import StringIO
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile


preview = runpy.run_path(
    Path(__file__).resolve().parents[2] / "scripts/preview-olist-order-receivables.py"
)["preview"]


class OrderReceivablesPreviewTest(unittest.TestCase):
    def test_conciles_by_unique_order_without_exposing_identifiers_or_merging_receivables(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            sales_zip = root / "pedidos.zip"
            receivables = root / "contas.csv"
            sales = StringIO()
            csv.writer(sales).writerows([
                ["ID", "Número do pedido", "ID contato", "Situação", "ID produto"],
                ["101", "50", "999", "Em aberto", "901"],
                ["101", "50", "999", "Em aberto", "902"],
                ["102", "51", "", "Em aberto", "903"],
                ["103", "52", "990", "Em aberto", "904"],
                ["104", "52", "991", "Em aberto", "905"],
            ])
            with ZipFile(sales_zip, "w") as archive:
                archive.writestr("pedidos_1-5.csv", sales.getvalue())
            with receivables.open("w", encoding="utf-8-sig", newline="") as output:
                csv.writer(output).writerows([
                    ["ID", "Histórico", "Situação"],
                    ["201", "Ref. ao pedido de venda nº 50, Cliente (parcela 1/2)", "Em aberto"],
                    ["202", "Ref. ao pedido de venda nº 50, Cliente (parcela 2/2)", "Pago"],
                    ["203", "Ref. ao pedido nº 51", "Em aberto"],
                    ["204", "Ref. ao pedido 52", "Em aberto"],
                    ["205", "Ref. ao pedido #53", "Em aberto"],
                    ["206", "Abertura de saldo em 50 parcelas", "Em aberto"],
                    ["207", "Pedidos: pedido 50 e pedido 51", "Em aberto"],
                ])
            result = preview([sales_zip], [receivables])
            self.assertEqual(result, {
                "linhas_de_itens": 5,
                "pedidos_distintos": 4,
                "pedidos_por_situacao": {"Em aberto": 4},
                "recebiveis_distintos": 7,
                "recebiveis_por_situacao": {"Em aberto": 6, "Pago": 1},
                "pedidos_distintos_identificados_nos_recebiveis": 2,
                "vinculos": {
                    "pedido_identificado": 3,
                    "pedido_identificado_sem_id_de_contato": 1,
                    "numero_de_pedido_ambiguo": 1,
                    "pedido_fora_da_exportacao": 1,
                    "sem_referencia_ao_pedido": 1,
                    "varias_referencias_no_historico": 1,
                },
            })
            self.assertEqual(preview([sales_zip], [receivables]), result)
            with self.assertRaisesRegex(ValueError, "ID de conta a receber repetido"):
                preview([sales_zip], [receivables, receivables])
