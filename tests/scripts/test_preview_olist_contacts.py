import csv
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest


preview = runpy.run_path(Path(__file__).resolve().parents[2] / "scripts/preview-olist-contacts.py")["preview"]


class ContactPreviewTest(unittest.TestCase):
    def test_preserves_ambiguous_records_and_rejects_incomplete_or_repeated_lots(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "contatos.csv"
            with path.open("w", encoding="utf-8", newline="") as output:
                rows = csv.writer(output, delimiter=";")
                rows.writerow(["ID", "Nome", "Celular", "Fone", "CNPJ / CPF", "Tipos de Contatos", "IE / RG"])
                rows.writerows([
                    ["2", "Cliente teste", "", "(11) 90000-0001", "123.456.789-00", "Cliente", ""],
                    ["1", "Vendedor teste", "(11) 90000-0002", "(11) 90000-0001", "12345678900", "Vendedor", "ISENTO"],
                    ["3", "Fornecedor teste", "", "(11) 3000-0001", "", "Fornecedor", ""],
                ])
            member, customer, supplier = preview([path], 3)
            self.assertEqual(member["contact_type"], "Vendedor")
            self.assertEqual(member["source_fields"]["IE / RG"], "ISENTO")
            self.assertIsNone(member["suggested_mobile"])
            self.assertEqual(member["flags"], ["telefones_divergentes", "celular_compartilhado", "documento_repetido"])
            self.assertEqual(customer["suggested_mobile"], "+5511900000001")
            self.assertIn("celular_compartilhado", customer["flags"])
            self.assertEqual(supplier["flags"], ["sem_celular"])
            with self.assertRaisesRegex(ValueError, "Lote incompleto"):
                preview([path], 4)
            with self.assertRaisesRegex(ValueError, "ID de origem repetido"):
                preview([path, path], 6)
