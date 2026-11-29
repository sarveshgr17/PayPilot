# PayPilot

**AI-powered Accounts Payable invoice-processing workbench built around one core architectural principle:**

> **Gemini reads and explains; deterministic TypeScript decides.**

PayPilot extracts structured fields from heterogeneous and scanned PDF invoices using Google Gemini (`@google/genai`), then executes every normalisation step, vendor/PO match, cumulative ledger calculation, business validation rule, and approval tier decision in deterministic, integer-cent TypeScript backed by SQLite WAL persistence.

For the repeatable 5-minute presentation script, see **[DEMO.md](./DEMO.md)**. For the authoritative product specification, see **[spec.md](./spec.md)**.

---

## Key Features

- **Strict PDF Intake & Security Controls:** Validates multipart `.pdf` uploads (`413 FILE_TOO_LARGE` when over `max_upload_size_mb`, `400 INVALID_FILE_TYPE` for non-PDF extension/MIME) and runs Stage 1 structural checks (`%PDF-` header, empty/corrupt/encrypted rejection, `max_pages` cap, SHA-256 hashing) without executing embedded scripts. Prematurely aborted `.upload-*.part` uploads are cleaned up automatically.
- **8-Stage Sequential Processing Pipeline:** Executes `intake -> extraction -> normalisation -> vendor_check -> po_match -> rules -> decision -> explanation` through a single-concurrency FIFO queue (`PipelineQueue`), guaranteeing race-free PO ledger accounting.
- **Real-Time SSE Progress & Recovery:** Streams deterministic event IDs (`1..17`) over Server-Sent Events (`GET /api/runs/:id/events`) with `Last-Event-ID` SQLite state replay, `15s` heartbeats, and startup recovery for interrupted runs.
- **Gemini Extraction Cache & Resilient Retries:** Caches validated `ExtractedInvoiceSchema` payloads in SQLite by `(file_hash, extraction_version)` (`v1`), strips unsupported JSON Schema metadata (`$schema`, `default`), unwraps markdown code fences, honours `Retry-After` headers or bounded exponential backoff with jitter on transient errors (`429`/`5xx`/timeouts), treats identical primary/fallback models as a delayed retry, and fails fast on non-retryable `4xx` errors.
- **Deterministic Decision Engine:** Evaluates all 12 independent rules without short-circuiting, computes fixed 4-tier outcomes (`Reject > Request info > Flag for review > Approve`), preserves signed unclamped PO balances, and keeps an informational `0–100` risk score separate from final decision outcomes.
- **Full Auditability & React Workbench:** Persists per-stage input/output JSON snapshots in `stage_logs` and surfaces Dashboard KPIs & active PO exposure, PDF dropzone + bundled scenario runner, debounced filterable History, split-screen Run Detail with Stage Audit Log inspector, and Vendors & POs ledgers.

---

## Architecture & Technology Stack

### Monorepo Packages
- **`shared/` (`@paypilot/shared`):** Zod schemas and TypeScript contracts (`ExtractedInvoiceSchema`, `NormalisedInvoiceSchema`, `RuleResultSchema`, `RunDetailSchema`, API request/response schemas) shared across server and client.
- **`server/` (`@paypilot/server`):** Node.js 24, Express 5, `better-sqlite3` (WAL mode + foreign keys), `@google/genai`, `multer`, `pdf-lib`, `zod`, `dotenv`.
- **`client/` (`@paypilot/client`):** React 19, TypeScript, React Router 7, Tailwind CSS v4, Vite 8.

### Gemini vs. Deterministic Boundary

