from __future__ import annotations

import json
import re
import sqlite3
from functools import lru_cache
from pathlib import Path
from typing import Any

from pypdf import PdfReader

from src.scripts import verify as workshop_rules
from src.scripts.verify import verify_invoice

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
INVOICE_DIR = DATA / "invoices"
FOUR_SOURCE_DIR = DATA / "four_source"
DATABASE_SQL = DATA / "ap_database.sql"
POLICY_PDF = DATA / "Contoso_AP_Invoice_Policy.pdf"
GROUND_TRUTH = INVOICE_DIR / "ground_truth.json"
HISTORICAL_INVOICE = "INV-BEL-7702"
DATABASE_NOTICE = (
    "SQLite ในหน่วยความจำที่โหลดจาก data/ap_database.sql เป็นข้อมูล AP สมมติ "
    "ไม่ใช่ระบบการเงินจริงหรือฐานข้อมูลคิวผู้ตรวจทาน"
)

CHECK_LABELS = {
    "required_fields": ("ข้อมูลใบกำกับภาษีที่จำเป็น", "ตรวจว่ามีข้อมูลตามที่กฎ workshop ระบุ"),
    "buyer_entity": ("ผู้ซื้อ", "ตรวจเลขประจำตัวผู้เสียภาษีของผู้ซื้อ"),
    "vendor_known": ("ทะเบียนผู้ขาย", "ค้นผู้ขายด้วยเลขภาษี และใช้ชื่อเป็นทางสำรองตามกฎเดิม"),
    "vendor_status": ("สถานะผู้ขาย", "ตรวจสถานะผู้ขายในทะเบียนสมมติ"),
    "bank_account": ("บัญชีรับเงิน", "เปรียบเทียบบัญชีในเอกสารกับบัญชีผู้ขายที่บันทึกไว้"),
    "duplicate": ("ใบแจ้งหนี้ซ้ำ", "ค้นประวัติใบแจ้งหนี้ตามเงื่อนไขเดิม"),
    "po_exists": ("ใบสั่งซื้อ", "ค้น PO ด้วยเลขที่ที่อยู่ในใบแจ้งหนี้"),
    "po_vendor": ("ผู้ขายของใบสั่งซื้อ", "ตรวจผู้ขายที่ผูกกับ PO"),
    "line_match": ("รายการในเอกสารกับ PO", "จับคู่ด้วย item_code ก่อน แล้วใช้ line_no ตามกฎเดิม"),
    "unit_price": ("ราคาต่อหน่วย", "เปรียบเทียบราคาต่อหน่วยกับ po_lines.unit_price; เกณฑ์มาจากกฎ workshop"),
    "quantity": ("จำนวนกับสินค้าที่รับ", "เปรียบเทียบจำนวนในใบแจ้งหนี้กับจำนวนรับที่กฎเดิมอ่าน"),
    "subtotal": ("ยอดก่อนภาษี", "กฎเดิมเปรียบเทียบยอดก่อนภาษีกับยอดคาดหวังจาก PO และจำนวนรับ"),
    "vat": ("ภาษีมูลค่าเพิ่ม", "กฎเดิมเปรียบเทียบ VAT กับยอดที่คำนวณจากอัตราในกฎ workshop"),
}
CHECK_TABLES = {
    "vendor_known": ("vendors",),
    "vendor_status": ("vendors",),
    "bank_account": ("vendors",),
    "duplicate": ("invoices",),
    "po_exists": ("purchase_orders",),
    "po_vendor": ("purchase_orders",),
    "line_match": ("po_lines", "grn_lines"),
    "unit_price": ("po_lines", "grn_lines"),
    "quantity": ("po_lines", "grn_lines"),
    "subtotal": ("po_lines", "grn_lines"),
    "vat": (),
}
CHECK_FIELDS = {
    "required_fields": ("invoice_number", "invoice_date", "vendor_tax_id", "total", "vat"),
    "buyer_entity": ("buyer_tax_id",),
    "vendor_known": ("vendor_tax_id", "vendor_name"),
    "vendor_status": ("vendor_tax_id", "vendor_name"),
    "bank_account": ("bank_account",),
    "duplicate": ("invoice_number", "total"),
    "po_exists": ("po_number",),
    "po_vendor": ("po_number", "vendor_tax_id"),
    "line_match": ("lines",),
    "unit_price": ("lines",),
    "quantity": ("lines",),
    "subtotal": ("subtotal", "lines"),
    "vat": ("subtotal", "vat"),
}
RULE_METADATA = {
    "line_match": {
        "formula_th": (
            "จับคู่ด้วย item_code ก่อน แล้วใช้ line_no; ตรวจราคาต่อหน่วยและจำนวนเทียบรายการ PO/รับสินค้า"
        ),
        "criteria_th": (
            f"ผลต่างราคาต่อหน่วยไม่เกิน {workshop_rules.PRICE_TOLERANCE_PCT}% "
            "และจำนวน Invoice ไม่เกินจำนวนรับ"
        ),
        "threshold": {
            "name": "PRICE_TOLERANCE_PCT",
            "value": workshop_rules.PRICE_TOLERANCE_PCT,
            "source": "src/scripts/verify.py",
        },
    },
    "unit_price": {
        "formula_th": "((ราคาต่อหน่วยใน Invoice − ราคา PO) ÷ ราคา PO) × 100",
        "criteria_th": f"ค่าสัมบูรณ์ของผลต่างไม่เกิน {workshop_rules.PRICE_TOLERANCE_PCT}%",
        "threshold": {
            "name": "PRICE_TOLERANCE_PCT",
            "value": workshop_rules.PRICE_TOLERANCE_PCT,
            "source": "src/scripts/verify.py",
        },
    },
    "quantity": {
        "formula_th": "จำนวนใน Invoice ≤ จำนวนที่รับจาก GRN",
        "criteria_th": "ใช้จำนวนที่กฎเดิมอ่านจากรายการรับสินค้า",
        "threshold": None,
    },
    "subtotal": {
        "formula_th": "ผลรวม min(จำนวน Invoice, จำนวนรับ) × ราคา PO; ผลต่าง = subtotal − ยอดคาดหวัง",
        "criteria_th": (
            f"ผลต่างสัมบูรณ์ไม่เกินค่าที่น้อยกว่าระหว่าง "
            f"{workshop_rules.TOTAL_TOLERANCE_PCT}% หรือ THB {workshop_rules.TOTAL_TOLERANCE_THB:,.2f}"
        ),
        "threshold": {
            "percent": workshop_rules.TOTAL_TOLERANCE_PCT,
            "amount_thb": workshop_rules.TOTAL_TOLERANCE_THB,
            "source": "src/scripts/verify.py",
        },
    },
    "vat": {
        "formula_th": "ยอด VAT คาดหวัง = subtotal × อัตรา VAT ในกฎ",
        "criteria_th": "กฎเดิมยอมให้คลาดเคลื่อนได้ไม่เกิน THB 1.00",
        "threshold": {
            "rate": workshop_rules.VAT_RATE,
            "absolute_tolerance_thb": 1.0,
            "source": "src/scripts/verify.py",
        },
    },
}


