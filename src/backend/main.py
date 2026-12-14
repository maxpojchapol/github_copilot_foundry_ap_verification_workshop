from __future__ import annotations

import re
import tempfile
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from openai import APIError

from src.backend import service
from src.backend.schemas import ChatRequest, InvoiceData, VerifyRequest
from src.scripts import workshop_api

app = FastAPI(title="Contoso AP Verify Workshop")
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
ALLOWED_UPLOADS = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
}
UPLOADED_DOCUMENTS: dict[str, dict] = {}


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _exception: RequestValidationError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": "ข้อมูลคำขอไม่ถูกต้อง กรุณาตรวจสอบข้อมูลภาษาไทย"})


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/api/dashboard")
def dashboard() -> dict:
    reviews = service.list_reviews()
    return {
        "notice": "ตัวอย่างข้อมูลและกฎ Contoso เป็นข้อมูลสมมติสำหรับ workshop ไม่ใช่ข้อกำหนดที่ลูกค้ายืนยัน",
        "review_count": len(reviews),
        "outcomes": {
            outcome: sum(item["outcome"] == outcome for item in reviews)
            for outcome in ("APPROVED", "ON HOLD", "REJECTED")
        },
        "reviews": reviews,
    }


@app.get("/api/reviews")
def reviews() -> dict:
    return {"reviews": service.list_reviews()}


@app.get("/api/reviews/{file_name}")
def review(file_name: str) -> dict:
    result = service.get_review(file_name)
    if result is None:
        raise HTTPException(status_code=404, detail="ไม่พบตัวอย่างใบแจ้งหนี้นี้")
    return result


@app.post("/api/verify")
def verify_uploaded_or_edited(request: VerifyRequest) -> dict:
    return service.verify_custom(request.invoice.model_dump(mode="json"))


@app.get("/api/historical")
def historical(
    invoice_number: Annotated[str, Query(min_length=1, max_length=100)] = service.HISTORICAL_INVOICE,
) -> dict:
    return service.historical_comparison(invoice_number)


@app.get("/api/documents/{bucket}/{file_name}")
def document(bucket: Literal["invoice", "four-source", "policy"], file_name: str) -> FileResponse:
    path = service.document_path(bucket, file_name)
    if path is None:
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์ตัวอย่างที่ขอ")
    media_type = "application/pdf"
    return FileResponse(path, media_type=media_type, filename=path.name, content_disposition_type="inline")


@app.get("/api/uploads/{upload_id}")
def uploaded_document(upload_id: str) -> Response:
    stored = UPLOADED_DOCUMENTS.get(upload_id)
    if stored is None:
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์ที่อ่านไว้ใน session นี้")
    return Response(stored["content"], media_type=stored["media_type"],
                    headers={"Content-Disposition": "inline"})


def _foundry_error(exc: Exception, operation: str) -> HTTPException:
    if isinstance(exc, ValueError):
        return HTTPException(
            status_code=503,
            detail=f"ยังเรียกใช้{operation}ไม่ได้ กรุณาตรวจการตั้งค่า Foundry ฝั่ง backend",
        )
    return HTTPException(
        status_code=502,
        detail=f"เรียกใช้{operation}ไม่สำเร็จ กรุณาตรวจการเชื่อมต่อ Foundry แล้วลองใหม่",
    )


