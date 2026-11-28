SPEC.md — PS-1 Automated Invoice Processing System
Read this file before every task. If a task conflicts with this file, stop and ask. 0. Locked Decisions
Topic Decision
Deployment Render, native Node runtime. No Dockerfile unless the native build fails on the SQLite binary.
LLM models Default primary gemini-3.8-flash, fallback gemini-3.7-flash, configurable through environment variables. Verify availability and SDK options against the official Gemini API documentation before implementation; startup logs selected model IDs. Keep model-specific options in one small config map only if required.
Weak duplicate window 7 days (duplicate_window_days). Recurring monthly invoices must not be flagged.
Tax ID mismatch Edit distance 0 = pass, 1 = warn (likely misread), 2+ = fail → Flag for review. A missing invoice tax ID triggers Request info; an invoice tax ID that cannot be verified against a matched vendor record (vendor has no stored tax ID) triggers Flag for review.
Vendor matching Exact/alias matches are accepted. A similarity score strictly greater than 0.80 is accepted as a probable match. A score of 0.80 or lower is flagged (lookalike or unknown). If multiple candidates score above 0.80 and the top score does not lead the runner-up by at least vendor_match_ambiguity_margin (0.05), flag as ambiguous rather than guessing.
Unknown vendor Flag for review (not Reject). Only blocked vendors, exact duplicates, and non-positive invoice totals (<= 0) are hard-rejected.
Request info gate Missing or ambiguous required information triggers Request info. Model confidence alone drives UI warnings, never the outcome.
PO reference Mandatory. V1 supports exactly one PO reference per invoice. No implied PO matching. Missing PO reference → Request info; unrecognised, closed, expired, wrong-vendor, or multiple PO references → Flag for review.
Currency Required. Never assume USD when missing. Missing currency → Request info. V1 supports USD only; any other currency is flagged, not converted.
Invoice amount Final invoice total is compared with the PO total. total_cents <= 0 → Reject; total_cents <= po.total_cents → pass; above PO total but <= 2% tolerance cap → warn (approve with visible note); above 2% cap → Flag for review.
Concurrency One global in-process queue, concurrency 1, for the whole pipeline. UI shows a queued state.
Money Integer cents everywhere (_\_cents). Unit prices are scaled integers (_\_e4 = dollars × 10,000). Tolerances are in basis points (\*\_bps).
Line-item matching Exact normalized description match first; otherwise token similarity must be at least 0.80. If multiple PO lines are plausible and the best candidate does not lead by at least 0.05, flag rather than guess. Aggregate quantities mapped to the same PO line before checking remaining quantity.
Extra charges A small hardcoded keyword list in one config file identifies shipping/freight/handling/etc. lines. These lines are excluded from PO item matching but remain included in the final invoice total. They are not configurable in Tier 1.
Demo data Pre-warmed history uses vendors, POs, and invoice numbers disjoint from the 8 test scenarios.

1. Goal
   Build a live, runnable Accounts Payable invoice-processing application for an AP clerk at Meridian Ops Inc. (USD buyer) reviewing vendor PDF invoices.

Done means (Tier 1 MVP):

- A clerk uploads a vendor invoice PDF, or picks a bundled sample, and watches an 8-stage pipeline run in real time over Server-Sent Events (SSE), with replay of completed stages and a heartbeat.
- Gemini extracts structured fields from digital or scanned PDFs. Deterministic code validates them against seeded Vendor and Purchase Order (PO) data using integer-cent math and produces an auditable decision: Approve, Flag for review, Reject, or Request info. Gemini then writes a plain-English explanation.
- Every run stores a full stage-by-stage audit log, viewable in a split-screen Run Detail page (PDF beside extracted fields, matching and PO ledger, rule checklist, stage timeline) and summarised on a Dashboard.
- Verification is two separate checks:
  1. npm run scenarios: resets the database, runs all 8 scenarios in order from recorded extraction fixtures, and asserts exact expected decisions and reasons. No network calls.
  2. npm run check-extraction: runs live Gemini extraction on the committed test PDFs and compares the output with ground_truth.json, including tax IDs, invoice numbers, totals, and line items.
- All 8 scenarios work on the deployed Render URL, and a cold start shows a populated dashboard.
  Tier 2 (only after Tier 1 is deployed and passing):

1. Vendor email draft for Request info (optionally Flag for review), with template fallback.
2. Human review queue with approve/reject override and note.
3. Settings page backed by the settings table.
4. Stack and Engineering Guardrails

