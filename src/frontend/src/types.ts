export interface InvoiceLine {
  line_no: number | null;
  item_code: string | null;
  description: string | null;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
}

export interface InvoiceData {
  invoice_number: string | null;
  invoice_date: string | null;
  due_date: string | null;
  po_number: string | null;
  vendor_name: string | null;
  vendor_tax_id: string | null;
  buyer_name: string | null;
  buyer_tax_id: string | null;
  bank_name: string | null;
  bank_account: string | null;
  currency: string | null;
  subtotal: number | null;
  vat: number | null;
  total: number | null;
  lines: InvoiceLine[];
}

export interface FieldSource {
  kind: "sample_json" | "ocr" | "user_edited";
  label: string;
  file?: string;
  file_name?: string;
  json_key?: string;
  field_path: string;
  original_value?: unknown;
  current_value?: unknown;
  original_source?: FieldSource;
  pdf_page?: number | null;
  page_notice?: string;
}

export interface QueryEvidence {
  purpose: string;
  sql: string;
  parameters: unknown[];
  columns: string[];
  row_count: number | null;
  rows: Record<string, unknown>[];
}

export interface CheckView {
  id: string;
  section: string;
  status: "PASS" | "HOLD" | "REJECT";
  label_th: string;
  explanation_th: string;
  calculation: Record<string, unknown> | null;
  rule_metadata: {
    formula_th: string;
    criteria_th: string;
    threshold: Record<string, string | number> | null;
  } | null;
  original_detail: string;
  source_fields: string[];
  query_indices: number[];
  policy: {
    file: string;
    section: string;
    pages: number[];
    page_notice: string;
  };
}

export interface Verification {
  invoice_number: string | null;
  outcome: "APPROVED" | "ON HOLD" | "REJECTED";
  approver: string;
  withholding_tax: {
    rate_pct: number;
    amount: number;
    net_payable: number;
  } | null;
  checks: {
    id: string;
    section: string;
    status: "PASS" | "HOLD" | "REJECT";
    detail: string;
  }[];
  lines: {
    line: number;
    item: string;
    inv_qty: number;
    received: number;
    inv_price: number;
    po_price: number;
    price_var_pct: number;
  }[];
}

export interface ReviewResponse {
  file_name: string;
  invoice: InvoiceData;
  verification: Verification;
  checks: CheckView[];
  queries: QueryEvidence[];
  field_sources: Record<string, FieldSource>;
  source: {
    kind: "sample_json";
    label: string;
    file: string;
    json_key: string;
    pdf_page_notice: string;
    ocr_performed: false;
  } | null;
  database: {
    label: string;
    file: string;
  };
}

export interface ReviewListItem {
  file_name: string;
  invoice_number: string;
  vendor_name: string;
  total: number;
  currency: string;
  outcome: Verification["outcome"];
  issue_count: number;
  needs_review: boolean;
  source_kind: "sample_json";
  historical: false;
}

export interface DashboardData {
  notice: string;
  review_count: number;
  outcomes: Record<Verification["outcome"], number>;
  reviews: ReviewListItem[];
}

export interface LayoutEvidence {
  source: {
    kind: "ocr";
    label: string;
    file_name: string;
    document_type: "invoice" | "tax_invoice";
    document_type_source: string;
    ocr_performed: true;
    page_notice: string;
  };
  markdown: string;
  pages: {
    page_number: number | null;
    width?: number;
    height?: number;
    unit?: string;
  }[];
  paragraphs: {
    text: string | null;
    regions: {
      page_number: number | null;
      polygon: number[] | null;
    }[];
  }[];
}

export interface ExtractResponse {
  invoice: InvoiceData;
  source: LayoutEvidence["source"];
  field_sources: Record<string, FieldSource>;
  layout_evidence: LayoutEvidence;
  upload_id: string;
  document_url: string;
}

export interface HistoricalResponse {
  invoice_number: string;
  found: boolean;
  historical_only?: true;
  source_documents: {
    document_type: string;
    file: string;
    pdf_file: string;
    kind: "sample_json";
    label: string;
    json: Record<string, unknown>;
    page_notice: string;
  }[];
  purchase_order: {
    po_number: string;
    po_date: string;
    vendor_name: string;
    vendor_tax_id: string;
    currency: string;
    subtotal_before_tax: number;
    amount_type: string;
    lines: Record<string, unknown>[];
    calculation: {
      label: string;
      formula: string;
      inputs: Record<string, unknown>[];
    };
  } | null;
  payment_and_bank: Record<string, unknown> | null;
  difference: number | null;
  difference_label: string;
  message: string | null;
  note?: string;
  queries: QueryEvidence[];
  database?: {
    label: string;
    file: string;
  };
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  sources?: {
    kind: string;
    file?: string;
    json_key?: string | null;
    field_sources?: {
      path: string;
      kind: string;
      label: string;
      file?: string;
      file_name?: string;
      field_path?: string;
      original_value?: unknown;
      current_value?: unknown;
      page_notice?: string;
    }[];
    page_notice?: string;
    sql?: string;
    parameters?: unknown[];
    row_count?: number | null;
    rows?: Record<string, unknown>[];
  }[];
  evidence_scope?: string;
}

export interface ChatResponse {
  route: string;
  answer: string;
  sources?: ChatMessage["sources"];
  evidence_scope?: string;
}
