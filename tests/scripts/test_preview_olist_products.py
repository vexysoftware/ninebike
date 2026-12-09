import csv
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest


preview = runpy.run_path(Path(__file__).resolve().parents[2] / "scripts/preview-olist-products.py")["preview"]


class ProductPreviewTest(unittest.TestCase):
    def test_flags_ambiguous_parent_without_falling_back_to_an_id(self):
        with TemporaryDirectory() as folder:
            active = Path(folder) / "ativos.csv"
            inactive = Path(folder) / "inativos.csv"
            headers = ["ID", "Situação", "Descrição", "Código (SKU)", "Código do pai", "Variações",
                       "Tipo do produto", "Estoque", "URL imagem 1"]
            for path, status, products in [
                (active, "Ativo", [["5", "ATIVO", "", "", "V", "0", ""]]),
                (inactive, "Inativo", [
                    ["1", "PAI", "", "", "V", "0", ""],
                    ["2", "PAI", "PAI", "Cor", "S", "-2,50", ""],
                    ["3", "", "ATIVO", "Cor", "S", "", ""],
                    ["4", "FILHO", "5", "Cor", "S", "1", "https://example.invalid/img"],
                ]),
            ]:
                with path.open("w", encoding="utf-8", newline="") as output:
                    rows = csv.writer(output, delimiter=";")
                    rows.writerow(headers)
                    rows.writerows([key, status, "Teste", *fields] for key, *fields in products)

            result = preview([inactive], [active], 4, 1)
            self.assertEqual(result["referencias_ao_pai"], {
                "pai_ambiguo": 1, "candidato_ativo": 1, "pai_ausente": 1,
            })
            self.assertEqual(result["skus_a_revisar"], {"sku_repetido": 2, "sem_sku": 1})
            self.assertEqual(result["saldos_de_origem"], {
                "zero": 1, "negativo": 1, "fracionario": 1, "ausente": 1, "positivo": 1,
            })
            self.assertEqual(result["soma_dos_saldos_informados"], "-1.50")
            self.assertEqual(result["registros_com_url_de_imagem"], 1)
            self.assertEqual(preview([inactive], [active], 4, 1), result)
            with self.assertRaisesRegex(ValueError, "esperados 5"):
                preview([inactive], [active], 5, 1)
            with self.assertRaisesRegex(ValueError, "ID de origem repetido"):
                preview([inactive, inactive], [active], 8, 1)
