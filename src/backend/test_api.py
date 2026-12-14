from __future__ import annotations

import unittest
import sqlite3
from unittest.mock import patch

from fastapi.testclient import TestClient

from src.backend import service
from src.backend.main import app


client = TestClient(app)


class ReviewApiTests(unittest.TestCase):
    def test_policy_pages_match_actual_section_headings(self):
        self.assertEqual(service._policy_pages("2"), [1])
        self.assertEqual(service._policy_pages("3.2"), [1])
        self.assertEqual(service._policy_pages("5"), [3])
        self.assertEqual(service._policy_pages("7"), [3])

    def test_sample_review_exposes_live_query_and_json_provenance(self):
        response = client.get("/api/reviews/INV-TTS-2026-118.pdf")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["verification"]["outcome"], "ON HOLD")
        self.assertFalse(body["source"]["ocr_performed"])
        self.assertEqual(body["source"]["pdf_page_notice"], "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล")
        self.assertEqual(
            body["field_sources"]["lines[0].unit_price"]["field_path"],
            "lines[0].unit_price",
        )
        price_check = next(item for item in body["checks"] if item["id"] == "unit_price")
        self.assertEqual(price_check["section"], "3.2")
        self.assertEqual(price_check["policy"]["file"], "data/Contoso_AP_Invoice_Policy.pdf")
        self.assertIn("lines[0].unit_price", price_check["source_fields"])
        self.assertTrue(price_check["query_indices"])
        po_query = body["queries"][price_check["query_indices"][0]]
        self.assertEqual(po_query["parameters"], ["PO-2026-0102"])
        self.assertEqual(po_query["row_count"], 2)
        self.assertEqual(po_query["rows"][0]["unit_price"], 1150.0)
        self.assertEqual(body["verification"]["lines"][0]["inv_price"], 1250.0)
        receipt_query = next(query for query in body["queries"] if query["purpose"] == "source_detail")
        self.assertIn("grn_number", receipt_query["columns"])
        self.assertEqual(receipt_query["rows"][0]["grn_number"], "GRN-2026-0203")
        self.assertEqual(price_check["calculation"]["values"]["absolute_difference"], 100.0)
        self.assertEqual(price_check["calculation"]["values"]["variance_pct"], 8.7)
        self.assertEqual(price_check["calculation"]["values"]["threshold_pct"], 2)
        subtotal = next(item for item in body["checks"] if item["id"] == "subtotal")
        self.assertEqual(subtotal["calculation"]["values"]["expected_subtotal"], 82000.0)
        self.assertEqual(subtotal["calculation"]["values"]["difference"], 4000.0)
        self.assertEqual(subtotal["calculation"]["values"]["allowed_difference"], 820.0)

    def test_user_submitted_values_are_verified_by_the_existing_rule_function(self):
        original = client.get("/api/reviews/INV-TTS-2026-118.pdf").json()["invoice"]
        original["lines"][0]["unit_price"] = 1150.0
        response = client.post(
            "/api/verify",
            json={"invoice": original},
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIsNone(body["source"])
        self.assertEqual(body["verification"]["lines"][0]["inv_price"], 1150.0)
        self.assertEqual(body["verification"]["outcome"], "ON HOLD")
        self.assertFalse(any(
            check["id"] == "unit_price" and check["status"] == "HOLD"
            for check in body["verification"]["checks"]
        ))

    def test_invalid_iso_date_returns_a_thai_400(self):
        response = client.post(
            "/api/verify",
            json={"invoice": {"invoice_date": "2026-99-99"}},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("ข้อมูลคำขอไม่ถูกต้อง", response.json()["detail"])

    def test_historical_four_source_comparison_shows_real_payment_and_bank_rows(self):
        response = client.get("/api/historical")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body["historical_only"])
        self.assertEqual(body["difference"], 448.0)
        self.assertEqual(body["payment_and_bank"]["payment_id"], 4)
        self.assertEqual(body["payment_and_bank"]["payment_invoice_id"], 4)
        self.assertEqual(body["payment_and_bank"]["net_paid"], 43248.0)
        self.assertEqual(body["payment_and_bank"]["statement_entry_id"], "BST-004")
        self.assertEqual(body["payment_and_bank"]["debit_amount"], 42800.0)
        self.assertEqual(body["purchase_order"]["subtotal_before_tax"], 40800.0)
        self.assertEqual(len(body["source_documents"]), 2)
        self.assertNotIn("outcome", body)
        self.assertEqual(len(body["queries"]), 2)
        self.assertEqual(body["queries"][0]["parameters"], ["PO-2026-0092"])
        self.assertEqual(body["queries"][1]["parameters"], ["INV-BEL-7702"])

    def test_no_match_is_reported_with_the_executed_query_and_zero_rows(self):
        response = client.get("/api/historical", params={"invoice_number": "INV-NOT-IN-FIXTURES"})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["found"])
        self.assertIsNone(body["payment_and_bank"])
        self.assertEqual(body["queries"][0]["parameters"], ["INV-NOT-IN-FIXTURES"])
        self.assertEqual(body["queries"][0]["row_count"], 0)
        self.assertEqual(body["queries"][0]["rows"], [])
        self.assertIn("ไม่พบแถว", body["message"])

    def test_ap_database_connection_is_read_only_after_fixture_load(self):
        connection = service._database()
        try:
            with self.assertRaises(sqlite3.OperationalError):
                connection.execute("DELETE FROM invoices")
        finally:
            connection.close()

    def test_pdf_source_is_openable_without_upload(self):
        response = client.get("/api/documents/four-source/invoice-INV-BEL-7702.pdf")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "application/pdf")
        self.assertIn(b"%PDF", response.content[:20])

    def test_ocr_response_keeps_real_layout_page_and_text_evidence(self):
        extraction = {
            "invoice_number": "INV-TEST",
            "invoice_date": "2026-11-01",
            "lines": [],
            "_method": "layout-genai",
        }
        layout = {
            "markdown": "Invoice number INV-TEST",
            "pages": [{"pageNumber": 1, "width": 8.5, "height": 11, "unit": "inch"}],
            "paragraphs": [{
                "content": "Invoice number INV-TEST",
                "boundingRegions": [{"pageNumber": 1, "polygon": [0, 0, 1, 0, 1, 1, 0, 1]}],
            }],
        }
        with patch("src.backend.main.workshop_api.extract_invoice_with_evidence",
                   return_value=(extraction, layout)):
            response = client.post(
                "/api/extract",
                files={"file": ("sample.pdf", b"%PDF-1.4 test", "application/pdf")},
                data={"document_type": "invoice"},
            )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["source"]["kind"], "ocr")
        self.assertEqual(body["source"]["page_notice"], "เลขหน้าจากผล Layout จริง")
        self.assertEqual(body["layout_evidence"]["pages"][0]["page_number"], 1)
        self.assertEqual(body["layout_evidence"]["paragraphs"][0]["regions"][0]["page_number"], 1)
        self.assertEqual(client.get(body["document_url"]).content, b"%PDF-1.4 test")

    def test_image_layout_never_claims_a_pdf_page(self):
        evidence = service.layout_evidence(
            {
                "markdown": "Recognized image text",
                "pages": [{"pageNumber": 1}],
                "paragraphs": [{
                    "content": "Recognized image text",
                    "boundingRegions": [{"pageNumber": 1, "polygon": [0, 0, 1, 0, 1, 1, 0, 1]}],
                }],
            },
            file_name="scan.png",
            document_type="invoice",
            is_pdf=False,
        )
        self.assertEqual(evidence["source"]["page_notice"], "ไฟล์รูปภาพ ไม่มีเลขหน้า PDF")
        self.assertIsNone(evidence["pages"][0]["page_number"])
        self.assertIsNone(evidence["paragraphs"][0]["regions"][0]["page_number"])

    def test_chat_uses_the_same_reverified_evidence_and_marks_user_edits(self):
        baseline = client.get("/api/reviews/INV-TTS-2026-118.pdf").json()["invoice"]
        edited = {**baseline, "lines": [dict(line) for line in baseline["lines"]]}
        edited["lines"][0]["unit_price"] = 1234.0
        with patch("src.backend.main.workshop_api.route_chat", return_value="review_item"), \
                patch("src.backend.main.workshop_api.explain_with_evidence",
                      return_value="ราคาที่แก้ไขควรตรวจเทียบกับ PO") as explain:
            response = client.post("/api/chat", json={
                "question": "ช่วยอธิบายราคาต่อหน่วย",
                "review_file_name": "INV-TTS-2026-118.pdf",
                "invoice": edited,
                "edited_fields": ["lines[0].unit_price"],
            })
        self.assertEqual(response.status_code, 200)
        context = explain.call_args.args[1]
        review_context = context["review"]
        self.assertEqual(review_context["invoice"]["lines"][0]["unit_price"], 1234.0)
        self.assertEqual(
            review_context["field_sources"]["lines[0].unit_price"]["kind"],
            "user_edited",
        )
        self.assertEqual(
            review_context["field_sources"]["lines[0].unit_price"]["original_value"],
            1250.0,
        )
        self.assertTrue(response.json()["sources"])

    def test_chat_rejects_unlabelled_edits_instead_of_claiming_they_are_ocr(self):
        edited = client.get("/api/reviews/INV-TTS-2026-118.pdf").json()["invoice"]
        edited["lines"][0]["unit_price"] = 1234.0
        with patch("src.backend.main.workshop_api.route_chat", return_value="review_item"):
            response = client.post("/api/chat", json={
                "question": "อธิบายผล",
                "review_file_name": "INV-TTS-2026-118.pdf",
                "invoice": edited,
            })
        self.assertEqual(response.status_code, 400)
        self.assertIn("ไม่มีที่มากำกับ", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