- Runtime: Node.js 24, pinned via engines in root package.json, .nvmrc = 24, and NODE_VERSION=24 on Render.
- Monorepo: /shared, /server, /client. Root scripts: dev (both apps), check (typecheck + lint + tests + build).
  - shared/src/: Zod schemas and types for ExtractedInvoice, NormalisedInvoice, RuleResult, StageOutput, Decision, and API response shapes. Server and client both import from here; the client never redefines them.
  - server/src/{routes,services,pipeline,rules,db,config}; client/src/{pages,components,lib}.
- Backend: Express, TypeScript (strict: true), tsx for dev, zod, multer, cors, dotenv. Latest stable versions. No ORM.
- Database: SQLite via better-sqlite3, WAL mode, typed repository functions; no SQL outside server/src/db/. Use the latest stable release and require at least v12 (older majors lack Node 24 prebuilt binaries). Verify install and a test open on Node 24 in the first two prompts.
- LLM: Official @google/genai SDK. Model names come from GEMINI_MODEL and GEMINI_FALLBACK_MODEL. Fallback is used on rate limits and 5xx errors. Check the SDK docs for current parameter names; paste the official example into the prompt rather than relying on memory.
- Frontend: React, Vite, TypeScript, React Router, Tailwind CSS. Clean light fintech look, neutral greys, one accent colour, four distinct accessible status badges. No state management library.
- Streaming: GET /api/runs/:id/events. Headers: Content-Type: text/event-stream, Cache-Control: no-cache, X-Accel-Buffering: no, res.flushHeaders(). On connect, replay persisted stage events in order; if the run is already finished, send the final event and close. Assign deterministic event IDs per run (stage index plus started/completed phase; reserve the next ID for run_completed or run_failed) and honour Last-Event-ID on reconnect. The client must apply replayed stage events idempotently. Send a : ping comment every 15 seconds.
- Tests and fixtures: Vitest. A dev-only generator in server/scripts/generate-invoices (devDependencies only) emits PDFs, scenarios.json, and ground_truth.json to server/test-invoices/. Commit the PDFs. Never regenerate PDFs after recording fixtures (new bytes mean a new hash and a cache miss).
- Fixtures: npm run record-fixtures runs live Gemini once on the committed PDFs and writes server/test-invoices/fixtures/<sha256>.json. Verify against ground_truth.json before committing. Fixtures are loaded into extraction_cache on boot and by the scenario runner. Each fixture records the extraction_version it was made with.

3. Principles
1. Gemini reads and explains; deterministic code decides. Gemini does PDF extraction, the plain-English explanation, and the Tier 2 email. Vendor matching, PO matching, arithmetic, duplicate detection, risk score, and the final outcome are plain TypeScript with zero LLM calls.
1. Never fabricate. Missing or illegible fields return found: false, value: null. Ambiguous dates are never guessed; they are preserved as raw strings during extraction and flagged as ambiguous during normalisation.
1. Integer money. Amounts are integer cents (_\_cents); unit prices are integers scaled by 10,000 (_\_e4); tolerances are basis points (\*\_bps). No floating-point comparison of money.
1. Run every rule. Missing data never crashes or short-circuits a later stage. Every rule evaluates with explicit null handling and records evidence.
1. Inject the clock. Rules take an asOf ISO date (default: current UTC date). Tests pass a fixed value.
1. Serialize ledger state. One global queue (concurrency 1) runs pipelines so parallel uploads cannot race on PO billing.
1. Auditability. Each stage stores a safe structured input snapshot, output, timing, and errors. Do not persist secrets or raw PDF bytes in stage logs. Each run stores the settings it used.
1. Independent rules. Every rule receives the required structured pipeline context, handles nulls explicitly, and does not rely on another rule having executed first. The decision stage aggregates results only after all rules finish.
1. Demo resilience. Extraction is cached by (file_hash, extraction_version). Explanations fall back to a template when Gemini fails.
1. Entities
   vendors
   id (e.g. VND-001), name, normalized_name, aliases (JSON array), tax_id (nullable, stored normalised), status (approved | blocked), created_at.
   purchase_orders
   id (e.g. PO-2026-1001), vendor_id, currency (default USD), line_items (JSON: { line_number, description, quantity, unit_price_e4, amount_cents }), subtotal_cents, tax_cents, total_cents, valid_from, valid_until (ISO dates), status (open | closed), created_at.

"Expired" is derived (asOf > valid_until), never stored. Billed-to-date, remaining balance, and remaining quantity per line are computed from qualifying runs.
ExtractedInvoice (in shared/)

- Wrapped top-level fields — each is { value: T | null, found: boolean, confidence: 0..1 }:
  - vendor_name (string)
  - vendor_address (string)
  - vendor_tax_id (string)
  - invoice_number (string)
  - invoice_date (string — exact printed date text, e.g. "2026-11-10", "Nov 10, 2026", or "04/05/2026", never silently guessed)
  - due_date (string — exact printed date text)
  - currency (string — printed currency code or symbol, never inferred when absent)
  - subtotal (number)
  - tax_amount (number)
  - tax_rate (number)
  - total (number)