@lru_cache(maxsize=1)
def ground_truth() -> dict[str, dict]:
    return json.loads(GROUND_TRUTH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def historical_documents() -> tuple[dict, dict]:
    invoice = json.loads((FOUR_SOURCE_DIR / "invoice-INV-BEL-7702.json").read_text(encoding="utf-8"))
    tax_invoice = json.loads((FOUR_SOURCE_DIR / "tax-invoice-INV-BEL-7702.json").read_text(encoding="utf-8"))
    return invoice, tax_invoice


class CapturedCursor:
    def __init__(self, cursor: sqlite3.Cursor, event: dict):
        self._cursor = cursor
        self._event = event

    def _record(self, rows: list[sqlite3.Row]) -> None:
        self._event["rows"] = [dict(row) for row in rows]
        self._event["row_count"] = len(rows)

    def fetchone(self):
        row = self._cursor.fetchone()
        self._record([] if row is None else [row])
        return row

    def fetchall(self):
        rows = self._cursor.fetchall()
        self._record(rows)
        return rows

    def fetchmany(self, size: int | None = None):
        rows = self._cursor.fetchmany(size) if size is not None else self._cursor.fetchmany()
        self._record(rows)
        return rows


class CapturedConnection:
    def __init__(self, connection: sqlite3.Connection, purpose: str):
        self._connection = connection
        self.purpose = purpose
        self.queries: list[dict] = []

    def execute(self, sql: str, parameters: tuple | list = ()) -> CapturedCursor:
        cursor = self._connection.execute(sql, parameters)
        event = {
            "purpose": self.purpose,
            "sql": sql,
            "parameters": list(parameters),
            "columns": [column[0] for column in (cursor.description or [])],
            "row_count": None,
            "rows": [],
        }
        self.queries.append(event)
        return CapturedCursor(cursor, event)


def _database() -> sqlite3.Connection:
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.executescript(DATABASE_SQL.read_text(encoding="utf-8"))
    connection.execute("PRAGMA query_only = ON")
    return connection


def _without_private_fields(invoice: dict) -> dict:
    return {key: value for key, value in invoice.items() if not key.startswith("_")}


def _json_field_sources(file_name: str, invoice: dict) -> dict[str, dict]:
    sources = {}
    json_key = file_name
    for key, value in invoice.items():
        if key == "lines" and isinstance(value, list):
            for index, line in enumerate(value):
                for field_name, field_value in line.items():
                    path = f"lines[{index}].{field_name}"
                    sources[path] = {
                        "kind": "sample_json",
                        "label": "โหลด JSON ตัวอย่าง",
                        "file": "data/invoices/ground_truth.json",
                        "json_key": json_key,
                        "field_path": path,
                        "original_value": field_value,
                        "pdf_page": None,
                    }
        elif not key.startswith("_"):
            sources[key] = {
                "kind": "sample_json",
                "label": "โหลด JSON ตัวอย่าง",
                "file": "data/invoices/ground_truth.json",
                "json_key": json_key,
                "field_path": key,
                "original_value": value,
                "pdf_page": None,
            }
    return sources


def _query_indices(queries: list[dict], tables: tuple[str, ...]) -> list[int]:
    return [
        index for index, query in enumerate(queries)
        if any(re.search(rf"\b(?:FROM|JOIN)\s+{re.escape(table)}\b", query["sql"], re.IGNORECASE)
               for table in tables)
    ]


@lru_cache(maxsize=64)
def _policy_pages(section: str) -> list[int]:
    tokens = list(dict.fromkeys(re.findall(r"\d+(?:\.\d+)*", section)))
    if not tokens:
        return []
    pages = []
    for page_number, page in enumerate(PdfReader(str(POLICY_PDF)).pages, start=1):
        text = page.extract_text() or ""
        if any(re.search(rf"(?m)^\s*{re.escape(token)}(?:[.)]?(?=\s|$))", text) for token in tokens):
            pages.append(page_number)
    return pages


def _check_views(checks: list[dict], queries: list[dict], invoice: dict) -> list[dict]:
    views = []
    for check in checks:
        label, explanation = CHECK_LABELS.get(check["id"], (check["id"], "รายละเอียดจากกฎเดิม"))
        if check["id"] == "unit_price":
            fields = tuple(f"lines[{index}].unit_price" for index, _ in enumerate(invoice.get("lines") or []))
        elif check["id"] == "quantity":
            fields = tuple(f"lines[{index}].quantity" for index, _ in enumerate(invoice.get("lines") or []))
        elif check["id"] == "line_match":
            fields = tuple(f"lines[{index}].item_code" for index, _ in enumerate(invoice.get("lines") or []))
        elif check["id"] == "subtotal":
            fields = (
                "subtotal",
                *(f"lines[{index}].quantity" for index, _ in enumerate(invoice.get("lines") or [])),
                *(f"lines[{index}].unit_price" for index, _ in enumerate(invoice.get("lines") or [])),
            )
        else:
            fields = CHECK_FIELDS.get(check["id"], ())
        pages = _policy_pages(check["section"])
        views.append({
            "id": check["id"],
            "section": check["section"],
            "status": check["status"],
            "label_th": label,
            "explanation_th": explanation,
            "rule_metadata": RULE_METADATA.get(check["id"]),
            "calculation": check.get("evidence"),
            "original_detail": check["detail"],
            "source_fields": list(fields),
            "query_indices": _query_indices(queries, CHECK_TABLES.get(check["id"], ())),
            "policy": {
                "file": "data/Contoso_AP_Invoice_Policy.pdf",
                "section": check["section"],
                "pages": pages,
                "page_notice": (
                    "หน้า " + ", ".join(str(page) for page in pages)
                    if pages else "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล"
                ),
            },
        })
    return views


def verify_with_evidence(invoice: dict) -> tuple[dict, list[dict]]:
    connection = _database()
    captured = CapturedConnection(connection, "verify_invoice")
    try:
        result = verify_invoice(captured, invoice)
        if invoice.get("po_number"):
            captured.purpose = "source_detail"
            captured.execute(
                """SELECT g.grn_number, g.po_number, g.line_no, g.quantity_received,
                          r.receipt_date, r.received_by
                     FROM grn_lines g
                     JOIN goods_receipts r ON r.grn_number = g.grn_number
                    WHERE g.po_number = ?
                    ORDER BY g.grn_number, g.line_no""",
                (invoice["po_number"],),
            ).fetchall()
        return result, captured.queries
    finally:
        connection.close()


def verify_custom(invoice: dict) -> dict:
    result, queries = verify_with_evidence(invoice)
    return {
        "file_name": invoice.get("invoice_number") or "เอกสารที่อ่านจากไฟล์",
        "invoice": invoice,
        "verification": result,
        "checks": _check_views(result["checks"], queries, invoice),
        "queries": queries,
        "field_sources": {},
        "source": None,
        "database": {"label": DATABASE_NOTICE, "file": "data/ap_database.sql"},
    }


def list_reviews() -> list[dict]:
    reviews = []
    for file_name, raw_invoice in ground_truth().items():
        invoice = _without_private_fields(raw_invoice)
        result, _queries = verify_with_evidence(invoice)
        reviews.append({
            "file_name": file_name,
            "invoice_number": invoice.get("invoice_number"),
            "vendor_name": invoice.get("vendor_name"),
            "total": invoice.get("total"),
            "currency": invoice.get("currency"),
            "outcome": result["outcome"],
            "issue_count": sum(check["status"] != "PASS" for check in result["checks"]),
            "needs_review": result["outcome"] != "APPROVED",
            "source_kind": "sample_json",
            "historical": False,
        })
    return reviews


def get_review(file_name: str, invoice_override: dict | None = None) -> dict | None:
    raw_invoice = ground_truth().get(file_name)
    if raw_invoice is None:
        return None
    invoice = invoice_override if invoice_override is not None else _without_private_fields(raw_invoice)
    result, queries = verify_with_evidence(invoice)
    return {
        "file_name": file_name,
        "invoice": invoice,
        "verification": result,
        "checks": _check_views(result["checks"], queries, invoice),
        "queries": queries,
        "field_sources": _json_field_sources(file_name, _without_private_fields(raw_invoice)),
        "source": {
            "kind": "sample_json",
            "label": "โหลด JSON ตัวอย่าง",
            "file": "data/invoices/ground_truth.json",
            "json_key": file_name,
            "pdf_page_notice": "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล",
            "ocr_performed": False,
        },
        "database": {"label": DATABASE_NOTICE, "file": "data/ap_database.sql"},
    }


def _po_snapshot(invoice: dict) -> dict:
    connection = _database()
    captured = CapturedConnection(connection, "historical_pre_payment")
    sql = """SELECT po.po_number, po.po_date, po.vendor_id, v.vendor_name, v.tax_id AS vendor_tax_id,
                    po.currency, po.status AS po_status, l.line_no, l.item_code, l.description,
                    l.quantity AS ordered_quantity, l.unit_price
             FROM purchase_orders po
             JOIN vendors v ON v.vendor_id = po.vendor_id
             LEFT JOIN po_lines l ON l.po_number = po.po_number
             WHERE po.po_number = ?
             ORDER BY l.line_no"""
    try:
        rows = [dict(row) for row in captured.execute(sql, (invoice["po_number"],)).fetchall()]
    finally:
        connection.close()
    po = None
    if rows:
        first = rows[0]
        subtotal = round(sum((row["ordered_quantity"] or 0) * (row["unit_price"] or 0) for row in rows), 2)
        po = {
            "po_number": first["po_number"],
            "po_date": first["po_date"],
            "vendor_name": first["vendor_name"],
            "vendor_tax_id": first["vendor_tax_id"],
            "currency": first["currency"],
            "subtotal_before_tax": subtotal,
            "amount_type": "ก่อนภาษี",
            "lines": rows,
            "calculation": {
                "label": "ค่าคำนวณจากรายการ PO",
                "formula": "ผลรวม ordered_quantity × unit_price",
                "inputs": [
                    {
                        "quantity": row["ordered_quantity"],
                        "unit_price": row["unit_price"],
                        "line_no": row["line_no"],
                        "item_code": row["item_code"],
                    }
                    for row in rows
                ],
            },
        }
    return {"po": po, "queries": captured.queries}


def historical_comparison(invoice_number: str = HISTORICAL_INVOICE) -> dict:
    is_example = invoice_number == HISTORICAL_INVOICE
    invoice_doc, tax_doc = historical_documents() if is_example else (None, None)
    po_snapshot = _po_snapshot(invoice_doc) if invoice_doc else {"po": None, "queries": []}
    connection = _database()
    captured = CapturedConnection(connection, "historical_post_payment")
    sql = """SELECT i.invoice_id, i.invoice_number, i.status AS invoice_status, i.po_number,
                    i.invoice_date, i.subtotal, i.vat_amount, i.total_amount, i.currency,
                    p.payment_id, p.invoice_id AS payment_invoice_id, p.payment_date,
                    p.gross_amount, p.wht_amount, p.net_paid, b.statement_entry_id,
                    b.payment_reference, b.transaction_date, b.debit_amount,
                    b.currency AS bank_currency, b.description AS bank_description
             FROM invoices i
             JOIN payments p ON p.invoice_id = i.invoice_id
             LEFT JOIN bank_statement_entries b ON b.payment_reference = i.invoice_number
             WHERE i.invoice_number = ? AND i.status = 'PAID'
             ORDER BY p.payment_id, b.statement_entry_id"""
    try:
        rows = [dict(row) for row in captured.execute(sql, (invoice_number,)).fetchall()]
    finally:
        connection.close()
    payment = rows[0] if rows else None
    difference = None
    if payment and payment["net_paid"] is not None and payment["debit_amount"] is not None:
        difference = round(payment["net_paid"] - payment["debit_amount"], 2)

    source_documents = [{
            "document_type": "ใบแจ้งหนี้",
            "file": "data/four_source/invoice-INV-BEL-7702.json",
            "pdf_file": "data/four_source/invoice-INV-BEL-7702.pdf",
            "kind": "sample_json",
            "label": "โหลด JSON ตัวอย่าง",
            "json": invoice_doc,
            "page_notice": "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล",
        },
        {
            "document_type": "ใบกำกับภาษี",
            "file": "data/four_source/tax-invoice-INV-BEL-7702.json",
            "pdf_file": "data/four_source/tax-invoice-INV-BEL-7702.pdf",
            "kind": "sample_json",
            "label": "โหลด JSON ตัวอย่าง",
            "json": tax_doc,
            "page_notice": "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล",
        },
    ] if is_example else []
    return {
        "invoice_number": invoice_number,
        "found": payment is not None,
        "historical_only": True,
        "source_documents": source_documents,
        "purchase_order": po_snapshot["po"],
        "payment_and_bank": payment,
        "difference": difference,
        "difference_label": "ผลต่างคำนวณ: net_paid − debit_amount",
        "message": None if payment else "ไม่พบแถวที่ตรงกับ invoice_number และ status = 'PAID'",
        "note": (
            "กรณีสมมติย้อนหลังที่จ่ายแล้ว; ไม่ใช่ใบแจ้งหนี้ใหม่ "
            "ผลต่างใช้ให้คนตรวจทาน ไม่ใช่ข้อผิดพลาดหรือผลอนุมัติโดยอัตโนมัติ"
        ),
        "queries": po_snapshot["queries"] + captured.queries,
        "database": {"label": DATABASE_NOTICE, "file": "data/ap_database.sql"},
    }


def document_path(bucket: str, file_name: str) -> Path | None:
    allowed = {
        "invoice": {path.name: path for path in INVOICE_DIR.glob("*.pdf")},
        "four-source": {path.name: path for path in FOUR_SOURCE_DIR.glob("*.pdf")},
        "policy": {POLICY_PDF.name: POLICY_PDF},
    }
    return allowed.get(bucket, {}).get(file_name)


def layout_evidence(content: dict[str, Any], file_name: str, document_type: str, is_pdf: bool) -> dict:
    pages = []
    for page in content.get("pages") or []:
        raw_number = page.get("pageNumber")
        page_number = raw_number if is_pdf and isinstance(raw_number, int) else None
        pages.append({
            "page_number": page_number,
            "width": page.get("width"),
            "height": page.get("height"),
            "unit": page.get("unit"),
        })

    paragraphs = []
    for paragraph in content.get("paragraphs") or []:
        regions = []
        for region in paragraph.get("boundingRegions") or []:
            raw_number = region.get("pageNumber")
            page_number = raw_number if is_pdf and isinstance(raw_number, int) else None
            regions.append({"page_number": page_number, "polygon": region.get("polygon")})
        paragraphs.append({
            "text": paragraph.get("content"),
            "regions": regions,
        })

    return {
        "source": {
            "kind": "ocr",
            "label": "อ่านจากไฟล์ด้วย OCR/AI",
            "file_name": file_name,
            "document_type": document_type,
            "document_type_source": "เลือกโดยผู้ใช้",
            "ocr_performed": True,
            "page_notice": (
                "เลขหน้าจากผล Layout จริง"
                if is_pdf and any(page["page_number"] is not None for page in pages)
                else "ไม่มีข้อมูลเลขหน้าจากการดึงข้อมูล"
                if is_pdf
                else "ไฟล์รูปภาพ ไม่มีเลขหน้า PDF"
            ),
        },
        "markdown": content.get("markdown", ""),
        "pages": pages,
        "paragraphs": paragraphs,
    }