| Concern | Owner | Behaviour |
| :--- | :--- | :--- |
| Reading messy / scanned PDFs | **Gemini (`Stage 2`)** | Extracts verbatim printed fields into `ExtractedInvoiceSchema` (`{ value, found, confidence }`) plus candidate `consistency_evidence` excerpts. Retries once on JSON/schema error; never computes totals or chooses approval outcomes. |
| Normalisation & Ambiguity Checks | **TypeScript (`Stage 3`)** | Parses money strings to integer cents and `e4` sub-cent unit prices (`Intl.supportedValuesOf('currency')` ISO checks + English written amounts), parses unambiguous dates (`YYYY-MM-DD`, `YYYY/MM/DD`, named-month ordinals, unambiguous `>12` numeric dates), rejects ambiguous numeric dates where both components `<= 12` (including `05/05/2026`), verifies contradictions, and strips invoice numbers that erroneously copy PO numbers. |
| Vendor & PO Matching | **TypeScript (`Stages 4–5`)** | Runs `normalizeVendorName()` + `tokenAwareLevenshteinSimilarity()` across registered names and aliases (`exact_or_alias_match`, `probable_match > 0.80`, `ambiguous` within `0.05` margin, `blocked`, `lookalike >= 0.65`, `unknown`) and resolves a single explicit PO reference checking defects in spec order: `closed -> expired -> belongs_to_other_vendor`. |
| Validation & Decisioning | **TypeScript (`Stages 6–7`)** | Evaluates all 12 rules independently, aggregates qualifying historical PO runs, calculates 4-tier decision outcome + informational `risk_score`, and computes `billed_lines`. |
| Plain-English Audit Note | **Gemini (`Stage 8`)** | Summarizes strictly structured stage outputs (no PDF bytes or secrets) for AP clerks; falls back deterministically (`buildFallbackExplanation`) if Gemini is unavailable. |

### How the 8-Stage Pipeline Works

| Stage Order | Stage Name | Key Work & Persistence | SSE Events (`event_id`) |
| :--- | :--- | :--- | :--- |
| 1 | `intake` | Resolves PDF safely inside `UPLOAD_DIR` or `server/test-invoices`, checks `%PDF-`, encryption, page & size caps, computes SHA-256, updates `runs.file_hash`. | `1` (`stage_started`), `2` (`stage_completed`) |
| 2 | `extraction` | Checks `extraction_cache` by `(file_hash, 'v1')`; on miss, calls Gemini (`EXTRACTION_PROMPT` + schema retry + transient backoff). | `3`, `4` |
| 3 | `normalisation` | Runs `normaliseInvoice()` in pure TypeScript cleanly. | `5`, `6` |
| 4 | `vendor_check` | Matches supplier against `vendors` table; persists `vendor_id` & `vendor_name_norm`. | `7`, `8` |
| 5 | `po_match` | Matches single PO reference against `purchase_orders`; persists `po_id`. | `9`, `10` |
| 6 | `rules` | Runs all 12 rules against current invoice + qualifying historical PO ledger & duplicate candidates. | `11`, `12` |
| 7 | `decision` | Computes Tier 1–4 `decision`, `risk_score`, `decision_reasons`, and `billed_lines`. | `13`, `14` |
| 8 | `explanation` | Generates Gemini summary or deterministic fallback, sets `status = 'completed'`, emits `run_completed`. | `15`, `16`, plus terminal `17` (`run_completed` / `run_failed`) |

---

## Business Validation & Decision Model

### All 12 Independent Deterministic Rules

| Rule ID | Evaluates | Fail Signal (Tier) | Warn Signal (Tier) |
| :--- | :--- | :--- | :--- |
| `required_fields` | Vendor name, vendor tax ID, invoice #, unambiguous date, PO ref, currency, total | `required_fields_missing` (Tier 2) | `required_fields_low_confidence` (Tier 4) |
| `positive_amount` | Printed `total_cents > 0` | `non_positive_amount` (Tier 1) | *Skipped if total missing* |
| `invoice_consistency` | Verified contradictory printed totals, dates, or written vs. numeric totals | `invoice_consistency_failed` (Tier 3) | `invoice_consistency_warn` (Tier 4) |
| `line_items_sum` | Line-item amounts match subtotal (or total if no tax stated) within `tax_rounding_tolerance_cents` | `line_items_sum_failed` (Tier 3) | `line_items_sum_warn` (Tier 4) / *Skipped if total & lines/subtotal missing* |
| `tax_arithmetic` | `subtotal + tax_amount == total` (and `tax_rate` check if rate printed) within rounding tolerance | `tax_arithmetic_failed` (Tier 3) | `tax_arithmetic_warn` (Tier 4) |
| `tax_id_match` | Normalized invoice tax ID vs. matched vendor (`levenshteinDistance`) | `tax_id_mismatch` (Tier 3) | `tax_id_warn` (Tier 4, distance <= `tax_id_warn_distance`) |
| `amount_vs_po` | Single-invoice total vs. `PO total * (1 + tolerance_bps / 10000)` | `amount_vs_po_exceeded` (Tier 3) | `amount_vs_po_tolerance_warn` (Tier 4) |
| `line_items_vs_po` | Ordinary PO line match (before extra-charge check), positive finite qty/price, unit price cap, qty balance | `line_items_vs_po_failed` (Tier 3) | `line_items_vs_po_empty_warn` (Tier 4) |
| `cumulative_billing` | `prior_qualifying_billed + current_total` vs. PO total & tolerance cap | `cumulative_billing_exceeded` (Tier 3) | `cumulative_billing_tolerance_warn` (Tier 4) |
| `date_validity` | Invoice date <= `asOf` and inside PO `[valid_from, valid_until]` | `date_validity_failed` (Tier 3) | *Skipped if date ambiguous/no PO* |
| `duplicate_detection` | Prior non-`Request info`/non-failed same-vendor runs matching invoice # + total, invoice # alone, or total within `duplicate_window_days` | `duplicate_exact` (Tier 1) | `duplicate_suspected` (Tier 3) |
| `currency_match` | Normalized invoice currency vs. matched PO currency | `currency_match_failed` (Tier 3) | *Skipped if currency/PO unavailable* |