- po_references: string[] (authoritative PO field; all distinct PO numbers explicitly printed anywhere on the document, deduplicated after normalization; empty if none. Never silently choose one when multiple distinct references exist. A single usable PO is derived only when this array has exactly one entry).
- line_items: flat array { description: string, quantity: number | null, unit_price: number | null, amount: number } (unwrapped to keep the Gemini schema compact).
- consistency_evidence: Array<{ type: 'conflicting_totals' | 'conflicting_dates' | 'written_vs_numeric_total'; printed_values: string[]; excerpts: string[] }> (default []; exact printed candidate values and short supporting excerpts only. Gemini must not assert a contradiction without evidence. TypeScript independently compares parseable numeric totals and dates. A written-vs-numeric amount is flagged only when a deterministic amount-words parser confidently verifies the mismatch; otherwise it is a warning for manual verification).
  NormalisedInvoice (in shared/)
  Adds:
- Integer money: subtotal_cents, tax_cents, total_cents, and per-line unit_price_e4 and amount_cents.
- Normalised identifiers: vendor_name_norm, vendor_tax_id_norm, invoice_number_norm, po_reference_norm (derived only when exactly one PO reference exists), po_references_norm (string[]), currency_iso (string | null).
- Deterministic date parsing: invoice_date_iso (YYYY-MM-DD | null), invoice_date_ambiguous (boolean), due_date_iso (YYYY-MM-DD | null), due_date_ambiguous (boolean).
- Normalisation and validation evidence: notes: string[] (e.g., "invoice_number matched PO reference") and consistency_findings (deterministically verified contradictions plus any written-vs-numeric mismatch that a supported parser can verify).
  runs
  id, status (queued | running | completed | failed), origin (upload | sample | seed), file_name, file_path, file_hash, vendor_id, vendor_name_norm (stored for duplicate lookup when vendor_id is null), po_id, invoice_number_norm, invoice_date, invoice_total_cents, decision, risk_score (0–100), decision_reasons (JSON array of { signal_id, tier, severity, summary }, all triggered signals, not only the winning one), billed_lines (JSON array { po_line_number, quantity, amount_cents }, written at decision time), explanation, vendor_email_draft (T2), reviewer_decision (approved | rejected | null) (T2), reviewer_note (T2), reviewed_at (T2), settings_snapshot (JSON), error_message, created_at, completed_at.

Qualifying run (counts toward PO billing):
(decision = 'Approve' AND reviewer_decision IS NOT 'rejected') OR reviewer_decision = 'approved'.
stage_logs
id, run_id, stage (intake | extraction | normalisation | vendor_check | po_match | rules | decision | explanation), status (running | success | failed | skipped), input (safe structured JSON snapshot; no secrets or raw PDF bytes), output (JSON), error, started_at, ended_at, duration_ms.
Supporting Tables

- extraction_cache: file_hash, extraction_version, model, extracted_json, created_at (primary key on (file_hash, extraction_version)).
- settings: key (PK), value (JSON), updated_at.

5. Pipeline Stages
   Stages run in order. Each writes a running row, updates it on completion, and emits SSE events (stage_started, stage_completed, run_completed, run_failed). A system failure (corrupt, empty, or password-protected PDF; Gemini outage after retry and fallback) marks that stage failed, remaining stages skipped, and the run failed. Missing or low-confidence invoice data is not a failure: the pipeline continues through all 8 stages.
1. intake (deterministic): Check %PDF- magic bytes, MIME type, non-empty content, size limit (max_upload_size_mb, read from settings by both multer and this stage), page limit (max_pages); compute SHA-256. Store each accepted upload under a server-controlled UUID filename inside server/data/uploads/; never use the client filename as a filesystem path. Preserve the original filename only as display metadata. Keep files for the lifetime of their run; demo reset may delete upload-origin files but must preserve bundled sample and seed PDFs.
1. extraction (Gemini): Look up (file_hash, extraction_version) in extraction_cache unless bypassed. Otherwise send the PDF inline with a strict JSON schema matching ExtractedInvoice. Validate with Zod; retry once, feeding the validation error back; use the fallback model on rate limits or 5xx. Throw ExtractionError if still failing. The extraction prompt lives in its own file and states:
   - Extract only what is printed; never infer or guess missing values.
   - Return dates as exact printed strings (do not guess MM/DD vs DD/MM).
   - Return invoice_number only when explicitly labelled as an invoice number.
   - Populate po_references with every distinct PO number printed on the invoice rather than silently picking one.
   - Populate consistency_evidence only with exact printed candidate values and short excerpts that appear contradictory; never invent evidence from low confidence. TypeScript independently verifies parseable numeric totals and dates.
