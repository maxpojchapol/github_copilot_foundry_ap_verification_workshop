from __future__ import annotations

from datetime import date
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class InvoiceLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    line_no: int | None = None
    item_code: str | None = None
    description: str | None = None
    quantity: float | None = None
    unit_price: float | None = None
    amount: float | None = None


class InvoiceData(BaseModel):
    model_config = ConfigDict(extra="forbid")

    invoice_number: str | None = None
    invoice_date: str | None = None
    due_date: str | None = None
    po_number: str | None = None
    vendor_name: str | None = None
    vendor_tax_id: str | None = None
    buyer_name: str | None = None
    buyer_tax_id: str | None = None
    bank_name: str | None = None
    bank_account: str | None = None
    currency: str | None = None
    subtotal: float | None = None
    vat: float | None = None
    total: float | None = None
    lines: list[InvoiceLine] = Field(default_factory=list)

    @field_validator("invoice_date", "due_date")
    @classmethod
    def require_iso_date(cls, value: str | None) -> str | None:
        if value is not None:
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise ValueError("วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD")
            date.fromisoformat(value)
        return value


class VerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    invoice: InvoiceData


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=1000)
    history: list[ChatMessage] = Field(default_factory=list, max_length=10)
    review_file_name: str | None = None
    invoice: InvoiceData | None = None
    upload_id: str | None = None
    edited_fields: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("question")
    @classmethod
    def question_must_not_be_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("ต้องระบุคำถาม")
        return value.strip()