### Decision Precedence vs. Risk Score
- **Tier Precedence (Deterministic Outcome):**
  1. **Tier 1 — `Reject`:** `vendor_blocked`, `duplicate_exact`, `non_positive_amount`
  2. **Tier 2 — `Request info`:** `required_fields_missing`, `po_missing`
  3. **Tier 3 — `Flag for review`:** Vendor issues (`vendor_lookalike`, `vendor_ambiguous`, `vendor_unknown`), PO issues (`po_not_found`, `po_closed`, `po_expired`, `po_multiple_references`, `po_wrong_vendor`), rule failures (`tax_id_mismatch`, `invoice_consistency_failed`, `line_items_sum_failed`, `tax_arithmetic_failed`, `amount_vs_po_exceeded`, `line_items_vs_po_failed`, `cumulative_billing_exceeded`, `date_validity_failed`, `currency_match_failed`), or `duplicate_suspected`
  4. **Tier 4 — `Approve`:** All checks passed or active warnings only
- **Risk Score (`0–100` capped):** Deduped sum of triggered signal weights (`+10` for active unmapped warnings; `0` for skipped rules). Used strictly for clerk triage—never alters the tier decision.
- **Technical Failure vs. Business Rejection:** Errors in intake, extraction, runtime exceptions, or server restarts set `status = 'failed'`, clear `decision`, `risk_score`, `decision_reasons`, and `billed_lines` (`null`), retain completed `stage_logs`, never enter `GET /api/stats` decision totals, and never consume PO budget.

---

## Database Schema & Reference Seed Data