1. normalisation (deterministic):
   - Trim strings; convert money to integer cents (_\_cents) and unit prices to _\_e4.
   - Parse invoice_date and due_date deterministically to YYYY-MM-DD only when unambiguous (ISO YYYY-MM-DD, named month like Nov 10, 2026, or numeric A/B/YYYY where one component is > 12). When both day and month components are <= 12 (e.g., 04/05/2026), set _\_iso = null and _\_ambiguous = true.
   - invoice*number_norm: uppercase, remove whitespace and punctuation (-, /, ., *), strip leading zeros from the final run of digits only. (Accepted risk: 1-23 and 12-3 both become 123; mitigated because an exact duplicate also requires the same total.)
   - po_references_norm (deduplicated authoritative array), po_reference_norm (set only when exactly one reference exists), vendor_tax_id_norm (alphanumeric uppercase), vendor_name_norm (lowercase, strip punctuation and recognized trailing legal suffixes only: Inc, LLC, Ltd, Pvt Ltd, Private Limited, Corp, Co). Never remove suffix tokens from the middle of a name.
   - PO-collision guard: if invoice_number_norm equals any entry in po_references_norm, set invoice_number.found = false, invoice_number_norm = null, and add a note ("invoice_number matched PO reference").
   - Consistency verification: compare parseable printed numeric total candidates and date candidates deterministically. Preserve raw evidence. Flag only verified contradictions. If a written amount cannot be confidently parsed, record a warning rather than a confirmed contradiction.
   - Currency: normalize explicit ISO codes directly. For symbols, $ maps to USD only because the demo buyer and seeded POs are USD; treat this as a demo assumption. Recognize € → EUR, £ → GBP, and ₹ → INR. Never infer a missing currency; if currency.found = false, leave currency_iso = null.
1. vendor_check (deterministic): Compare vendor_name_norm against vendors and aliases using a token-aware similarity (Dice on bigrams or normalized Levenshtein; choose one, document the choice, and unit-test it). Do not use raw Jaro-Winkler.
   - Missing vendor name → missing.
   - A unique exact name or alias match on a blocked vendor → blocked.
   - A unique exact name or alias match on an approved vendor → exact_or_alias_match.
   - If the same exact normalized name/alias belongs to multiple vendor records, return ambiguous; do not select one. An exact-match collision does not automatically cause rejection.
   - Multiple approved candidates score > vendor_match_probable_threshold (0.80) AND (top_score - runner_up_score) < vendor_match_ambiguity_margin (0.05) → ambiguous (do not pick one; return top candidates with scores; triggers Flag for review).
   - Single clear top candidate with score > 0.80 → probable_match (or blocked if that matched vendor is blocked).
   - Top score <= 0.80 and >= vendor_match_lookalike_threshold (0.65) → lookalike (return closest approved vendor + score; triggers Flag for review).
   - Top score < 0.65 → unknown (return closest approved vendor + score if any; triggers Flag for review).
1. po_match (deterministic):
   - A PO reference is mandatory; no implied PO matching or guessing is permitted.
   - po_references_norm is authoritative. If its length is 0 → missing (triggers Request info).
   - If its length is greater than 1 → multiple_references (return all references; triggers Flag for review).
   - If its length is exactly 1, derive po_reference_norm from that entry and look it up in purchase_orders:
     - Not in DB → not_found.
     - po.status === 'closed' → closed.
     - asOf > po.valid_until → expired.
     - Vendor matched confidently (exact_or_alias_match or probable_match) AND po.vendor_id !== matched_vendor.id → belongs_to_other_vendor.
     - Vendor not confidently matched (lookalike, unknown, ambiguous, missing) → return found with a note naming the PO's registered vendor (vendor outcome independently remains flagged/missing).
     - Otherwise → found.
1. rules (deterministic): Run all 12 rules below; never stop at the first failure. Each returns { id, name, status: 'pass' | 'warn' | 'fail', severity, detail, evidence }.
1. decision (deterministic): Apply Section 6, compute the risk score, store all triggered signals in decision_reasons, and write billed_lines.
1. explanation (Gemini): Receives only structured stage and rule outputs, never the PDF. Writes a short summary for an AP clerk: what happened, why (citing exact rule and stage IDs), and what to do next. Cannot change the decision. Must surface secondary signals, including fraud signals when the winning outcome is Request info. Template fallback on failure. For lookalike, ambiguous vendor, or tax_id_match fail it advises verifying vendor details with the registered vendor; for Request info it lists exact missing or ambiguous fields; for a PO overrun it names prior invoices, PO total, billed-to-date, and overrun.
   Rules (Stage 6)