@app.post("/api/extract")
async def extract_invoice(
    file: Annotated[UploadFile, File()],
    document_type: Annotated[Literal["invoice", "tax_invoice"], Form()] = "invoice",
) -> dict:
    file_name = Path(file.filename or "").name
    suffix = Path(file_name).suffix.lower()
    expected_type = ALLOWED_UPLOADS.get(suffix)
    if expected_type is None or file.content_type != expected_type:
        raise HTTPException(status_code=400, detail="รองรับเฉพาะไฟล์ PDF, PNG หรือ JPEG ที่ชนิดไฟล์ตรงกัน")

    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="ไฟล์มีขนาดเกิน 20 MB")

    with tempfile.TemporaryDirectory(prefix="ap-verify-") as directory:
        upload_path = Path(directory) / f"document{suffix}"
        upload_path.write_bytes(content)
        try:
            invoice, layout = workshop_api.extract_invoice_with_evidence(upload_path)
        except (ValueError, RuntimeError, TimeoutError, OSError, APIError) as exc:
            raise _foundry_error(exc, "การอ่านเอกสาร OCR/AI") from exc

    extracted = InvoiceData.model_validate({
        key: value for key, value in invoice.items() if not key.startswith("_")
    }).model_dump(mode="json")
    upload_id = uuid4().hex
    evidence = service.layout_evidence(
        layout,
        file_name=file_name,
        document_type=document_type,
        is_pdf=suffix == ".pdf",
    )
    field_sources = {}
    for key, value in extracted.items():
        if key == "lines":
            for index, line in enumerate(value):
                for field_name, field_value in line.items():
                    path = f"lines[{index}].{field_name}"
                    field_sources[path] = {
                        "kind": "ocr",
                        "label": "อ่านจากไฟล์ด้วย OCR/AI",
                        "file_name": file_name,
                        "field_path": path,
                        "original_value": field_value,
                        "page_notice": evidence["source"]["page_notice"],
                    }
        elif key != "lines":
            field_sources[key] = {
                "kind": "ocr",
                "label": "อ่านจากไฟล์ด้วย OCR/AI",
                "file_name": file_name,
                "field_path": key,
                "original_value": value,
                "page_notice": evidence["source"]["page_notice"],
            }
    UPLOADED_DOCUMENTS[upload_id] = {
        "content": content,
        "media_type": expected_type,
        "source": evidence["source"],
        "field_sources": field_sources,
        "layout_evidence": evidence,
        "invoice": extracted,
    }
    return {
        "invoice": extracted,
        "source": evidence["source"],
        "upload_id": upload_id,
        "document_url": f"/api/uploads/{upload_id}",
        "field_sources": field_sources,
        "layout_evidence": evidence,
    }


def _chat_sources(review: dict | None) -> list[dict]:
    if review is None:
        return []
    sources = []
    if review.get("source"):
        sources.append({
            "kind": review["source"]["kind"],
            "file": review["source"].get("file") or review["source"].get("file_name"),
            "json_key": review["source"].get("json_key"),
            "field_sources": [
                {"path": path, **source}
                for path, source in review["field_sources"].items()
            ],
            "page_notice": review["source"].get("pdf_page_notice") or review["source"].get("page_notice"),
        })
    sources.extend({
        "kind": "database_query",
        "sql": query["sql"],
        "parameters": query["parameters"],
        "row_count": query["row_count"],
        "rows": query["rows"],
    } for query in review["queries"])
    return sources


def _apply_user_edits(review: dict, edited_fields: list[str]) -> None:
    for path in edited_fields:
        original = review["field_sources"].get(path)
        if original is None:
            continue
        if original.get("kind") == "user_edited":
            continue
        if path.startswith("lines["):
            match = re.fullmatch(r"lines\[(\d+)\]\.([A-Za-z_]+)", path)
            if match:
                index, key = int(match.group(1)), match.group(2)
                lines = review["invoice"].get("lines") or []
                current = lines[index].get(key) if index < len(lines) else None
            else:
                current = None
        else:
            current = review["invoice"].get(path)
        review["field_sources"][path] = {
            "kind": "user_edited",
            "label": "แก้ไขโดยผู้ใช้",
            "file_name": original.get("file_name") or original.get("file"),
            "field_path": path,
            "original_value": original.get("original_value"),
            "current_value": current,
            "original_source": original,
            "page_notice": original.get("page_notice"),
        }


def _changed_fields(original: dict, current: dict) -> set[str]:
    changed = {
        key for key in set(original) | set(current)
        if key != "lines" and original.get(key) != current.get(key)
    }
    original_lines = original.get("lines") or []
    current_lines = current.get("lines") or []
    for index in range(max(len(original_lines), len(current_lines))):
        old_line = original_lines[index] if index < len(original_lines) else {}
        new_line = current_lines[index] if index < len(current_lines) else {}
        for key in set(old_line) | set(new_line):
            if old_line.get(key) != new_line.get(key):
                changed.add(f"lines[{index}].{key}")
    return changed


