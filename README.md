# VOLT

**Vendor Operations and Ledger Tracker — AI-assisted Accounts Payable invoice processing with deterministic business decisions.**

VOLT is a full-stack invoice-processing workbench. It accepts supplier invoices as PDFs, extracts invoice data with Google Gemini, validates the extracted information, matches vendors and purchase orders, evaluates business rules, and presents an auditable processing result.

> **Core principle: Gemini reads and explains; deterministic TypeScript decides.**

Gemini handles document extraction and plain-English explanations. Normalisation, matching, validation, cumulative PO billing, risk scoring, and final outcomes are handled by application logic. SQLite stores processing history and the audit trail.

| Documentation                                      | Purpose                                            |
| -------------------------------------------------- | -------------------------------------------------- |
| [DEMO.md](./DEMO.md)                               | Presenter walkthrough                              |
| [spec.md](./spec.md)                               | Authoritative product specification                |
| [docs/architecture.md](./docs/architecture.md)     | System design, pipeline, persistence, and recovery |
| [docs/business-rules.md](./docs/business-rules.md) | Validation rules and decision model                |
| [docs/api.md](./docs/api.md)                       | API endpoint reference                             |
| [docs/deployment.md](./docs/deployment.md)         | Deployment and operational guidance                |

## What VOLT does

VOLT helps an Accounts Payable operator review supplier invoices against known vendor and purchase-order records. It combines AI-assisted document reading with deterministic validation and an auditable processing pipeline.

### Key features

- **PDF intake:** Validates file type and structure, enforces upload-size and page limits, and calculates a SHA-256 hash.
- **AI extraction:** Uses Gemini to extract printed invoice fields into a validated schema. Validated results can be reused from a SQLite cache.
- **Deterministic processing:** Normalises values, matches vendors and POs, evaluates 12 independent rules, and calculates the final outcome.
- **Cumulative PO accounting:** Includes qualifying historical runs when calculating billed amounts and remaining PO balances.
- **Four business outcomes:** `Approve`, `Flag for review`, `Reject`, or `Request info`.
- **Live progress:** Streams run updates through Server-Sent Events (SSE), with replay support for reconnecting clients.
- **Audit trail:** Persists stage inputs, outputs, errors, timestamps, and durations.
- **Vendor onboarding:** Registers new suppliers manually from `/vendors` or `/reference`, normalises names/aliases/tax IDs, blocks exact conflicts (`409 VENDOR_CONFLICT`), warns on fuzzy lookalikes (`409 SIMILAR_VENDOR` with explicit confirmation), and assigns sequential `VND-###` IDs.
- **Purchase order onboarding:** Accepts PO PDF uploads into memory (`POST /api/purchase-orders/extract`), extracts printed fields into an editable review modal with Gemini (`POST /api/purchase-orders` saves only after user review), requires explicit vendor selection and tax confirmation, calculates authoritative integer-cent amounts with BigInt `HALF_UP` rounding, blocks printed-value discrepancies, and makes saved POs immediately available to invoice matching.
- **React workbench:** Includes dashboard metrics, invoice upload, sample scenarios, run history, run details, separated Vendors (`/vendors`) and Purchase Orders (`/purchase-orders`) pages, plus combined `/reference`.
- **Demo reset:** Clears runs, stage logs, user-created purchase orders, user-created vendors (in FK-safe order), and uploaded files, and restores default settings while preserving the 13 seeded vendors, 13 seeded POs, bundled test PDFs, and `extraction_cache`. Ordinary server restarts preserve user-created vendors, POs, and runs.

## Product scope

The current implementation is intentionally bounded:

- USD invoice processing.
- Single-tenant application running as one Node.js server process.
- Explicit PO reference required for purchase-order matching; the application does not infer a PO reference.
- Two-way invoice-to-PO matching, not a full three-way matching workflow.
- Sequential, single-concurrency processing queue.
- Four final outcomes: `Approve`, `Flag for review`, `Reject`, and `Request info`.