1. required_fields: Required fields are vendor_name, vendor_tax_id, invoice_number, invoice_date, po_references (at least one reference is required; multiple references are handled by po_match and flagged), currency, and total.
   - Any required field with found === false, OR invoice_date_ambiguous === true, OR currency_iso === null → fail (triggers Request info). For PO references, an empty po_references_norm is missing and triggers Request info; more than one reference does not fail this rule and is handled by po_match = multiple_references → Flag for review.
   - Any present required field with confidence < low_confidence_threshold → warn (never fail by confidence alone).
1. positive_amount: If total_cents === null → warn ("total missing; handled by required_fields"). If total_cents <= 0 → fail (triggers Tier 1 Reject). Otherwise → pass.
1. invoice_consistency: Checks consistency_evidence and consistency_findings. TypeScript independently compares parseable numeric total candidates and date candidates. A verified contradiction → fail (triggers Flag for review) with exact values and excerpts. An unparseable written-vs-numeric amount or unsupported model suspicion → warn, not fail. Empty evidence → pass. Never invents contradictions from low confidence.
1. line_items_sum: No line items or subtotal_cents === null → warn (cannot verify). Otherwise require |sum(line_items.amount_cents) - subtotal_cents| <= tax_rounding_tolerance_cents → pass, else fail. If tax is embedded (no separate tax, and line sum equals total_cents within tolerance) → pass with note.
1. tax_arithmetic: subtotal_cents === null or total_cents === null → warn. If tax is explicitly present (including explicit zero), require |(subtotal_cents + tax_cents) - total_cents| <= tax_rounding_tolerance_cents, else fail. If tax is absent and |subtotal_cents - total_cents| <= tax_rounding_tolerance_cents, → pass with note "tax not separately stated or may be embedded". If tax is absent and subtotal differs from total, → warn ("tax amount unavailable; arithmetic cannot be verified"); never calculate using a null tax amount.
1. tax_id_match:
   - Missing invoice tax ID → warn ("handled by required_fields").
   - Vendor unmatched (lookalike, unknown, ambiguous, missing) → warn ("vendor unmatched; tax ID could not be verified").
   - Matched vendor has no stored tax_id (vendor.tax_id === null) → fail (triggers Flag for review: "supplied tax ID cannot be verified against vendor record").
   - Both exist: Levenshtein edit distance 0 → pass; <= tax_id_warn_distance (1) → warn ("possible misread"); >= 2 → fail (triggers Flag for review).
1. amount_vs_po: If no usable PO (po_match !== 'found') or total_cents === null or total_cents <= 0 → warn (skipped; upstream signal governs outcome). Otherwise compare the final invoice total (after discounts and including shipping/handling/extra charges) against the PO:
   - po_cap_cents = po.total_cents + round(po.total_cents \* tolerance_bps / 10000).
   - total_cents <= po.total_cents → pass (partial billing and discounts allowed).
   - total_cents <= po_cap_cents → warn (approves with visible warning if no higher-priority trigger).
   - total_cents > po_cap_cents → fail (triggers Flag for review).
1. line_items_vs_po: If no usable PO (po_match !== 'found') → warn (skipped). Otherwise evaluate each invoice line:
   - Extra-charge lines: A line whose lowercased description matches any keyword in the hardcoded EXTRA_CHARGE_KEYWORDS constant in server/src/config/extra-charge-keywords.ts (default: shipping, freight, handling, delivery, surcharge, packaging) is classified as an extra charge—it is recorded in evidence and does not fail line matching; its amount is checked via the final total in amount_vs_po and cumulative_billing.
   - Ordinary item lines: First try exact normalized description matching. If none exists, use token Jaccard similarity with a minimum score of 0.80. If multiple PO lines are plausible and the best candidate does not lead the runner-up by at least 0.05, mark the line ambiguous and fail the rule rather than guessing. Each invoice line maps to at most one PO line.
     - Missing unit price (unit_price_e4 === null) → fail.
     - Unit price must be <= po_unit_price_e4 + round(po_unit_price_e4 \* tolerance_bps / 10000) (one-sided upward cap so discounted unit prices pass).
     - Aggregate quantities from all invoice lines mapped to the same PO line, then compare the aggregate with the remaining PO line quantity (po_line.quantity minus quantities in billed_lines of qualifying runs). Null quantity skips that line's quantity check with a note; do not guess a quantity.
     - Unrecognised or ambiguous ordinary item line, unit price above cap, or aggregate excess quantity → fail (triggers Flag for review).
