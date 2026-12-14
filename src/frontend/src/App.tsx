import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest, jsonRequest } from "./api";
import { labels } from "./labels";
import type {
  ChatMessage,
  ChatResponse,
  DashboardData,
  ExtractResponse,
  FieldSource,
  HistoricalResponse,
  InvoiceData,
  InvoiceLine,
  QueryEvidence,
  ReviewListItem,
  ReviewResponse,
} from "./types";

type Tab = "dashboard" | "review" | "historical" | "chat";
type EditableHeaderKey = Exclude<keyof InvoiceData, "lines">;
type DocumentViewer = { title: string; url: string };

const HEADER_FIELDS: { key: EditableHeaderKey; label: string; kind?: "number" | "date" }[] = [
  { key: "invoice_number", label: labels.queue.number },
  { key: "invoice_date", label: labels.queue.documentDate, kind: "date" },
  { key: "due_date", label: labels.queue.dueDate, kind: "date" },
  { key: "po_number", label: labels.queue.poNumber },
  { key: "vendor_name", label: labels.queue.vendorName },
  { key: "vendor_tax_id", label: labels.queue.vendorTaxId },
  { key: "buyer_name", label: labels.queue.buyerName },
  { key: "buyer_tax_id", label: labels.queue.buyerTaxId },
  { key: "subtotal", label: labels.queue.subtotal, kind: "number" },
  { key: "vat", label: labels.queue.vat, kind: "number" },
  { key: "total", label: labels.queue.totalAmount, kind: "number" },
  { key: "currency", label: labels.queue.currency },
];
const MONEY_FIELDS = new Set(["subtotal", "vat", "total", "unit_price", "amount"]);
const CALCULATION_MONEY_FIELDS = new Set([
  "absolute_difference",
  "amount_thb",
  "allowed_difference",
  "difference",
  "expected_subtotal",
  "expected_vat",
  "invoice_subtotal",
  "invoice_vat",
  "absolute_tolerance_thb",
]);
const QUERY_MONEY_FIELDS = new Set([
  "amount",
  "debit_amount",
  "gross_amount",
  "net_paid",
  "subtotal",
  "total_amount",
  "unit_price",
  "vat_amount",
  "wht_amount",
]);
const HISTORICAL_AMOUNT_LABELS: Set<string> = new Set([
  labels.queue.subtotal,
  labels.queue.vat,
  labels.queue.totalAmount,
]);

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return labels.queue.noValue;
  if (typeof value === "number") {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function displayMoney(value: unknown, currency?: string): string {
  if (typeof value !== "number") return displayValue(value);
  const amount = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return currency ? `${amount} ${currency}` : amount;
}

function isMoneyField(field: string): boolean {
  return MONEY_FIELDS.has(field);
}

function displayCalculationValue(key: string, value: unknown): string {
  if (CALCULATION_MONEY_FIELDS.has(key)) {
    return displayMoney(value, "THB");
  }
  return displayValue(value);
}

function displayQueryValue(value: unknown, column: string, row: Record<string, unknown>): string {
  if (QUERY_MONEY_FIELDS.has(column)) {
    return displayMoney(value, String(row.currency ?? row.bank_currency ?? "THB"));
  }
  return displayValue(value);
}

function calculationFieldName(key: string): string {
  const known = labels.calculationFields as Record<string, string>;
  return known[key] ?? key;
}

function isValueRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldValue(invoice: InvoiceData | Record<string, unknown> | null, path: string): unknown {
  if (!invoice) return undefined;
  const lineMatch = /^lines\[(\d+)\]\.([A-Za-z_]+)$/.exec(path);
  if (lineMatch) {
    const line = (invoice as InvoiceData).lines?.[Number(lineMatch[1])];
    return line?.[lineMatch[2] as keyof InvoiceLine];
  }
  return (invoice as Record<string, unknown>)[path];
}

function sourceName(source: FieldSource | undefined): string {
  if (!source) return labels.common.unknown;
  if (source.kind === "user_edited") return labels.queue.sourceEdited;
  if (source.kind === "ocr") return labels.queue.sourceOcr;
  return labels.queue.sourceJson;
}

function outcomeText(outcome: string): string {
  if (outcome === "APPROVED") return labels.passedWorkshop;
  if (outcome === "ON HOLD") return labels.common.hold;
  if (outcome === "REJECTED") return labels.common.reject;
  return labels.common.unknown;
}

function statusText(status: string): string {
  if (status === "PASS") return labels.common.pass;
  if (status === "HOLD") return labels.common.hold;
  if (status === "REJECT") return labels.common.reject;
  return labels.common.unknown;
}

function asNumber(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function displayDifference(value: number): string {
  const formatted = displayMoney(value);
  return value > 0 ? `+${formatted}` : formatted;
}

function ErrorMessage({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return <div className="error-message" role="alert">{message}</div>;
}

function Loading({ label = labels.common.loading }: { label?: string }) {
  return <div className="loading" role="status"><span className="spinner" />{label}</div>;
}

function OutcomeBadge({ outcome }: { outcome: string }) {
  const style = outcome === "APPROVED" ? "good" : outcome === "ON HOLD" ? "hold" : "bad";
  return (
    <span className={`badge ${style}`}>
      {outcomeText(outcome)} <code>{outcome}</code>
    </span>
  );
}

function EvidenceQuery({
  query,
  index,
}: {
  query: QueryEvidence;
  index: number;
}) {
  return (
    <details className="query-card" id={`query-${index}`}>
      <summary>{labels.queue.queryEvidence} #{index + 1}</summary>
      <div className="query-content">
        <p className="info-note">
          {query.purpose === "verify_invoice"
            ? labels.queue.verifyQueryPurpose
            : query.purpose === "source_detail"
              ? labels.queue.detailQueryPurpose
              : labels.queue.historicalQueryPurpose}
        </p>
        <h4>{labels.queue.sql}</h4>
        <pre className="sql">{query.sql}</pre>
        <p><strong>{labels.queue.parameters}:</strong> <code>{JSON.stringify(query.parameters)}</code></p>
        <p><strong>{labels.queue.rowCount}:</strong> {query.row_count ?? labels.common.unknown}</p>
        <h4>{labels.queue.rows}</h4>
        {query.rows.length === 0 ? (
          <p className="muted">{labels.historical.noRows}</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead><tr>{query.columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
              <tbody>
                {query.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {query.columns.map((column) => (
                      <td key={column}>{displayQueryValue(row[column], column, row)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}

function SourceLabel({ source }: { source?: FieldSource }) {
  if (!source) return <span className="source-label muted">{labels.common.unknown}</span>;
  return (
    <span className={`source-label ${source.kind}`}>
      {sourceName(source)}
      {source.kind === "sample_json" && source.field_path
        ? <code>{source.file} · {source.json_key} · {source.field_path}</code>
        : null}
      {source.kind === "ocr" && source.file_name ? <code>{source.file_name}</code> : null}
      {source.kind === "user_edited" && source.original_source
        ? <small>{labels.queue.originalValue}: {displayValue(source.original_value)} · {sourceName(source.original_source)}</small>
        : null}
    </span>
  );
}

function App() {
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [reviewData, setReviewData] = useState<ReviewResponse | null>(null);
  const [verificationData, setVerificationData] = useState<ReviewResponse | null>(null);
  const [invoice, setInvoice] = useState<InvoiceData | null>(null);
  const [fieldSources, setFieldSources] = useState<Record<string, FieldSource>>({});
  const [layoutEvidence, setLayoutEvidence] = useState<ExtractResponse["layout_evidence"] | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [uploadedDocumentUrl, setUploadedDocumentUrl] = useState<string | null>(null);
  const [documentType, setDocumentType] = useState<"invoice" | "tax_invoice">("invoice");
  const [isStale, setIsStale] = useState(false);
  const [historical, setHistorical] = useState<HistoricalResponse | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [documentViewer, setDocumentViewer] = useState<DocumentViewer | null>(null);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const pendingCount = useRef(0);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const runApi = useCallback(async <T,>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T | undefined> => {
    pendingCount.current += 1;
    setPending((current) => ({ ...current, [key]: true }));
    setErrors((current) => ({ ...current, [key]: null }));
    try {
      return await operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : labels.common.loadError;
      setErrors((current) => ({ ...current, [key]: message }));
      return undefined;
    } finally {
      pendingCount.current = Math.max(0, pendingCount.current - 1);
      if (pendingCount.current === 0) setPending({});
      else setPending((current) => ({ ...current, [key]: false }));
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    const data = await runApi("dashboard", () => apiRequest<DashboardData>("/api/dashboard"));
    if (data) setDashboard(data);
  }, [runApi]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages, pending.chat]);

  async function openReview(fileName: string) {
    setSelectedFileName(fileName);
    setActiveTab("review");
    setInvoice(null);
    setReviewData(null);
    setVerificationData(null);
    setLayoutEvidence(null);
    setUploadId(null);
    setUploadedDocumentUrl(null);
    setIsStale(false);
    setChatMessages([]);
    const data = await runApi(
      "review",
      () => apiRequest<ReviewResponse>(`/api/reviews/${encodeURIComponent(fileName)}`),
    );
    if (!data) return;
    setReviewData(data);
    setVerificationData(data);
    setInvoice(data.invoice);
    setFieldSources(data.field_sources);
  }

  function markEdited(path: string, value: unknown) {
    setFieldSources((current) => {
      const existing = current[path];
      const originalSource =
        existing?.kind === "user_edited" ? existing.original_source : existing;
      const originalValue =
        existing?.kind === "user_edited"
          ? existing.original_value
          : existing?.original_value ?? fieldValue(invoice, path);
      return {
        ...current,
        [path]: {
          kind: "user_edited",
          label: labels.queue.sourceEdited,
          field_path: path,
          current_value: value,
          original_value: originalValue,
          original_source: originalSource,
          page_notice: existing?.page_notice ?? existing?.original_source?.page_notice,
        },
      };
    });
    setIsStale(true);
  }

  function updateHeader(key: EditableHeaderKey, rawValue: string, kind?: "number" | "date") {
    if (!invoice) return;
    const value = kind === "number" ? asNumber(rawValue) : rawValue || null;
    setInvoice((current) => current ? { ...current, [key]: value } : current);
    markEdited(key, value);
  }

  function updateLine(index: number, key: "quantity" | "unit_price", rawValue: string) {
    if (!invoice) return;
    const value = asNumber(rawValue);
    const updated: InvoiceLine[] = invoice.lines.map((line, lineIndex) =>
      lineIndex === index ? { ...line, [key]: value } : line,
    );
    setInvoice((current) => current ? { ...current, lines: updated } : current);
    markEdited(`lines[${index}].${key}`, value);
  }

  async function verifyCurrentInvoice() {
    if (!invoice) return;
    const data = await runApi("verify", () =>
      apiRequest<ReviewResponse>("/api/verify", jsonRequest("POST", { invoice })),
    );
    if (!data) return;
    setVerificationData(data);
    setIsStale(false);
  }

  async function extractFile(file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    form.append("document_type", documentType);
    const data = await runApi("extract", () =>
      apiRequest<ExtractResponse>("/api/extract", { method: "POST", body: form }),
    );
    if (!data) return;
    const sources = Object.fromEntries(
      Object.entries(data.field_sources).map(([path, source]) => [
        path,
        { ...source, original_value: fieldValue(data.invoice, path) },
      ]),
    );
    setSelectedFileName(null);
    setReviewData(null);
    setVerificationData(null);
    setInvoice(data.invoice);
    setFieldSources(sources);
    setLayoutEvidence(data.layout_evidence);
    setUploadId(data.upload_id);
    setUploadedDocumentUrl(data.document_url);
    setIsStale(false);
    setChatMessages([]);
    const firstPage = data.layout_evidence.pages.find((page) => page.page_number !== null)?.page_number;
    setDocumentViewer({
      title: data.source.file_name,
      url: data.document_url + (firstPage ? `#page=${firstPage}` : ""),
    });
  }

  async function loadHistorical() {
    const data = await runApi("historical", () => apiRequest<HistoricalResponse>("/api/historical"));
    if (data) setHistorical(data);
  }

  async function sendChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = chatInput.trim();
    if (!question) return;
    if ((selectedFileName || uploadId) && isStale) {
      setErrors((current) => ({ ...current, chat: labels.chat.stale }));
      return;
    }
    if ((selectedFileName || uploadId) && !verificationData) {
      setErrors((current) => ({ ...current, chat: labels.chat.selectReview }));
      return;
    }
    const previous = chatMessages;
    setChatMessages([...previous, { role: "user", content: question }]);
    setChatInput("");
    const response = await runApi("chat", () =>
      apiRequest<ChatResponse>("/api/chat", jsonRequest("POST", {
        question,
        history: previous.slice(-10).map(({ role, content }) => ({ role, content })),
        review_file_name: selectedFileName ?? undefined,
        invoice: invoice && verificationData ? invoice : undefined,
        upload_id: uploadId ?? undefined,
        edited_fields: Object.entries(fieldSources)
          .filter(([, source]) => source.kind === "user_edited")
          .map(([path]) => path),
      })),
    );
    if (response) {
      setChatMessages((current) => [...current, {
        role: "assistant",
        content: response.answer,
        sources: response.sources,
        evidence_scope: response.evidence_scope,
      }]);
    }
  }

  const reviewResult = verificationData ?? reviewData;
  const currentPdfUrl = uploadedDocumentUrl
    ? uploadedDocumentUrl
    : selectedFileName
      ? `/api/documents/invoice/${encodeURIComponent(selectedFileName)}`
      : null;
  const actualPage = layoutEvidence?.pages.find((page) => page.page_number !== null)?.page_number;
  const currentPdfUrlWithPage =
    currentPdfUrl && actualPage ? `${currentPdfUrl}#page=${actualPage}` : currentPdfUrl;

  function openPolicy(page: number | null) {
    const base = "/api/documents/policy/Contoso_AP_Invoice_Policy.pdf";
    setDocumentViewer({
      title: labels.queue.ruleSection,
      url: page ? `${base}#page=${page}` : base,
    });
  }

  function renderSourceEvidence(path: string) {
    const source = fieldSources[path];
    const value = fieldValue(invoice, path);
    return (
      <div className="field-evidence" key={path}>
        <div>
          <code>{path}</code>
          <strong>
            {isMoneyField(path.split(".").pop() ?? path)
              ? displayMoney(value, invoice?.currency ?? undefined)
              : displayValue(value)}
          </strong>
        </div>
        <SourceLabel source={source} />
        {source?.kind === "user_edited" ? (
          <small className="muted">
            {labels.queue.currentValue}: {displayValue(value)} · {labels.queue.originalValue}: {displayValue(source.original_value)}
          </small>
        ) : null}
      </div>
    );
  }

  function renderChecks() {
    if (!reviewResult) return null;
    return (
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>{labels.queue.verification}</h2>
            <p className="muted">{labels.noApproval}</p>
          </div>
          <OutcomeBadge outcome={reviewResult.verification.outcome} />
        </div>
        {isStale ? <div className="warning-banner">{labels.queue.changed}</div> : null}
        <div className="check-list">
          {reviewResult.checks.map((check) => (
            <details className="check-card" key={`${check.id}-${check.section}`}>
              <summary>
                <span className={`status-dot ${check.status.toLowerCase()}`} />
                <span>{check.label_th}</span>
                <span className="check-section">{labels.sectionPrefix} {check.section}</span>
                <span className={`small-badge ${check.status.toLowerCase()}`}>{statusText(check.status)}</span>
              </summary>
              <div className="check-body">
                <p>{check.explanation_th}</p>
                {check.rule_metadata ? (
                  <div className="rule-box">
                    <p><strong>{labels.queue.rule}:</strong> {check.rule_metadata.formula_th}</p>
                    <p><strong>{labels.queue.status}:</strong> {check.rule_metadata.criteria_th}</p>
                    {check.rule_metadata.threshold ? (
                      <p className="muted">
                        {labels.queue.source}: <code>{JSON.stringify(check.rule_metadata.threshold)}</code>
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {check.calculation ? (
                  <div className="calculation-values">
                    {isValueRecord(check.calculation.inputs) ? (
                      <div>
                        <strong>{labels.calculationInputs}</strong>
                        {Object.entries(check.calculation.inputs).map(([key, value]) => (
                          <p key={key}>{calculationFieldName(key)}: {displayCalculationValue(key, value)}</p>
                        ))}
                      </div>
                    ) : null}
                    {isValueRecord(check.calculation.values) ? (
                      <div>
                        <strong>{labels.calculationValues}</strong>
                        {Object.entries(check.calculation.values).map(([key, value]) => (
                          <p key={key}>{calculationFieldName(key)}: {displayCalculationValue(key, value)}</p>
                        ))}
                      </div>
                    ) : null}
                    {isValueRecord(check.calculation.thresholds) ? (
                      <div>
                        <strong>{labels.queue.rule}</strong>
                        {Object.entries(check.calculation.thresholds).map(([key, value]) => (
                          <p key={key}>{calculationFieldName(key)}: {displayCalculationValue(key, value)}</p>
                        ))}
                      </div>
                    ) : null}
                    {!isValueRecord(check.calculation.inputs) &&
                    !isValueRecord(check.calculation.values) &&
                    !isValueRecord(check.calculation.thresholds) ? (
                      <pre className="json-block">{JSON.stringify(check.calculation, null, 2)}</pre>
                    ) : null}
                  </div>
                ) : null}
                <h4>{labels.queue.comparedValues}</h4>
                {check.source_fields.map(renderSourceEvidence)}
                {check.query_indices.length > 0 ? (
                  <div className="evidence-link-list">
                    {check.query_indices.map((index) => (
                      <button
                        key={index}
                        className="link-button"
                        onClick={() => {
                          const element = document.getElementById(`query-${index}`);
                          if (element instanceof HTMLDetailsElement) element.open = true;
                          element?.scrollIntoView({ behavior: "smooth", block: "center" });
                        }}
                      >
                        {labels.queue.queryEvidence} #{index + 1}
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="policy-citation">
                  <strong>{labels.queue.ruleSection} {check.section}</strong>
                  <span>{check.policy.file}</span>
                  <span>{check.policy.page_notice}</span>
                  <button className="link-button" onClick={() => openPolicy(check.policy.pages[0] ?? null)}>
                    {labels.common.open}
                  </button>
                </div>
                <details className="original-detail">
                  <summary>{labels.queue.originalRuleDetail}</summary>
                  <p>{check.original_detail}</p>
                </details>
              </div>
            </details>
          ))}
        </div>
        {reviewResult.verification.lines.length > 0 ? (
          <div className="comparison-block">
            <h3>{labels.queue.lines}</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{labels.queue.itemCode}</th>
                    <th>{labels.invoicePrice}</th>
                    <th>{labels.poPrice}</th>
                    <th>{labels.percentageDifference}</th>
                    <th>{labels.invoiceVersusReceived}</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewResult.verification.lines.map((line, index) => (
                    <tr key={`${line.item}-${index}`}>
                      <td><code>{line.item}</code></td>
                      <td>{displayMoney(line.inv_price, invoice?.currency ?? undefined)}</td>
                      <td>{displayMoney(line.po_price, invoice?.currency ?? undefined)}</td>
                      <td>{line.price_var_pct > 0 ? "+" : ""}{displayValue(line.price_var_pct)}%</td>
                      <td>{displayValue(line.inv_qty)} / {displayValue(line.received)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">
              {labels.queue.sourceRows}: {labels.sourceRowsNote}
            </p>
          </div>
        ) : null}
      </section>
    );
  }

  function renderReviewEditor() {
    if (!invoice) return null;
    return (
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>{labels.queue.invoiceFields}</h2>
            <p className="muted">
              {fieldSources.invoice_number
                ? sourceName(fieldSources.invoice_number)
                : labels.queue.sourceEdited}
            </p>
          </div>
          <button className="primary-button" onClick={() => void verifyCurrentInvoice()} disabled={pending.verify}>
            {pending.verify ? labels.queue.verifying : labels.queue.verify}
          </button>
        </div>
        <ErrorMessage message={errors.verify} />
        {isStale ? <div className="warning-banner">{labels.queue.changed}</div> : null}
        <div className="field-grid">
          {HEADER_FIELDS.map(({ key, label, kind }) => (
            <label className="editable-field" key={key}>
              <span>{label}</span>
              <input
                type={kind === "date" ? "date" : kind === "number" ? "number" : "text"}
                step={kind === "number" ? "0.01" : undefined}
                value={invoice[key] === null ? "" : String(invoice[key] ?? "")}
                onChange={(event) => updateHeader(key, event.target.value, kind)}
              />
              <SourceLabel source={fieldSources[key]} />
            </label>
          ))}
        </div>
        {invoice.lines.length > 0 ? (
          <div className="comparison-block">
            <h3>{labels.queue.lines}</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{labels.queue.lineNo}</th>
                    <th>{labels.queue.itemCode}</th>
                    <th>{labels.queue.quantity}</th>
                    <th>{labels.queue.unitPrice}</th>
                    <th>{labels.queue.source}</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.lines.map((line, index) => (
                    <tr key={`${line.line_no ?? index}-${line.item_code ?? ""}`}>
                      <td>{displayValue(line.line_no)}</td>
                      <td>{line.item_code ?? labels.queue.noValue}</td>
                      <td>
                        <input
                          aria-label={`${labels.queue.quantity} ${index + 1}`}
                          type="number"
                          step="0.01"
                          value={line.quantity ?? ""}
                          onChange={(event) => updateLine(index, "quantity", event.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={`${labels.queue.unitPrice} ${index + 1}`}
                          type="number"
                          step="0.01"
                          value={line.unit_price ?? ""}
                          onChange={(event) => updateLine(index, "unit_price", event.target.value)}
                        />
                      </td>
                      <td>
                        <SourceLabel source={fieldSources[`lines[${index}].unit_price`]} />
                        {fieldSources[`lines[${index}].quantity`]?.kind === "user_edited"
                          ? <SourceLabel source={fieldSources[`lines[${index}].quantity`]} />
                          : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </section>
    );
  }

  function renderReviewSource() {
    if (!invoice) return null;
    const sourceNotice = layoutEvidence?.source.page_notice
      ?? reviewData?.source?.pdf_page_notice
      ?? labels.queue.noPage;
    return (
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>{labels.queue.sourceFields}</h2>
            <p className="muted">{sourceNotice}</p>
          </div>
          {currentPdfUrl ? (
            <button
              className="secondary-button"
              onClick={() => setDocumentViewer({
                title: selectedFileName ?? layoutEvidence?.source.file_name ?? labels.queue.invoice,
                url: currentPdfUrlWithPage ?? currentPdfUrl,
              })}
            >
              {labels.queue.openPdf}
            </button>
          ) : null}
        </div>
        {!layoutEvidence && selectedFileName ? (
          <p className="info-note">{labels.queue.pdfReferenceOnly}</p>
        ) : null}
        {layoutEvidence ? (
          <div className="layout-evidence">
            <h3>{labels.queue.layoutEvidence}</h3>
            <p>
              {layoutEvidence.source.file_name} · {layoutEvidence.source.document_type === "invoice"
                ? labels.queue.invoiceType
                : labels.queue.taxInvoiceType} · {labels.queue.documentTypeSelected}
            </p>
            {layoutEvidence.pages.map((page, index) => (
              <div className="layout-page" key={index}>
                <strong>
                  {page.page_number === null
                    ? labels.queue.imageNoPage
                    : `${labels.queue.page} ${page.page_number}`}
                </strong>
                {page.width && page.height
                  ? <span>{displayValue(page.width)} × {displayValue(page.height)} {page.unit}</span>
                  : null}
              </div>
            ))}
            {layoutEvidence.paragraphs.map((paragraph, index) => (
              <article className="ocr-snippet" key={index}>
                <p>{paragraph.text ?? labels.queue.noValue}</p>
                {paragraph.regions.map((region, regionIndex) => (
                  <small key={regionIndex}>
                    {region.page_number === null
                      ? labels.queue.imageNoPage
                      : `${labels.queue.page} ${region.page_number}`}
                    {region.polygon ? ` · ${labels.queue.position}: ${JSON.stringify(region.polygon)}` : ""}
                  </small>
                ))}
              </article>
            ))}
            {layoutEvidence.paragraphs.length === 0 && layoutEvidence.markdown ? (
              <pre className="recognized-text">{layoutEvidence.markdown}</pre>
            ) : null}
          </div>
        ) : null}
        <div className="field-source-list">
          {Object.entries(fieldSources).map(([path, source]) => (
            <div className="field-source-row" key={path}>
              <code>{path}</code>
              <span>{isMoneyField(path.split(".").pop() ?? path)
                ? displayMoney(fieldValue(invoice, path), invoice.currency ?? undefined)
                : displayValue(fieldValue(invoice, path))}</span>
              <SourceLabel source={source} />
              {source.page_notice ? <small>{source.page_notice}</small> : null}
            </div>
          ))}
        </div>
      </section>
    );
  }

  function renderQueries(queries: QueryEvidence[] | undefined) {
    if (!queries) return null;
    return (
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>{labels.queue.queryEvidence}</h2>
            <p className="muted">{reviewResult?.database.label}</p>
          </div>
        </div>
        {queries.map((query, index) => <EvidenceQuery query={query} index={index} key={`${index}-${query.sql}`} />)}
      </section>
    );
  }

  function renderDashboard() {
    if (!dashboard) {
      return (
        <div className="page-stack">
          {pending.dashboard ? <Loading /> : <ErrorMessage message={errors.dashboard} />}
          {!pending.dashboard ? (
            <button className="secondary-button" onClick={() => void loadDashboard()}>{labels.common.retry}</button>
          ) : null}
        </div>
      );
    }
    return (
      <div className="page-stack">
        <section className="page-title">
          <div>
            <p className="eyebrow">{labels.brand}</p>
            <h1>{labels.dashboard.title}</h1>
            <p>{labels.dashboard.subtitle}</p>
          </div>
          <button className="secondary-button" onClick={() => void loadDashboard()} disabled={pending.dashboard}>
            {pending.dashboard ? labels.common.loading : labels.common.refresh}
          </button>
        </section>
        <ErrorMessage message={errors.dashboard} />
        <div className="context-banner">
          <strong>{labels.apContext}</strong>
          <span>{dashboard.notice}</span>
          <span>{labels.banner}</span>
        </div>
        <div className="metric-grid">
          <Metric label={labels.dashboard.total} value={dashboard.review_count} tone="neutral" />
          <Metric label={labels.dashboard.passed} value={dashboard.outcomes.APPROVED} tone="good" />
          <Metric label={labels.dashboard.hold} value={dashboard.outcomes["ON HOLD"]} tone="hold" />
          <Metric label={labels.dashboard.rejected} value={dashboard.outcomes.REJECTED} tone="bad" />
        </div>
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>{labels.dashboard.priorities}</h2>
              <p className="muted">{labels.queue.subtitle}</p>
            </div>
            <button className="primary-button" onClick={() => setActiveTab("review")}>
              {labels.tabs.review}
            </button>
          </div>
          {dashboard.reviews.filter((item) => item.needs_review).length === 0 ? <p>{labels.dashboard.empty}</p> : (
            <div className="review-list">
              {dashboard.reviews.filter((item) => item.needs_review).map((item) => (
                <ReviewListRow item={item} key={item.file_name} onOpen={() => void openReview(item.file_name)} />
              ))}
            </div>
          )}
        </section>
        <p className="footer-note">{labels.noApproval}</p>
      </div>
    );
  }

  function renderQueue() {
    return (
      <div className="page-stack">
        <section className="page-title">
          <div>
            <p className="eyebrow">{labels.tabs.review}</p>
            <h1>{labels.queue.title}</h1>
            <p>{labels.queue.subtitle}</p>
          </div>
        </section>
        <ErrorMessage message={errors.review} />
        <section className="panel upload-panel">
          <div>
            <h2>{labels.queue.uploadTitle}</h2>
            <p className="muted">{labels.queue.uploadHint}</p>
          </div>
          <div className="upload-controls">
            <label>
              <span>{labels.queue.documentType}</span>
              <select
                value={documentType}
                onChange={(event) => setDocumentType(event.target.value as "invoice" | "tax_invoice")}
              >
                <option value="invoice">{labels.queue.invoiceType}</option>
                <option value="tax_invoice">{labels.queue.taxInvoiceType}</option>
              </select>
            </label>
            <label className="file-picker">
              <span>{labels.queue.chooseFile}</span>
              <input
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                onChange={(event) => void extractFile(event.target.files?.[0])}
                disabled={pending.extract}
              />
            </label>
            {pending.extract ? <Loading label={labels.queue.extracting} /> : null}
            <ErrorMessage message={errors.extract} />
          </div>
        </section>
        <section className="panel">
          <div className="section-heading">
            <div>
              <h2>{labels.queue.choose}</h2>
              <p className="muted">{labels.queue.sourceJson}</p>
            </div>
          </div>
          {pending.dashboard && !dashboard ? <Loading /> : null}
          {dashboard?.reviews.map((item) => (
            <ReviewListRow
              item={item}
              key={item.file_name}
              selected={item.file_name === selectedFileName}
              onOpen={() => void openReview(item.file_name)}
            />
          ))}
          {!dashboard?.reviews.length ? <p>{labels.dashboard.empty}</p> : null}
        </section>
        {selectedFileName && reviewData ? (
          <section className="panel selected-file-banner">
            <div>
              <span className="eyebrow">{labels.queue.sourceJson}</span>
              <h2>{selectedFileName}</h2>
            </div>
            <OutcomeBadge outcome={reviewResult?.verification.outcome ?? reviewData.verification.outcome} />
          </section>
        ) : null}
        {invoice ? (
          <>
            {renderReviewEditor()}
            {renderReviewSource()}
            {renderChecks()}
            {renderQueries(reviewResult?.queries)}
          </>
        ) : pending.review ? <Loading /> : (
          <div className="empty-panel">{labels.queue.selectPrompt}</div>
        )}
      </div>
    );
  }

  function renderHistoricalSource(document: HistoricalResponse["source_documents"][number]) {
    const data = document.json;
    const isTax = document.document_type === labels.historical.taxInvoice;
    const fields: [string, unknown][] = [
      [labels.queue.number, data.invoice_number],
      ...(isTax ? [[labels.taxInvoiceNumber, data.tax_invoice_number] as [string, unknown]] : []),
      [labels.queue.poNumber, data.po_number],
      [labels.queue.documentDate, data.document_date],
      [labels.queue.buyerName, data.buyer_name],
      [labels.queue.buyerTaxId, data.buyer_tax_id],
      [labels.queue.vendorName, data.vendor_name],
      [labels.queue.vendorTaxId, data.vendor_tax_id],
      [labels.queue.subtotal, data.subtotal],
      [labels.queue.vat, data.vat],
      [labels.queue.totalAmount, data.total],
      [labels.queue.currency, data.currency],
    ];
    const pdfName = document.pdf_file.split("/").pop() ?? "";
    return (
      <article className="source-document-card" key={document.file}>
        <div className="section-heading">
          <div>
            <h3>{document.document_type}</h3>
            <SourceLabel source={{
              kind: "sample_json",
              label: document.label,
              file: document.file,
              json_key: document.file.split("/").pop(),
              field_path: labels.documentFieldsPath,
            }} />
          </div>
          <button
            className="link-button"
            onClick={() => setDocumentViewer({
              title: document.document_type,
              url: `/api/documents/four-source/${encodeURIComponent(pdfName)}`,
            })}
          >
            {labels.historical.openDocument}
          </button>
        </div>
        <p className="info-note">{labels.historical.docsFixture} · {document.page_notice}</p>
        <dl className="data-grid">
          {fields.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{HISTORICAL_AMOUNT_LABELS.has(name)
                ? displayMoney(value, String(data.currency ?? "THB"))
                : displayValue(value)}</dd>
            </div>
          ))}
        </dl>
        <details className="original-detail">
          <summary>{labels.queue.sourceFields}</summary>
          {Object.entries(data).map(([key, value]) => (
            <div className="json-source-row" key={key}>
              <code>{key}</code><span>{displayValue(value)}</span>
            </div>
          ))}
        </details>
      </article>
    );
  }

  function renderHistorical() {
    if (!historical) {
      return (
        <div className="page-stack">
          <section className="page-title">
            <div>
              <p className="eyebrow">{labels.tabs.historical}</p>
              <h1>{labels.historical.title}</h1>
              <p>{labels.historical.subtitle}</p>
            </div>
          </section>
          <ErrorMessage message={errors.historical} />
          {pending.historical ? <Loading /> : (
            <button className="primary-button" onClick={() => void loadHistorical()}>
              {labels.common.open}
            </button>
          )}
        </div>
      );
    }

    const payment = historical.payment_and_bank;
    const po = historical.purchase_order;
    return (
      <div className="page-stack">
        <section className="page-title">
          <div>
            <p className="eyebrow">{labels.tabs.historical}</p>
            <h1>{labels.historical.title}</h1>
            <p>{labels.historical.subtitle}</p>
          </div>
          <span className="badge hold">{labels.historical.badge}</span>
        </section>
        <div className="warning-banner">{labels.historical.noNewInvoice}</div>
        <p className="info-note">{historical.note}</p>
        {!historical.found ? <p className="empty-panel">{historical.message ?? labels.historical.noRows}</p> : null}
        {historical.found ? (
          <>
            <section className="panel">
              <div className="section-heading">
                <div>
                  <h2>{labels.historical.documents}</h2>
                  <p className="muted">{labels.historical.docsFixture}</p>
                </div>
              </div>
              <div className="three-source-grid">
                <article className="source-document-card">
                  <h3>{labels.historical.purchaseOrder}</h3>
                  {po ? (
                    <>
                      <dl className="data-grid">
                        <div><dt>{labels.queue.poNumber}</dt><dd>{po.po_number}</dd></div>
                        <div><dt>{labels.queue.documentDate}</dt><dd>{po.po_date}</dd></div>
                        <div><dt>{labels.queue.buyerName}</dt><dd>{labels.historical.noCustomerOnPo}</dd></div>
                        <div><dt>{labels.queue.vendorName}</dt><dd>{po.vendor_name}</dd></div>
                        <div><dt>{labels.queue.subtotal}</dt><dd>{displayMoney(po.subtotal_before_tax, po.currency)}</dd></div>
                        <div><dt>{labels.queue.lineAmountType}</dt><dd>{po.amount_type}</dd></div>
                      </dl>
                      <p className="calculation-note">
                        {labels.queue.calculated}: {po.calculation.formula}
                      </p>
                      <div className="table-scroll">
                        <table>
                          <thead><tr>
                            <th>{labels.queue.lineNo}</th><th>{labels.queue.itemCode}</th>
                            <th>{labels.queue.quantity}</th><th>{labels.queue.unitPrice}</th>
                            <th>{labels.queue.subtotal}</th>
                          </tr></thead>
                          <tbody>
                            {po.lines.map((line, index) => {
                              const quantity = Number(line.ordered_quantity ?? 0);
                              const price = Number(line.unit_price ?? 0);
                              return (
                                <tr key={index}>
                                  <td>{displayValue(line.line_no)}</td>
                                  <td><code>{displayValue(line.item_code)}</code></td>
                                  <td>{displayValue(quantity)}</td>
                                  <td>{displayMoney(price, po.currency)}</td>
                                  <td>{displayMoney(quantity * price, po.currency)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : <p>{labels.historical.noRows}</p>}
                </article>
                {historical.source_documents.map(renderHistoricalSource)}
              </div>
            </section>
            <section className="panel">
              <div className="section-heading">
                <div>
                  <h2>{labels.historical.afterPayment}</h2>
                  <p className="muted">{labels.historical.bankFixture}</p>
                </div>
              </div>
              {payment ? (
                <div className="two-source-grid">
                  <div className="source-document-card">
                    <h3>{labels.historical.payment}</h3>
                    <dl className="data-grid">
                      <div><dt>{labels.historical.paymentId}</dt><dd>{displayValue(payment.payment_id)}</dd></div>
                      <div><dt>{labels.historical.invoiceId}</dt><dd>{displayValue(payment.payment_invoice_id)}</dd></div>
                      <div><dt>{labels.queue.number}</dt><dd>{displayValue(payment.invoice_number)}</dd></div>
                      <div><dt>{labels.historical.paymentDate}</dt><dd>{displayValue(payment.payment_date)}</dd></div>
                      <div><dt>{labels.historical.netPaid}</dt><dd>{displayMoney(payment.net_paid, String(payment.currency ?? "THB"))}</dd></div>
                      <div><dt>{labels.queue.lineAmountType}</dt><dd>{labels.queue.calculated} · {labels.netAfterWht}</dd></div>
                    </dl>
                    <p className="source-row">
                      {labels.queue.source}: payments.net_paid · payment_id {displayValue(payment.payment_id)} · invoices.invoice_id {displayValue(payment.payment_invoice_id)}
                    </p>
                  </div>
                  <div className="source-document-card">
                    <h3>{labels.historical.bank}</h3>
                    <dl className="data-grid">
                      <div><dt>{labels.historical.statementId}</dt><dd>{displayValue(payment.statement_entry_id)}</dd></div>
                      <div><dt>{labels.historical.reference}</dt><dd>{displayValue(payment.payment_reference)}</dd></div>
                      <div><dt>{labels.historical.transactionDate}</dt><dd>{displayValue(payment.transaction_date)}</dd></div>
                      <div><dt>{labels.historical.debit}</dt><dd>{displayMoney(payment.debit_amount, String(payment.bank_currency ?? "THB"))}</dd></div>
                      <div><dt>{labels.queue.lineAmountType}</dt><dd>{labels.bankDebitAmountType}</dd></div>
                    </dl>
                    <p className="source-row">
                      {labels.queue.source}: bank_statement_entries.debit_amount · statement_entry_id {displayValue(payment.statement_entry_id)}
                    </p>
                  </div>
                </div>
              ) : <p className="empty-panel">{labels.historical.noRows}</p>}
              {historical.difference !== null ? (
                <div className="difference-card">
                  <span>{labels.historical.difference}</span>
                  <strong>{displayDifference(historical.difference)} THB</strong>
                  <code>{historical.difference_label}</code>
                  <p>{labels.historical.matchNote}</p>
                </div>
              ) : null}
              <p className="info-note">{historical.note}</p>
            </section>
          </>
        ) : null}
        <section className="panel">
          <h2>{labels.queue.queryEvidence}</h2>
          <p className="muted">{historical.database?.label}</p>
          {historical.queries.map((query, index) => (
            <EvidenceQuery query={query} index={index} key={`${index}-${query.sql}`} />
          ))}
        </section>
      </div>
    );
  }

  function renderChatSources(message: ChatMessage) {
    if (!message.sources?.length) {
      return <small className="muted">{labels.chat.noCitation}</small>;
    }
    return (
      <details className="chat-sources">
        <summary>{labels.chat.citations}</summary>
        {message.sources.map((source, index) => (
          <article className="chat-source" key={index}>
            {source.file ? <p><strong>{labels.common.file}:</strong> {source.file}</p> : null}
            {source.json_key ? <p><strong>{labels.queue.jsonField}:</strong> {source.json_key}</p> : null}
            {source.page_notice ? <p>{source.page_notice}</p> : null}
            {source.field_sources?.length ? (
              <div className="chat-field-sources">
                <strong>{labels.queue.sourceFields}</strong>
                {source.field_sources.map((field) => (
                  <p key={field.path}>
                    <code>{field.path}</code> · {field.label}
                    {field.kind === "user_edited"
                      ? ` · ${labels.queue.originalValue}: ${displayValue(field.original_value)}`
                      : ""}
                  </p>
                ))}
              </div>
            ) : null}
            {source.sql ? (
              <>
                <pre className="sql">{source.sql}</pre>
                <p>{labels.queue.parameters}: <code>{JSON.stringify(source.parameters)}</code></p>
                <p>{labels.queue.rowCount}: {source.row_count ?? labels.common.unknown}</p>
                <pre className="json-block">{JSON.stringify(source.rows, null, 2)}</pre>
              </>
            ) : null}
          </article>
        ))}
      </details>
    );
  }

  function renderChat() {
    return (
      <div className="page-stack chat-page">
        <section className="page-title">
          <div>
            <p className="eyebrow">{labels.tabs.chat}</p>
            <h1>{labels.chat.title}</h1>
            <p>{labels.chat.subtitle}</p>
          </div>
        </section>
        {(selectedFileName || uploadId) && isStale ? <div className="warning-banner">{labels.chat.stale}</div> : null}
        {(selectedFileName || uploadId) && !verificationData ? <div className="info-note">{labels.chat.selectReview}</div> : null}
        <div className="chat-window">
          {chatMessages.length === 0 ? <div className="chat-greeting">{labels.chat.greeting}</div> : null}
          {chatMessages.map((message, index) => (
            <article className={`chat-message ${message.role}`} key={index}>
              <span>{message.role === "user" ? labels.userRole : labels.chat.title}</span>
              <p>{message.content}</p>
              {message.evidence_scope ? <small>{message.evidence_scope}</small> : null}
              {message.role === "assistant" ? renderChatSources(message) : null}
            </article>
          ))}
          {pending.chat ? <Loading label={labels.chat.sending} /> : null}
          <div ref={chatEndRef} />
        </div>
        <ErrorMessage message={errors.chat} />
        <form className="chat-form" onSubmit={(event) => void sendChat(event)}>
          <textarea
            value={chatInput}
            onChange={(event) => setChatInput(event.target.value)}
            placeholder={labels.chat.placeholder}
            rows={3}
            maxLength={1000}
          />
          <button
            className="primary-button"
            type="submit"
            disabled={pending.chat || !chatInput.trim() || Boolean((selectedFileName || uploadId) && (isStale || !verificationData))}
          >
            {pending.chat ? labels.chat.sending : labels.chat.send}
          </button>
        </form>
        <p className="muted">{labels.chat.unsupported}</p>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-lockup">
          <span className="brand-icon" aria-hidden="true">C</span>
          <div><strong>{labels.brand}</strong><small>{labels.subtitle}</small></div>
        </div>
        <div className="header-note">{labels.noApproval}</div>
      </header>
      <nav className="main-nav" aria-label={labels.mainMenuAria}>
        {(Object.keys(labels.tabs) as Tab[]).map((tab) => (
          <button
            key={tab}
            className={activeTab === tab ? "active" : ""}
            onClick={() => {
              setActiveTab(tab);
              if (tab === "historical" && !historical) void loadHistorical();
            }}
          >
            {labels.tabs[tab]}
          </button>
        ))}
      </nav>
      <main>
        {activeTab === "dashboard" ? renderDashboard() : null}
        {activeTab === "review" ? renderQueue() : null}
        {activeTab === "historical" ? renderHistorical() : null}
        {activeTab === "chat" ? renderChat() : null}
      </main>
      {documentViewer ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setDocumentViewer(null)}>
          <section className="document-modal" role="dialog" aria-modal="true" aria-label={documentViewer.title} onClick={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div><strong>{documentViewer.title}</strong><small>{labels.common.file}</small></div>
              <button className="icon-button" aria-label={labels.common.close} onClick={() => setDocumentViewer(null)}>×</button>
            </div>
            <iframe src={documentViewer.url} title={documentViewer.title} />
          </section>
        </div>
      ) : null}
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <article className={`metric-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}

function ReviewListRow({
  item,
  onOpen,
  selected = false,
}: {
  item: ReviewListItem;
  onOpen: () => void;
  selected?: boolean;
}) {
  return (
    <article className={`review-row ${selected ? "selected" : ""}`}>
      <div className="review-main">
        <strong>{item.invoice_number}</strong>
        <span>{item.vendor_name}</span>
        <small>{labels.queue.sourceJson} · {item.file_name}</small>
      </div>
      <div className="review-amount">
        <strong>{displayMoney(item.total, item.currency)}</strong>
        <small>{labels.queue.total}</small>
      </div>
      <OutcomeBadge outcome={item.outcome} />
      <button className="secondary-button" onClick={onOpen}>{labels.dashboard.open}</button>
    </article>
  );
}

export default App;