SQLite runs with WAL journal mode and `foreign_keys = ON`. Schema migrations run transactionally via [migrations.ts](file:///home/sarvesh/Developer/Projects/PayPilot/server/src/db/migrations.ts).

| Table | Purpose |
| :--- | :--- |
| `_migrations` | Tracks applied migration IDs (`001_initial_schema`) |
| `vendors` | Supplier directory (`id`, `name`, `normalized_name`, JSON `aliases`, `tax_id`, `status`: `'approved' \| 'blocked'`) |
| `purchase_orders` | Authoritative PO headers & JSON `line_items` (cent totals + `e4` unit prices, `valid_from`..`valid_until`, `'open' \| 'closed'`) |
| `runs` | Invoice processing ledger (`status`, `origin`, `file_hash`, matched `vendor_id`/`po_id`, `decision`, `risk_score`, `billed_lines`, `settings_snapshot`) |
| `stage_logs` | Unique `(run_id, stage)` audit records storing JSON `input`/`output`, `error`, timestamps, and `duration_ms` |
| `extraction_cache` | Caches validated Gemini `extracted_json` keyed by `(file_hash, extraction_version)` |
| `settings` | Persists 10 validation threshold settings seeded from `DEFAULT_SETTINGS` |

### Qualifying PO Balance & Seed Dataset
- **Qualifying runs ledger:** `status = 'completed' AND ((decision = 'Approve' AND (reviewer_decision IS NULL OR reviewer_decision != 'rejected')) OR (decision = 'Flag for review' AND reviewer_decision = 'approved'))`. `Reject`, `Request info`, and `failed` runs consume zero PO budget. Remaining balance (`total_cents - billed_total_cents`) is stored signed and unclamped.
- **Seeded reference rows ([seed-data.ts](file:///home/sarvesh/Developer/Projects/PayPilot/server/src/db/seed-data.ts)):** `13` vendors (`VND-001`..`VND-009` + `VND-101`..`VND-104`, including blocked `VND-008` and null-tax-ID `VND-009`), `13` POs (`PO-2026-1001`..`1009` + `PO-2026-2001`..`2004`, including closed `PO-2026-1008` and expired open `PO-2026-1009`), and default settings (`tolerance_bps: 200`, `duplicate_window_days: 7`, `low_confidence_threshold: 0.75`, `max_upload_size_mb: 10`, `max_pages: 10`).
- **Pre-warmed history (`seedHistoryRunsIfEmpty`):** Optional `server/data/seed_runs.json` is deferred/absent, so initial startup leaves `runs` empty cleanly (`skippedReason: 'seed_file_missing'`).

---

## Project Directory Structure

```text
PayPilot/
├── .env.example                 # Template environment configuration (no real keys)
├── .nvmrc                       # Pinned Node.js major version (24)
├── DEMO.md                      # Repeatable ~5-minute presenter script
├── package.json                 # Monorepo scripts (dev, build, start, test, lint, check)
├── spec.md                      # Authoritative product specification
├── vitest.config.ts             # Shared, server, generator, and client unit tests
├── scripts/dev.mjs              # Local dev orchestrator (shared watch + server + Vite)
├── shared/src/                  # Zod schemas & shared DTO types
├── server/
│   ├── src/
│   │   ├── app.ts / index.ts    # Express factory, CSP headers, startup recovery, graceful shutdown
│   │   ├── config/              # Env validation (env.ts) and Gemini extraction/explanation prompts
│   │   ├── db/                  # SQLite WAL connection, migrations, seeders, and repositories
│   │   ├── middleware/          # In-memory per-socket-IP sliding-window rate limiters
│   │   ├── pipeline/            # FIFO queue, recovery, SSE event bus, runner, 8 stage modules
│   │   ├── routes/              # Implemented Tier 1 REST & SSE endpoints
│   │   ├── rules/               # Normalisation, vendor/PO matching, 12 rules, decision engine
│   │   ├── services/            # Gemini client/extraction/explanation, intake files, vendor similarity
│   │   └── __tests__/           # Phase 0, 1, 3, 4, and 6 backend & integration test suites
│   ├── scripts/                 # Deterministic Phase 2 PDF fixture generator & verification tests
│   └── test-invoices/           # 10 committed PDF test scenarios, scenarios.json, ground_truth.json
└── client/src/
    ├── components/              # Layout, common modals/badges, history table/filters, run-detail cards
    ├── lib/                     # Fetch client, EventSource SSE wrapper, formatters, pure unit tests
    └── pages/                   # DashboardPage, UploadPage, HistoryPage, RunDetailPage, ReferenceDataPage
```

---

## Prerequisites & Local Setup

### Prerequisites
- **Node.js `>=24 <25`** (see `.nvmrc` and root `package.json`).
- **npm** (included with Node.js 24) plus standard C/C++ compiler toolchain if `better-sqlite3` prebuilt binaries are unavailable for your platform.
- A **Google Gemini API key** (`GEMINI_API_KEY`) for live PDF extraction.

### Installation & Development Startup

```bash
npm install
cp .env.example .env
# Edit .env locally and set GEMINI_API_KEY=your_key_here
npm run dev
```

- **Backend API & SSE server:** `http://127.0.0.1:3001`
- **Vite Frontend (with `/api` proxy -> `:3001`):** `http://localhost:5173`

### Single-Process Production Build Check

```bash
npm run build
npm run start
```

Serves both the built React SPA (`client/dist`) and `/api/*` directly on `http://127.0.0.1:3001`.

---

## Environment Variables

Parsed and validated on startup via `EnvSchema` in [server/src/config/env.ts](file:///home/sarvesh/Developer/Projects/PayPilot/server/src/config/env.ts):

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Optional | `development` | One of `development`, `production`, `test` |
| `PORT` | Optional | `3001` | HTTP server listen port (`1..65535`) |
| `DATABASE_PATH` | Optional | `./server/data/app.db` | SQLite path resolved from repo root (or `:memory:`) |
| `UPLOAD_DIR` | Optional | `./server/data/uploads` | Isolated disk directory for multipart PDF uploads |
| `GEMINI_API_KEY` | Required for uncached live extraction | `undefined` | Google Gemini API key (`createGeminiClient`); server boots cleanly without it, but uncached Stage 2 fails with `GEMINI_NOT_CONFIGURED` |
| `GEMINI_MODEL` | Optional | `gemini-3.8-flash` | Primary Gemini model for extraction and explanation |
| `GEMINI_FALLBACK_MODEL` | Optional | `gemini-3.8-flash` | Secondary model on `429`/`5xx`/timeout; triggers delayed same-model retry when identical to `GEMINI_MODEL` |
| `DEMO_MODE` | Optional | `false` (`.env.example` sets `true`) | When `'true'`, allows `POST /api/demo/reset` without Bearer auth |
| `ADMIN_RESET_SECRET` | Required when `DEMO_MODE=false` to permit reset | `undefined` | Timing-safe Bearer secret checked by `POST /api/demo/reset` |
| `NODE_VERSION` | Optional (Hosting metadata) | `24` in `.env.example` | Used by hosting platforms / `.nvmrc`; not parsed by `env.ts` |

---

## Automated Tests & Scripts

| Command | Action |
| :--- | :--- |
| `npm run check` | Runs `typecheck`, `lint`, `vitest run` (`9` test files, `55` tests), and `build` sequentially |
| `npm run test` | Executes the full Vitest suite (`shared`, `server`, `server/scripts`, `client`) |
| `npm run typecheck` | Builds `@paypilot/shared` and runs strict `--noEmit` checks across all 3 workspaces |
| `npm run lint` | Runs ESLint (`recommendedTypeChecked` + React Hooks rules) across `shared`, `server`, `client`, and `scripts/dev.mjs` |
| `npm run generate-invoices` | Deterministically regenerates Phase 2 PDF fixtures (do **not** run casually if you want committed fixtures untouched) |

---

## Implemented API Endpoints (Tier 1)

All API errors follow `{ error: { code, message, details? } }` (`ApiErrorSchema`).

| Method & Path | Behaviour & Responses |
| :--- | :--- |
| `GET /api/health` | `200` / `503` — SQLite WAL read check and active/fallback Gemini model names |
| `GET /api/smoke/sse` | `200` (`text/event-stream`) — Diagnostics SSE stream (`id: 1..4`, `Last-Event-ID`, `: ping`) |
| `POST /api/runs` | `202` — Enqueues either multipart PDF (`file`) or JSON `{ "sample": "<id\|file>" }`; rate-limited (`30/min` per socket IP -> `429`), oversized upload (`413`), invalid MIME/ext (`400`), missing sample (`404`) |
| `GET /api/runs` | `200` — Paginated run history (`decision`, `status`, `vendor`, `dateFrom`, `dateTo`, `search`, `page`, `pageSize` max `100`) with escaped `LIKE` filters |
| `GET /api/runs/:id` | `200` / `404` — Full `RunDetail` (`run`, `stage_logs`, `extracted`, `normalised`, `vendor_match`, `po_match`, `rules`) |
| `GET /api/runs/:id/events` | `200` (`text/event-stream`) / `404` — Replays `stage_logs` state + live `PipelineEventBus` events with `Last-Event-ID` support |
| `GET /api/runs/:id/file` | `200` (`application/pdf`, `inline`) / `400` / `403` / `404` — Serves verified `%PDF-` inside `UPLOAD_DIR` or `server/test-invoices` |
| `GET /api/stats` | `200` — Aggregate counts (`total_runs`, `completed_runs`, `failed_runs`, `active_runs`, and completed `by_decision` breakdown) |
| `GET /api/vendors` | `200` — Registered vendors list |
| `GET /api/purchase-orders` | `200` — All POs with live signed `billed_cents`, `remaining_balance_cents`, and per-line `line_balances` |
| `GET /api/purchase-orders/:id` | `200` / `404` — Single PO balance ledger detail |
| `GET /api/samples` | `200` — Committed manifest of the 10 bundled test invoice scenarios |
| `POST /api/demo/reset` | `200` / `401` / `403` / `409` / `429` — Rate-limited (`10/min` per socket IP). Clears `runs`, `stage_logs`, uploaded PDFs, and orphaned `.upload-*.part` files while preserving `vendors`, `purchase_orders`, `extraction_cache`, and `server/test-invoices/*` |

---

## Bundled Test Scenarios & Expected Outcomes

Defined in [scenarios.json](file:///home/sarvesh/Developer/Projects/PayPilot/server/test-invoices/scenarios.json) and [ground_truth.json](file:///home/sarvesh/Developer/Projects/PayPilot/server/test-invoices/ground_truth.json):

| Scenario | File | Vendor / PO | Total | Expected Decision | Expected Reason Signals | What It Tests |
| :--- | :--- | :--- | ---: | :--- | :--- | :--- |
| `#1` | `scenario-1.pdf` | `VND-001` / `PO-2026-1001` | `$2,160.00` | `Approve` | `[]` | Clean 8% tax-separated invoice matching PO & vendor |
| `#2` | `scenario-2.pdf` | `VND-002` / `PO-2026-1002` | `$2,030.00` | `Approve` | `amount_vs_po_tolerance_warn`, `cumulative_billing_tolerance_warn` | Embedded tax + Shipping & Handling (+1.5%, inside 2% tolerance cap) |
| `#3` | `scenario-3.pdf` | `VND-003` / `PO-2026-1003` | `$3,180.00` | `Flag for review` | `amount_vs_po_exceeded`, `cumulative_billing_exceeded`, `line_items_vs_po_unit_price_exceeded` | +6% unit prices exceed 2% cap; `Corrugated Shipping Cartons` matches PO Line #1 |
| `#4a` | `scenario-4a.pdf` | `VND-004` / `PO-2026-1004` | `$4,000.00` | `Approve` | `[]` | Split PO invoice 1 of 3 (`40` of `100` units) |
| `#4b` | `scenario-4b.pdf` | `VND-004` / `PO-2026-1004` | `$3,500.00` | `Approve` | `[]` | Split PO invoice 2 of 3 (`35` units; cumulative `75` / `$7,500`) |
| `#4c` | `scenario-4c.pdf` | `VND-004` / `PO-2026-1004` | `$3,000.00` | `Flag for review` | `cumulative_billing_exceeded`, `line_items_vs_po_quantity_exceeded` | Split PO invoice 3 of 3 (`30` units; cumulative `105u` / `$10,500 > $10,200` cap) |
| `#5` | `scenario-5.pdf` | `VND-001` / `PO-2026-1001` | `$2,160.00` | `Reject` | `duplicate_exact` | Exact duplicate of `#1` (`NS-2026-1001`) rendered in a different layout |
| `#6` | `scenario-6.pdf` | `VND-006` / `PO-2026-1005` | `$2,000.00` | `Request info` | `required_fields_missing` | Scanned image-only PDF (1.8° tilt + noise) missing invoice number |
| `#7` | `scenario-7.pdf` | `VND-005` / *none printed* | `$1,800.00` | `Request info` | `required_fields_missing`, `po_missing` | Complete supplier invoice omitting any printed PO reference |
| `#8` | `scenario-8.pdf` | `Horison Semicon Supply Inc` (`VND-007` lookalike) / `PO-2026-1007` | `$3,000.00` | `Flag for review` | `vendor_lookalike` | All fields valid, but vendor impersonates `Horizon Semiconductor Supply Inc` (`0.750` similarity) |

---

## Known Limitations & Deferred Future Work

- **Deferred Tier 2 APIs & Reviewer Workflows:** Reviewer override actions (`POST /api/runs/:id/review`), settings management (`GET /api/settings`, `PUT /api/settings`), `vendor_email_draft` display, and pre-warmed `server/data/seed_runs.json` fixtures are intentionally deferred outside Tier 1 scope.
- **Single-Instance Operational Boundaries:** Pipeline queueing (`PipelineQueue`), SSE pub/sub (`PipelineEventBus`), and in-memory IP rate limiters run within a single Node.js process (`better-sqlite3` single-writer WAL) and reset rate-limit counters on process restart.
- **Client Table Sorting Scope:** History column sorting sorts runs within the currently loaded API page; server queries return newest-first pagination (`ORDER BY created_at DESC`).