1. cumulative_billing: If no usable PO (po_match !== 'found') or total_cents === null → warn (skipped). Sum of invoice_total_cents across qualifying prior runs on this PO plus current total_cents:
   - <= po.total_cents → pass.
   - <= po_cap_cents → warn.
   - > po_cap_cents → fail (triggers Flag for review).
   - Always outputs the prior-invoice ledger (run_id, invoice_number, amount_cents) and remaining balance.
1. date_validity: Using injected asOf:
   - Missing or ambiguous invoice_date → warn ("handled by required_fields").
   - invoice_date_iso > asOf → fail (future-dated invoice → Flag for review).
   - If PO is present and (invoice_date_iso < po.valid_from or invoice_date_iso > po.valid_until) → fail (outside PO validity window → Flag for review).
   - If no usable PO (and date is not in the future) → warn.
   - Otherwise → pass.
1. duplicate_detection: Compare with prior runs (other than this run) whose decision is Approve, Flag for review, or Reject, plus any run with reviewer_decision = 'rejected'. Exclude Request info and Failed runs unless explicitly reviewer-rejected. Match vendors using one shared helper: if both records have non-null vendor_id values, they match only when the IDs are equal. If either record has a null vendor_id, compare vendor_name_norm only when both names are non-empty. Never match null or empty values. This permits comparison when one run has a vendor_id and the other does not without conflating two different registered vendor IDs.
   - Exact (fail): same vendor, same non-null invoice_number_norm, and same invoice_total_cents → Tier 1 Reject.
   - Suspected (warn): same vendor and same non-null invoice_number_norm with a different total; OR same vendor, identical non-null invoice_total_cents, and both invoice dates are non-null and within duplicate_window_days (7 days) → Tier 3 Flag for review.
   - Always return the matching prior run_id.
1. currency_match:
   - Missing currency (currency_iso === null) → warn ("handled by required_fields").
   - Non-USD currency (currency_iso !== 'USD') → fail (triggers Flag for review).
   - If PO is present and currency_iso !== po.currency → fail (triggers Flag for review).
   - Otherwise → pass.
1. Decision Table and Precedence
   Precedence, highest first: Reject > Request info > Flag for review > Approve.

The decision stage records every triggered signal in decision_reasons, not only the winning tier.
Tier Outcome Triggers
1 Reject vendor_check = blocked; OR duplicate_detection = exact (fail); OR positive_amount = fail (total_cents !== null && total_cents <= 0).
2 Request info required_fields = fail (any of the 7 required fields is missing or ambiguous, including vendor_name, vendor_tax_id, invoice_number, invoice_date, no PO reference, currency, or total); OR the PDF has no usable invoice data. Multiple PO references are handled separately by po_match and trigger Flag for review, not Request info.
3 Flag for review Any of: vendor_check is lookalike, unknown, or ambiguous; invoice_consistency = fail; tax_id_match = fail; duplicate_detection = warn (suspected); po_match is not_found, closed, expired, belongs_to_other_vendor, or multiple_references; amount_vs_po = fail; cumulative_billing = fail; line_items_vs_po = fail; line_items_sum = fail; tax_arithmetic = fail; date_validity = fail; or currency_match = fail.
4 Approve None of the above. Invoices at or below the PO amount approve; invoices above the PO amount but within the 2% tolerance approve with a visible warning. Low-confidence fields and other warning-level results do not independently prevent approval.

Risk score (0–100, capped; informational only): Implement as one pure function with unit tests. Assign the listed weight to each distinct triggered signal_id once; do not double-count a signal because it appears in both a rule result and a decision reason. Use the highest applicable specific weight for a signal. Add the generic +10 warning weight only for warning signals without a specific weight. Sum distinct weights and cap at 100. The score must never change the decision.

Weights: blocked vendor, exact duplicate, or non-positive total +90; lookalike/ambiguous vendor or tax ID mismatch +75; unknown vendor +60; cumulative overrun or amount outside tolerance +45; invoice contradiction, tax arithmetic, line-items sum, or wrong-vendor PO +40; missing/ambiguous critical field +35; missing, invalid, closed, expired, or multiple-reference PO +30; suspected duplicate +30; date, line-item, or currency failure +25; otherwise-unweighted warning +10. 7. Test Pack (8 Scenarios, 10 PDFs)
Isolation rule: Every scenario has its own approved vendor and dedicated PO, except 4a–4c (one shared PO) and 5 (deliberately reuses Scenario 1). Scenario PO windows run 2026-01-01 to 2027-12-31; invoice dates fall between 2026-10-01 and 2026-11-25 (never in the future). The generator prints valid tax IDs, USD currency, unambiguous dates, and PO references on every otherwise complete invoice and emits ground_truth.json.

# Scenario Vendor & PO Setup Expected