@app.post("/api/chat")
def chat(request: ChatRequest) -> dict:
    history = [message.model_dump() for message in request.history]
    try:
        route = workshop_api.route_chat(request.question, history)
        if route == "out_of_scope":
            return {"route": route, "answer": "แชตนี้ช่วยอธิบายหลักฐานและกฎ workshop เท่านั้น ไม่อนุมัติหรือจ่ายเงินจริง"}
        if route == "clarify":
            return {"route": route, "answer": "กรุณาระบุว่าต้องการถามคิว รายการตรวจ กฎ หรือข้อมูลย้อนหลัง"}
        if route == "policy":
            answer = workshop_api.ask_policy(request.question, history)
            marker = "\n\nแหล่งอ้างอิง:\n"
            answer_text, references_text = (
                answer.split(marker, 1) if marker in answer else (answer, "")
            )
            references = [
                line.removeprefix("- ").strip()
                for line in references_text.splitlines()
                if line.strip() and "ไม่พบแหล่งอ้างอิงในคำตอบ" not in line
            ]
            return {
                "route": route,
                "answer": answer_text,
                "sources": [
                    {
                        "kind": "policy",
                        "file": reference.split(",", 1)[0].strip(),
                        "page_notice": reference,
                    }
                    for reference in references
                ],
            }

        selected_review = None
        if route == "review_item":
            if request.upload_id and request.review_file_name:
                raise HTTPException(status_code=400, detail="เลือกแหล่งเอกสารได้ครั้งละหนึ่งรายการ")
            if request.review_file_name and request.review_file_name not in service.ground_truth():
                raise HTTPException(status_code=404, detail="ไม่พบรายการตรวจที่เลือก")
            if request.invoice:
                invoice = request.invoice.model_dump(mode="json")
                if request.review_file_name:
                    original = service._without_private_fields(
                        service.ground_truth()[request.review_file_name]
                    )
                    undeclared_changes = _changed_fields(original, invoice) - set(request.edited_fields)
                    if undeclared_changes:
                        raise HTTPException(
                            status_code=400,
                            detail="พบข้อมูลที่แก้ไขแต่ไม่มีที่มากำกับ กรุณาตรวจแหล่งข้อมูลก่อนถามแชต",
                        )
                    selected_review = service.get_review(request.review_file_name, invoice)
                else:
                    uploaded = UPLOADED_DOCUMENTS.get(request.upload_id or "")
                    if request.upload_id and uploaded is None:
                        raise HTTPException(status_code=404, detail="ไม่พบหลักฐาน OCR ใน session นี้")
                    if uploaded:
                        undeclared_changes = _changed_fields(
                            uploaded["invoice"], invoice
                        ) - set(request.edited_fields)
                        if undeclared_changes:
                            raise HTTPException(
                                status_code=400,
                                detail="พบข้อมูลที่แก้ไขแต่ไม่มีที่มากำกับ กรุณาตรวจแหล่งข้อมูลก่อนถามแชต",
                            )
                    selected_review = service.verify_custom(invoice)
            elif request.review_file_name:
                selected_review = service.get_review(request.review_file_name)
            else:
                return {"route": route, "answer": "กรุณาเลือกรายการในคิวก่อนถามเกี่ยวกับผลตรวจ"}
            if selected_review is None:
                raise HTTPException(status_code=404, detail="ไม่พบรายการตรวจที่เลือก")
            if request.upload_id:
                uploaded = UPLOADED_DOCUMENTS.get(request.upload_id)
                if uploaded is None:
                    raise HTTPException(status_code=404, detail="ไม่พบหลักฐาน OCR ใน session นี้")
                selected_review["source"] = uploaded["source"]
                selected_review["field_sources"] = uploaded["field_sources"]
                selected_review["layout_evidence"] = uploaded["layout_evidence"]
            _apply_user_edits(selected_review, request.edited_fields)

        queue = service.list_reviews() if route in {"review_queue", "data"} else []
        historical_data = service.historical_comparison() if route == "data" else None
        context = {
            "route": route,
            "review": selected_review,
            "queue": queue,
            "historical_example": historical_data,
        }
        answer = workshop_api.explain_with_evidence(request.question, context, history)
        if route == "review_queue":
            sources = [{
                "kind": "verification_result",
                "file": "data/invoices/ground_truth.json",
                "json_key": item["file_name"],
                "field_sources": [{
                    "path": "verification.outcome",
                    "kind": "verification_result",
                    "label": "ผลที่ได้จาก verify_invoice",
                    "original_value": item["outcome"],
                }],
            } for item in queue]
        elif route == "data" and historical_data is not None:
            sources = _chat_sources(historical_data)
            sources.extend({
                "kind": "sample_json",
                "file": document["file"],
                "json_key": Path(document["file"]).name,
                "field_sources": [{
                    "path": key,
                    "kind": "sample_json",
                    "label": document["label"],
                    "original_value": value,
                } for key, value in document["json"].items()],
                "page_notice": document["page_notice"],
            } for document in historical_data["source_documents"])
        else:
            sources = _chat_sources(selected_review)
        return {
            "route": route,
            "answer": answer,
            "sources": sources,
            "evidence_scope": "คำตอบอธิบายจากหลักฐานที่แนบในคำขอนี้เท่านั้น",
        }
    except HTTPException:
        raise
    except (ValueError, RuntimeError, TimeoutError, OSError, APIError) as exc:
        raise _foundry_error(exc, "แชต AI") from exc