The product specification may describe capabilities that are not yet implemented. See [Known limitations](#known-limitations) and the [product specification](./spec.md).

## Technology stack

| Layer                | Technologies                                                |
| -------------------- | ----------------------------------------------------------- |
| Runtime and language | Node.js 24, TypeScript                                      |
| Backend API          | Express 5                                                   |
| AI integration       | Google Gemini via `@google/genai`                           |
| Shared validation    | Zod                                                         |
| Database             | SQLite via `better-sqlite3`, WAL mode, foreign keys enabled |
| PDF and uploads      | `multer`, `pdf-lib`                                         |
| Frontend             | React 19, React Router 7, Tailwind CSS v4, Vite 8           |
| Tests                | Vitest                                                      |

The repository is an npm-workspace monorepo (`volt`) with three workspace packages: `@volt/shared` (`shared/`), `@volt/server` (`server/`), and `@volt/client` (`client/`).

## Architecture overview

| Component | Responsibility                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------- |
| `@volt/shared` (`shared/`) | Shared Zod schemas, TypeScript contracts, pipeline stage names, and helpers.                              |
| `@volt/server` (`server/`) | Express API, SQLite access, PDF intake, Gemini services, pipeline orchestration, rules, and SSE delivery. |
| `@volt/client` (`client/`) | React workbench, API client, EventSource integration, and UI components.                                  |
| SQLite    | Persistent run state, stage audit logs, reference data, settings, and extraction cache.                   |
| Gemini    | Invoice field extraction and plain-English explanation generation.                                        |

Gemini output is treated as input to the application, not as an authority for business decisions. The explanation stage uses structured processing results rather than invoice PDF bytes or application secrets.

### Invoice processing workflow

Each invoice passes through eight sequential stages:

|   # | Stage           | Responsibility                                                                          |
| --: | --------------- | --------------------------------------------------------------------------------------- |
|   1 | `intake`        | Resolves the PDF, validates file structure and limits, and calculates its SHA-256 hash. |
|   2 | `extraction`    | Reads the extraction cache or requests structured extraction from Gemini.               |
|   3 | `normalisation` | Converts extracted fields into the normalised invoice representation.                   |
|   4 | `vendor_check`  | Matches the supplier against registered vendors and aliases.                            |
|   5 | `po_match`      | Matches the explicit PO reference against the purchase-order ledger.                    |
|   6 | `rules`         | Evaluates all 12 independent business validation rules.                                 |
|   7 | `decision`      | Calculates the final outcome, risk score, decision reasons, and billed lines.           |
|   8 | `explanation`   | Generates a plain-English explanation or deterministic fallback and completes the run.  |

The queue runs with concurrency **1** and processes submissions in FIFO order. This keeps PO ledger updates serial within the single-process deployment model.

The client subscribes to `GET /api/runs/:id/events`. SSE event IDs support reconnecting clients through `Last-Event-ID`; the server replays persisted stage state and streams live events with periodic heartbeats. See [docs/architecture.md](./docs/architecture.md) for startup recovery and persistence details.

## Decision model

The deterministic decision engine evaluates 12 independent rules. The highest-priority qualifying tier determines the outcome:

1. **Tier 1 — Reject**
2. **Tier 2 — Request info**
3. **Tier 3 — Flag for review**
4. **Tier 4 — Approve**

The `0–100` risk score is an informational triage value and does not override tier precedence. Technical processing errors are recorded as failed runs, not invoice rejections; failed runs do not consume PO budget.

See [docs/business-rules.md](./docs/business-rules.md) for the rule catalogue, signal mapping, warning and skip behaviour, and qualifying PO billing conditions.

## Getting started

### Prerequisites

- **Node.js:** `>=24 <25`.
- **npm:** the version bundled with Node.js 24.
- **Native build tools:** a C/C++ compiler toolchain may be required if a compatible prebuilt `better-sqlite3` binary is unavailable.
- **Gemini API key:** required for uncached live invoice extraction. The server can start without it, but an uncached extraction request fails with `GEMINI_NOT_CONFIGURED`.

### 1. Clone and install

```bash
git clone <repository-url>
cd VOLT
npm ci
```

Replace `<repository-url>` with the repository's clone URL.

### 2. Configure the environment

```bash
cp .env.example .env
```

Edit `.env` and set `GEMINI_API_KEY` for live extraction. Keep `.env` private; never commit real API keys or production secrets.

### 3. Start the development environment

```bash
npm run dev
```

The development orchestrator starts the shared-package watcher, backend server, and Vite frontend.

| Service             | Local address           |
| ------------------- | ----------------------- |
| Backend API and SSE | `http://127.0.0.1:3001` |
| Vite frontend       | `http://localhost:5173` |

The Vite development server proxies `/api` requests to the backend.

## Environment configuration

The server validates environment variables through `EnvSchema` in `server/src/config/env.ts`.

| Variable                            | Required                           | Default                              | Description                                                                                                                                                                                                |
| ----------------------------------- | ---------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                          | No                                 | `development`                        | Runtime environment: `development`, `production`, or `test`.                                                                                                                                               |
| `PORT`                              | No                                 | `3001`                               | HTTP listen port (`1–65535`).                                                                                                                                                                              |
| `DATABASE_PATH`                     | No                                 | `./server/data/app.db`               | SQLite path resolved from the repository root; `:memory:` is supported.                                                                                                                                    |
| `UPLOAD_DIR`                        | No                                 | `./server/data/uploads`              | Directory used for multipart PDF uploads.                                                                                                                                                                  |
| `GEMINI_API_KEY`                    | For uncached live extraction       | —                                    | Google Gemini API key for live invoice and PO PDF extraction (cache hits may avoid a live call). Never commit `.env` or real keys.                                                                         |
| `GEMINI_MODEL`                      | No                                 | `gemini-3.5-flash-lite`              | Primary Gemini model for extraction and explanation.                                                                                                                                                       |
| `GEMINI_FALLBACK_MODEL`             | No                                 | `gemini-3.1-flash-lite`              | Fallback model for retryable primary-model failures. If identical to the primary model, a delayed retry is performed.                                                                                      |
| `APP_ACCESS_PASSWORD_ENABLED`       | No                                 | Unset (prod fail-closed)             | Controls website login protection (`"true"` locks the app behind `ADMIN_SECRET`; `"false"` opens the UI/API for public/recruitment demo without disabling `POST /api/demo/reset` auth).                    |
| `DEMO_MODE`                         | No                                 | `false` (`.env.example` sets `true`) | When `true` in non-production (and no `ADMIN_RESET_SECRET` is set), allows unauthenticated `POST /api/demo/reset`. Ignored in `production` unless `ALLOW_UNSAFE_PRODUCTION_DEMO_MODE=true`.                |
| `ALLOW_UNSAFE_PRODUCTION_DEMO_MODE` | No                                 | `false`                              | Explicit non-recommended opt-in for unauthenticated demo resets in `NODE_ENV=production` (when `ADMIN_RESET_SECRET` is unset).                                                                             |
| `ADMIN_SECRET`                      | Required when site lock is enabled | —                                    | Shared secret used to unlock VOLT when site login is active (`POST /api/auth/login` `HttpOnly` session cookie or `Authorization: Bearer`) and fallback secret for `POST /api/demo/reset`.              |
| `ADMIN_RESET_SECRET`                | Recommended in production          | —                                    | Independent administrator secret protecting `POST /api/demo/reset` (`Authorization: Bearer`). Enforced in production even when `APP_ACCESS_PASSWORD_ENABLED=false`; falls back to `ADMIN_SECRET` if unset. |
| `TRUST_PROXY`                       | When behind a reverse proxy        | `false`                              | Express `trust proxy` setting (`false`, `true`, hop count e.g. `1`, or subnet) for rate-limiting real client IPs behind a proxy.                                                                           |

**Node.js version:** `NODE_VERSION` is not an application environment variable. Node 24 is configured through `.nvmrc`, the `engines` field in `package.json`, and `NODE_VERSION: "24"` in `render.yaml`.

For production, set `NODE_ENV=production`, keep `DEMO_MODE=false`, store secrets in the hosting platform's secret manager, and configure `DATABASE_PATH` and `UPLOAD_DIR` on durable storage. Confirm the configured Gemini model identifiers are available to the API project and key.

## Development and production commands

Run commands from the repository root.

| Command                       | Description                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `npm ci`                      | Installs dependencies from the committed lockfile.                                                             |
| `npm run dev`                 | Starts shared-package watch mode, the backend, and Vite.                                                       |
| `npm run build`               | Builds the shared package, server, and production client bundle.                                               |
| `npm run start`               | Starts the compiled server, serving the API and built client. Run the build first.                             |
| `npm run check`               | Runs typecheck, lint, the Vitest suite, and build sequentially.                                                |
| `npm run test`                | Runs the full Vitest suite across workspaces and generator tests.                                              |
| `npm run typecheck`           | Builds the shared package and performs strict TypeScript checks.                                               |
| `npm run lint`                | Runs ESLint against configured source and development-script paths.                                            |
| `npm run generate-invoices`   | Regenerates the deterministic V1 PDF pack; avoid running casually if committed fixtures must remain unchanged. |
| `npm run generate-v11-pack`   | Generates the isolated V1.1 synthetic PO/invoice test pack in `server/test-invoices/v1_1/`.                    |
| `npm run check-po-extraction` | Runs live Gemini PO extraction verification against `v1_1_ground_truth.json` (requires `GEMINI_API_KEY`).      |

### Local production build

```bash
npm run build
npm run start
```

By default, the production server listens at `http://127.0.0.1:3001` and serves the built React application and `/api/*` routes.

## API overview

API errors use the shared shape `{ "error": { "code", "message", "details?" } }`. The implemented endpoint groups are:

| Method | Path                           | Purpose                                                                    |
| ------ | ------------------------------ | -------------------------------------------------------------------------- |
| `GET`  | `/api/health`                  | Checks SQLite availability and reports active/fallback Gemini model names. |
| `GET`  | `/api/smoke/sse`               | Diagnostic SSE stream.                                                     |
| `POST` | `/api/runs`                    | Enqueues a multipart PDF upload or bundled sample request.                 |
| `GET`  | `/api/runs`                    | Returns paginated run history with supported filters.                      |
| `GET`  | `/api/runs/:id`                | Returns run details and persisted stage results.                           |
| `GET`  | `/api/runs/:id/events`         | Replays persisted events and streams live pipeline events.                 |
| `GET`  | `/api/runs/:id/file`           | Serves the associated verified PDF from an allowed file location.          |
| `GET`  | `/api/stats`                   | Returns run totals and completed-run decision counts.                      |
| `GET`  | `/api/vendors`                 | Lists registered vendors.                                                  |
| `POST` | `/api/vendors`                 | Validates, checks conflicts/lookalikes, and creates a vendor.              |
| `GET`  | `/api/purchase-orders`         | Lists POs with billed amounts and remaining balances.                      |
| `GET`  | `/api/purchase-orders/:id`     | Returns one PO and its balance details.                                    |
| `POST` | `/api/purchase-orders/extract` | Extracts printed fields from a PO PDF in memory for review.                |
| `POST` | `/api/purchase-orders`         | Validates reviewed PO data, checks discrepancies, and saves the PO.        |
| `GET`  | `/api/samples`                 | Lists bundled invoice scenarios.                                           |
| `POST` | `/api/demo/reset`              | Resets runs, user-created POs/vendors, uploads, and default settings.      |

Invoice submission, vendor/PO onboarding, and demo reset are rate-limited per socket IP. Oversized uploads return `413`; invalid PDF extension or MIME type returns `400`. See [docs/api.md](./docs/api.md) for filtering parameters, response details, upload errors, rate limits, and reset authentication.

## Data model

VOLT uses SQLite in WAL mode with foreign-key enforcement. Database migrations run transactionally during server startup.

| Table              | Purpose                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `_migrations`      | Records applied migration IDs.                                                             |
| `vendors`          | Supplier directory, normalised names, aliases, tax IDs, and status.                        |
| `purchase_orders`  | PO headers and line items, validity dates, currency, totals, and status.                   |
| `runs`             | Processing ledger, matching results, decisions, risk, billed lines, and settings snapshot. |
| `stage_logs`       | Stage input/output snapshots, errors, timestamps, and durations.                           |
| `extraction_cache` | Validated Gemini results keyed by file hash and extraction version.                        |
| `settings`         | Persisted validation thresholds seeded from application defaults.                          |

The seed dataset contains 13 vendors and 13 POs, including blocked vendors, vendors without a tax ID, closed POs, and expired open POs. An optional history seeder checks for `server/data/seed_runs.json`; that file is not included, so a fresh checkout does not automatically receive pre-warmed run history.

## Bundled demo scenarios

The repository contains 10 bundled invoice PDFs and metadata in:

- `server/test-invoices/scenarios.json`
- `server/test-invoices/ground_truth.json`

The scenarios cover clean invoices, tolerance warnings, PO overbilling, split-PO billing, exact duplicates, scanned invoices, missing PO references, and vendor lookalikes. Follow [DEMO.md](./DEMO.md) for the recommended presenter sequence and expected outcomes.

The repository also contains an isolated V1.1 onboarding test pack in `server/test-invoices/v1_1/` (`po-clean.pdf`, `po-incomplete.pdf`, `invoice-for-new-po.pdf`, and `v1_1_ground_truth.json`).

## Testing and quality checks

Run the complete verification sequence before submitting changes:

```bash
npm run check
```

This runs TypeScript type checks, ESLint, the full Vitest suite, and production builds for the shared, server, and client packages.

To verify live Gemini PO extraction against the synthetic V1.1 PO PDFs (using `GEMINI_API_KEY` from `.env`):

```bash
npm run check-po-extraction
```

To run only the tests:

```bash
npm run test
```

## Deployment

The repository includes a `render.yaml` configuration for a Node.js 24 deployment. Review the actual configuration and confirm service settings, build/start commands, environment variables, and persistent-storage configuration before deploying.

Typical deployment commands are:

```bash
npm ci
npm run build
npm run start
```

Deployment configuration alone does not guarantee durable storage, backups, monitoring, or access controls. See [docs/deployment.md](./docs/deployment.md) for the operational checklist covering persistent storage, backups, secrets, monitoring, Gemini availability, and single-instance constraints.

## Security and operational considerations

The application includes PDF extension, MIME, and structural checks, bounded multipart upload limits, restricted file serving, proxy-aware bounded API rate limits, cross-origin/CSRF request blocking on mutating `/api` routes, production fail-closed reset authentication, API secret redaction, and deterministic server-side decision logic. Gemini explanations use structured processing results rather than raw invoice PDF bytes or application secrets.

Before processing real financial documents in a hosted environment:

- Use HTTPS and appropriate access controls.
- Keep API keys and reset secrets out of source control.
- Use persistent storage for the database and uploaded documents.
- Establish and test backup, restore, retention, and deletion procedures.
- Monitor failed runs, Gemini errors, database availability, and disk usage.
- Run one server instance unless queue coordination, event delivery, and rate limiting are redesigned for multi-instance use.

These application controls do not replace a full security review or the operational controls required by the deployment environment.

## Known limitations

The following capabilities are deferred and should not be treated as implemented:

- Reviewer override workflow and `POST /api/runs/:id/review`.
- Settings endpoints (`GET /api/settings`, `PUT /api/settings`) and the Settings UI page.
- `vendor_email_draft` generation and display.
- Pre-warmed run history from `server/data/seed_runs.json`; the file is not included in the repository.
- Additional specification CLI/fixture workflows, including `npm run scenarios`, `npm run check-extraction`, and `npm run record-fixtures`.
- Multi-instance processing. The queue, SSE event bus, and in-memory IP rate limiters are process-local; rate-limit counters reset when the process restarts.
- History table sorting across all server pages. Client sorting applies to the currently loaded page; server results are paginated newest-first.

For intended product behaviour, including deferred scope, consult [spec.md](./spec.md). The specification is authoritative; this README distinguishes implemented functionality from planned work.

## Repository structure

```text
VOLT/
├── .env.example                 # Environment-variable template
├── .nvmrc                       # Node.js major version pin (24)
├── DEMO.md                      # Presenter walkthrough
├── README.md                    # Project overview and setup
├── docs/                        # Supporting technical documentation
│   ├── api.md                   # API reference
│   ├── architecture.md          # System design and runtime details
│   ├── business-rules.md        # Validation rules and decision model
│   └── deployment.md            # Deployment and operational guidance
├── package.json                 # Workspace scripts and metadata
├── package-lock.json            # Locked dependency tree
├── render.yaml                  # Render deployment configuration
├── spec.md                      # Authoritative product specification
├── vitest.config.ts             # Vitest configuration
├── scripts/dev.mjs              # Local development orchestrator
├── shared/src/                  # Shared schemas, contracts, and helpers
├── server/
│   ├── src/                     # API, database, pipeline, rules, and services
│   ├── scripts/                 # Invoice generator and related tests
│   └── test-invoices/            # Bundled PDFs and scenario metadata
└── client/src/                  # React components, libraries, and pages
```

## Project status

VOLT has an implemented invoice-processing workflow, a React workbench, bundled demo scenarios, and an automated verification suite. The repository also includes a deployment configuration. Demo readiness and production readiness are different milestones: validate the end-to-end workflow against the target Gemini project and confirm persistence, recovery, security controls, and operations in the hosting environment before onboarding real users or invoices.