1 Happy path Vendor A / PO-2026-1001 Explicit single PO, exact vendor/tax ID match, exact amount, itemised layout, tax separated, USD printed Approve
2 Near tolerance + shipping Vendor B / PO-2026-1002 Quantities and unit prices match PO; adds a clearly labelled Shipping & Handling line equal to +1.5% of PO total so final total is +1.5% (inside 2% cap; also exercises extra-charge rule) Approve (with variance note)
3 Outside tolerance Vendor C / PO-2026-1003 Quantities equal PO; unit prices +6% above PO so final total is +6% (exceeds 2% cap) Flag for review
4a Split PO, invoice 1 Vendor D / PO-2026-1004 PO is 100 units at $100.00, tax-exempt ($10,000; cap $10,200). Bills 40 units ($4,000) Approve
4b Split PO, invoice 2 Vendor D / PO-2026-1004 Bills 35 units ($3,500), a different amount from 4a on purpose Approve
4c Split PO, invoice 3 Vendor D / PO-2026-1004 Bills 30 units ($3,000): cumulative $10,500 exceeds the $10,200 cap and the 25 remaining units Flag for review
5 Duplicate resubmission Vendor A / PO-2026-1001 Same invoice number and total as Scenario 1; different layout and bytes Reject (links to Scenario 1 run)
6 Scanned, missing fields Vendor F / PO-2026-1005 Image-only PDF, rotated and noisy, no selectable text; invoice number absent; all other required fields (including the PO reference, tax ID, and USD) are printed. This tests OCR plus the missing-invoice-number gate. Request info
7 Missing PO reference Vendor E / PO-2026-1006 Otherwise complete invoice from Vendor E (PO-2026-1006 exists in DB), but no PO reference printed on the invoice Request info
8 Lookalike vendor Impersonating Vendor G / PO-2026-1007 Dedicated approved Vendor G owns PO-2026-1007. Fake vendor name tuned against the real similarity function to score in [0.65, 0.80] against Vendor G and is not in the vendor list; prints all 7 required fields (including a dummy tax ID, USD, unambiguous date, invoice number, and PO-2026-1007) so Request info does not preempt Flag for review Flag for review (impersonation alert naming Vendor G)

Focused unit-test matrix (not additional demo scenarios): test blocked vendor; missing invoice tax ID; vendor record with null tax ID; tax ID edit distances 0, 1, and 2; closed/expired/wrong-vendor PO; multiple PO references; ambiguous/future invoice dates; non-USD currency; zero/negative total; suspected duplicate; missing unit price; missing quantity; exact-alias collision; duplicate comparison across matched/unmatched vendor records; line-description ambiguity; multiple invoice lines aggregating to excess PO quantity; and PO-collision guard. Add precedence tests: blocked vendor + missing invoice number → Reject; unknown vendor + missing invoice number → Request info; suspected duplicate + missing invoice number → Request info; exact duplicate + missing invoice number → Reject.

Additional reference records (for unit tests and Reference Data page): one blocked vendor, one closed PO, one PO with valid_until in the past, and one approved vendor record with tax_id: null for the unverified-tax-ID case.

Pre-warmed history: 8–12 seed runs (origin = 'seed') stored in server/data/seed_runs.json using disjoint vendors (VND-101…), POs (PO-2026-2001…), and invoice numbers prefixed HIST-, covering all four outcomes and spread over recent days. None share a vendor, PO, or invoice number with the 8 scenarios. Include at least one prior rejected invoice for duplicate-history testing. Point seed runs at 1–2 lightweight static PDFs emitted by the generator (e.g., history-sample.pdf) so opening any pre-warmed row in Run Detail displays a real PDF with no 404. 8. Config
The settings table is the single source of truth for tunable business settings, is seeded on boot, and is snapshotted on every run. Every table key is read by at least one rule or stage. Extra-charge keywords are a hardcoded constant in server/src/config/extra-charge-keywords.ts, not a Tier 1 database setting.
Key Default Meaning
tolerance_bps 200 2.00%; final amount vs PO, cumulative cap, unit-price upward cap
tax_rounding_tolerance_cents 1 tax_arithmetic and line_items_sum
duplicate_window_days 7 Weak duplicate window
low_confidence_threshold 0.75 UI warning badge and warn only
vendor_match_probable_threshold 0.80 Strictly greater than this score (> 0.80) is accepted as probable match
vendor_match_lookalike_threshold 0.65 Below this score is unknown; both lookalike and unknown are flagged
vendor_match_ambiguity_margin 0.05 Minimum lead required over runner-up when multiple vendors score > 0.80
tax_id_warn_distance 1 Edit distance that warns; larger fails
max_upload_size_mb 10 Multer and intake
max_pages 10 intake

Environment variables (ship .env.example):
GEMINI_API_KEY (git-ignored from the first commit), GEMINI_MODEL, GEMINI_FALLBACK_MODEL, PORT (default 3001; honour Render's value), DATABASE_PATH (default ./server/data/app.db), ADMIN_RESET_SECRET, DEMO_MODE (true on the demo deployment), NODE_VERSION (24 on Render). 9. API Surface

- POST /api/runs: multipart PDF, or a sample name → returns run ID immediately; pipeline starts via the global queue.
- GET /api/runs: list with filters (decision, status, vendor, date range, search) and pagination.
- GET /api/runs/:id: full detail (extracted data, matches, rules, stage logs, decision, explanation).
- GET /api/runs/:id/events: SSE stream with replay + 15s : ping heartbeat.
- GET /api/runs/:id/file: PDF stream, same-origin framing allowed.
- GET /api/stats; GET /api/vendors; GET /api/purchase-orders (with remaining balance); GET /api/samples.
- POST /api/demo/reset: clears runs and stage logs, restores default settings, reseeds pre-warmed history. Open when DEMO_MODE=true; otherwise requires ADMIN_RESET_SECRET. UI includes a clearly labelled "Reset demo data" button.
- GET /api/health.
- Tier 2: POST /api/runs/:id/review, GET/PUT /api/settings.
- All request bodies validated with Zod; one consistent error shape; no stack traces to the client.

10. Deployment and Demo Operations

- Render native Node service (single service): Express serves built /client/dist. Build step installs and builds shared, client, and server; start step runs compiled server. better-sqlite3 must install from a prebuilt binary on Node 24.
- Early deploy checkpoint: Deploy a bare version (health route, one SQLite write/read, one SSE stream) right after the pipeline foundation works, so binary or proxy issues surface early.
- Boot sequence: Migrate, seed vendors/POs/settings (idempotent), load fixtures into extraction_cache, copy bundled sample PDFs into place, insert pre-warmed history if runs table is empty.
- Ephemeral disk: Free instances sleep and lose local files. Uploaded files are not durable; bundled samples and seeded history always are. Either keep the instance awake (health-check ping) or use a paid starter instance during interview week.
- Demo runbook (DEMO.md): Start every take with a reset; run samples in a fixed order (1, 2, 3, 4a/4b/4c, 5, 6, 7, 8). Rehearse on the deployed URL from a private window. Keep a recorded backup of a clean run.

11. Assumptions
1. Two-way matching (invoice to PO). Goods receipt notes are out of scope.
1. USD only; a non-USD invoice is flagged, not converted. Missing currency triggers Request info and is never assumed to be USD.
1. Gemini's confidence scores are uncalibrated and advisory. Outcomes depend on required-field presence and deterministic validations, never on confidence alone.
1. Reject, Request info, and Failed runs never consume PO budget. Prior Reject runs and reviewer-rejected runs are still included in duplicate detection. A corrected invoice submitted after Request info can be processed normally.
1. Recurring invoices with identical amounts at monthly intervals are normal and must not be flagged (hence the 7-day window).
1. The similarity method is chosen during the build and recorded. A score strictly greater than 0.80 (with at least 0.05 lead over any runner-up above 0.80) is required for a probable vendor match; ambiguous matches are flagged.
1. Single tenant: no login or roles.
1. Invoice-number normalisation can collide in rare cases; exact-duplicate rejection also requires an equal total.
1. V1 supports one PO reference per invoice. Multi-PO invoices are flagged for review and multi-PO matching is deferred until after Tier 1.
1. Shipping, handling, and other extra charges (identified deterministically via the hardcoded extra-charge keyword list in server config) are included in the final invoice total. They do not independently fail line-item matching; the final total must remain within the 2% PO tolerance to be approved.
1. Working Agreements for the AI Agent

- Read this file first; follow the folder structure; keep one concern per task.
- Do not edit tests, fixtures, or expected outcomes to make something pass; report mismatches instead.
- Do not add a dependency without saying what it is and why. Verify packages exist and install on Node 24.
- No mock or hard-coded data in the UI; every screen reads from the API, and the live run view is driven by real SSE events.
- No LLM call inside any decision, matching, or rule code.
- No any, empty catch blocks, unused exports, dead code, or leftover console.log. Config values come from settings, not literals.
- Each pipeline stage in its own file; plain functions over abstractions.
- Run npm run check before finishing every task and show the output. Show proof for every acceptance criterion.
- Never write secrets to files; .env is git-ignored.

13. Out of Scope (Interview: "What I'd Build Next")
    Batch upload and distributed queues; multi-currency and international tax engines; live email ingestion and automated sending; 3-way matching and ERP write-back; on-PDF highlighting of extracted values; token and cost dashboards; CSV export and multi-tenant authentication.
