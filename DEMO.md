# VOLT — ~5-Minute Technical Demo Walkthrough

This guide walks cleanly through VOLT's (Vendor Operations and Ledger Tracker) core capabilities using the committed test-invoice suite in [server/test-invoices](./server/test-invoices).

> **Target Timings Note:** All stage timings below are **targets (~5 minutes total)**. Actual Stage 2 (`extraction`) and Stage 8 (`explanation`) latency depends on live Gemini API response times for uncached PDFs.

---

## Before You Start (Presenter Setup)

1. Verify local configuration in `.env` (never committed):
   - Set a valid `GEMINI_API_KEY`.
   - Set `DEMO_MODE=true` so the sidebar **Reset demo data** button works cleanly without Bearer authentication during the presentation.
2. Start VOLT:
   ```bash
   npm run dev
   ```
   Open **`http://localhost:5173`** in Chrome (or `npm run build && npm run start` -> `http://127.0.0.1:3001`).
3. Confirm the left sidebar **System Health** box reports `Connected` (`gemini-3.5-flash-lite` / `gemini-3.1-flash-lite` via `/api/health`).
4. **Clean-slate check:** If prior runs or custom vendors/POs exist, click **Reset demo data** in the sidebar and confirm.
   - `POST /api/demo/reset` clears `stage_logs`, `runs`, user-created `purchase_orders`, and user-created `vendors` (in FK-safe order), restores default `settings`, and deletes uploaded files in `UPLOAD_DIR` plus any orphaned `.upload-*.part` files while **preserving the 13 seeded vendors, 13 seeded POs, bundled test PDFs, and `extraction_cache`**. Ordinary server restarts retain user-created vendors, POs, and runs.
   - PO PDF extraction (`POST /api/purchase-orders/extract`) uses a bounded 20-entry in-memory cache keyed by `(file_hash, po_extraction_version)` and never persists extraction results or disk files until you explicitly confirm **Save PO**.
5. **Optional Extraction-Cache Pre-Warming for Predictable Live Demos:**
   - Because `extraction_cache` keys extracted JSON by `(file_hash, extraction_version)` (`v1`) and is **preserved across `Reset demo data`**, you can run the scenario set once beforehand as a dry run, then click **Reset demo data** right before presenting.
   - On reset, all runs and PO balances return to zero cleanly, **while deterministic pipeline replay (`Stages 1, 3–7`), SSE streaming, audit logging, and PO accumulation run with near-instant cached Stage 2 extraction** (eliminating network latency spikes). Note transparently during the walkthrough if scenarios are hitting `(file_hash, v1)` cache vs. live Gemini Vision calls.

---

## Recommended Scenario Sequence & Why Order Matters

- **Do not run Scenario `#5` before `#1`:** Scenario `#5` tests exact duplicate rejection (`duplicate_exact`) against Scenario `#1` (`VND-001`, `NS20261001`, `$2,160.00`).
- **Run `#4a -> #4b -> #4c` sequentially against `PO-2026-1004`:** Demonstrates stateful cross-invoice accumulation against a single `$10,000.00` / `100`-unit PO (`2%` tolerance cap = `$10,200.00`).
- **Rate-limit margin:** `POST /api/runs` permits `30` submissions/minute per IP (`DEFAULT_RUN_CREATE_RATE_LIMIT`), comfortably covering all scenarios run sequentially.

---

## Step-by-Step Script

### 0:00 – 0:30 | Baseline Context (`/vendors`, `/purchase-orders` & `/`)
- Open **Vendors** (`/vendors`) and **Purchase Orders** (`/purchase-orders`) briefly (or combined **Vendors & POs** `/reference`) to show the seeded supplier directory (`13` vendors including `blocked` `VND-008`) and PO ledger (`13` POs with live `Billed` / `Remaining` calculations).
- Return to **Dashboard** (`/`) showing zero initial runs (`0` consumed on `PO-2026-1001`..`1007`) and **Active Open PO Exposure** excluding closed (`PO-2026-1008`) and expired (`PO-2026-1009`) POs.

### 0:30 – 1:10 | Step 1: Clean Approval & Split-Screen Inspection (`#1 Happy path`)
- Navigate to **Process Invoice** (`/upload`) and click **`Process Sample`** on **`#1 Happy path`** (`scenario-1.pdf`).
- **What happens:**
  - `Northstar Industrial Supply Inc` (`VND-001`) · `PO-2026-1001` · `$2,160.00` (`$2,000.00` subtotal + 8% separated tax `$160.00`).
  - Point out live 8-stage SSE transitions (`1..17`) and **Stage 1–8 timeline**.
  - Expected outcome: **`Approve`**, signals `[]`, risk score `0`.
  - Click **`Inspect audit log`** on any stage (e.g., `extraction` or `decision`) to show raw input/output JSON snapshots preserved in SQLite `stage_logs`, plus the split-screen `%PDF-` preview.

### 1:10 – 1:45 | Step 2: Approval with Tolerance Warning (`#2 Near tolerance + shipping`)
- Return to `/upload` and run **`#2 Near tolerance + shipping`** (`scenario-2.pdf`).
- **What happens:**
  - `Cascade Precision Components LLC` (`VND-002`) · `PO-2026-1002` (`$2,000.00`) · Invoice `$2,030.00` (includes `$30.00` Shipping & Handling, `+1.5%`, embedded tax).
  - Expected outcome: **`Approve`** with warnings `amount_vs_po_tolerance_warn` and `cumulative_billing_tolerance_warn`.
- **Key talking point:** Extra shipping charges stay inside the `2%` (`200 bps` / `$2,040.00`) cap and `line_items_sum` passes cleanly even with embedded tax, demonstrating warning transparency without blocking payment.

### 1:45 – 2:20 | Step 3: Business-Rule Violation Flag (`#3 Outside tolerance`)
- Run **`#3 Outside tolerance`** (`scenario-3.pdf`).
- **What happens:**
  - `BlueRidge Packaging Solutions Corp` (`VND-003`) · `PO-2026-1003` (`$3,000.00`) · Invoice `$3,180.00` (`+6%` unit prices).
  - Expected outcome: **`Flag for review`** (`Tier 3`) with `amount_vs_po_exceeded`, `line_items_vs_po_failed`, and `cumulative_billing_exceeded`.
- **Key talking point:** Open **PO & Vendor Match** tab -> **PO Line Items & Quantity Matching** to show per-line `Invoice unit`, `PO unit`, and `Max cap` highlights—and note how `"Corrugated Shipping Cartons 18x14x12"` was matched to PO Line #1 first before extra-charge keyword filtering.

### 2:20 – 3:25 | Step 4: Stateful Cumulative PO Ledger (`#4a -> #4b -> #4c`)
- Run **`#4a` (`scenario-4a.pdf`)**, **`#4b` (`scenario-4b.pdf`)**, and **`#4c` (`scenario-4c.pdf`)** in strict order (`VND-004` Summit Cloud Infrastructure Ltd, `PO-2026-1004` = `100` units / `$10,000.00`, cap `$10,200.00`).
- **What happens:**
  1. **`#4a`** (`$4,000.00` / `40` units) -> **`Approve`** (`[]`). PO remaining drops to `$6,000.00` (`60` units).
  2. **`#4b`** (`$3,500.00` / `35` units) -> **`Approve`** (`[]`). Cumulative billed reaches `$7,500.00` (`75` units; remaining `$2,500.00` / `25` units).
  3. **`#4c`** (`$3,000.00` / `30` units) -> **`Flag for review`** with `cumulative_billing_exceeded` and `line_items_vs_po_failed` (per-line quantity check shows `30` invoiced vs `25` remaining units).
- **Key talking point:** On `#4c`, point out **Prior Qualifying Invoices Included** (`SCI2026401`, `SCI2026402`), projected cumulative `$10,500.00` (`-$500.00` projected remaining), `105` aggregated units (`> 25` remaining), and confirm **Live DB rem** stays `$2,500.00` because unapproved `Flag for review` runs never consume PO budget!

### 3:25 – 3:55 | Step 5: Exact Duplicate Rejection (`#5 Duplicate resubmission`)
- Run **`#5 Duplicate resubmission`** (`scenario-5.pdf`).
- **What happens:**
  - `VND-001` / `PO-2026-1001` / `NS-2026-1001` / `$2,160.00` in a completely redesigned **`Two-column · Footer PO`** PDF layout (`modern_two_column_footer_po`, different file hash from Scenario `#1`).
  - Expected outcome: **`Reject`** (`Tier 1`) triggered by `duplicate_exact` (alongside `line_items_vs_po_failed` and `cumulative_billing_exceeded`; risk score `100`).
- **Key talking point:** Hash-only dedup would miss this layout change; VOLT matches normalized vendor ID + normalized invoice number (`NS20261001`) + exact integer cents (`216000`). Confirm `PO-2026-1001` stays unaffected (`$0.00` remaining, not double-billed).

### 3:55 – 4:35 | Step 6: Missing Info Holds (`#6 Scanned` & `#7 Missing PO`)
- Run **`#6 Scanned, missing invoice number`** (`scenario-6.pdf`) and **`#7 Missing PO reference`** (`scenario-7.pdf`).
- **What happens:**
  - **`#6`**: Image-only raster PDF (1.8° rotation + scanner noise, zero selectable text, `VND-006` / `PO-2026-1005` / `$2,000.00`) -> **`Request info`** (`Tier 2`) with `required_fields_missing`. Notice Gemini extracts every printed field cleanly without hallucinating an invoice number.
  - **`#7`**: `Harborview Logistics Services Co` (`VND-005` / `$1,800.00`, PO omitted) -> **`Request info`** (`Tier 2`) with `required_fields_missing` + `po_missing`.

### 4:35 – 5:00 | Step 7: Vendor Lookalike Detection (`#8`) & History Wrap-Up
- Run **`#8 Lookalike vendor`** (`scenario-8.pdf`): `Horison Semicon Supply Inc` / `PO-2026-1007` / `$3,000.00`.
  - Expected outcome: **`Flag for review`** (`Tier 3`) with `vendor_lookalike` (`0.750` similarity against `Horizon Semiconductor Supply Inc`, inside `[0.65, 0.80]`). Highlight **Vendor Verification** details and the clerk action note.
- Finish on **Invoice History** (`/runs`) filtering by `Decision = Flag for review` or searching `PO-2026-1004`, and **Dashboard** (`/`) showing decision distribution across all completed runs.

---

## V1.1 Vendor & Purchase Order Onboarding Walkthrough

Use the isolated V1.1 test pack in [server/test-invoices/v1_1](./server/test-invoices/v1_1) (`npm run generate-v11-pack` to regenerate if needed, and `npm run check-po-extraction` to verify live Gemini PO extraction when `GEMINI_API_KEY` is configured):

1. **Register Vendor (`/vendors` -> `Add vendor`):**
   - Enter `Kestrel Robotics Manufacturing Inc`, alias `Kestrel Robotics`, Tax ID `84-2910475`, status `approved`, and click **Save vendor**.
   - Confirms normalized uniqueness, assigns sequential ID `VND-105`, and updates the Vendors table immediately. (Re-submitting triggers `409 VENDOR_CONFLICT`; submitting a lookalike such as `Kestrel Robotic Manufacturing Inc` prompts `409 SIMILAR_VENDOR` requiring explicit confirmation.)
2. **Upload & Review PO PDF (`/purchase-orders` -> `Add purchase order`):**
   - Upload `server/test-invoices/v1_1/po-incomplete.pdf` (`PO-2026-3502`) to show missing `valid_from`, `valid_until`, and `tax_amount` highlighted for human entry without AI fabrication.
   - Upload `server/test-invoices/v1_1/po-clean.pdf` (`PO-2026-3501`, `$6,600.00` subtotal + `$528.00` tax = `$7,128.00`), explicitly select `VND-105`, check tax confirmation, and click **Confirm & save PO**.
   - Note: altering a line price so printed and calculated amounts diverge triggers `400 PRINTED_DISCREPANCY` and blocks saving until corrected.
3. **Process Invoice Against Newly Created PO (`/upload`):**
   - Upload `server/test-invoices/v1_1/invoice-for-new-po.pdf` (`INV-KR-9001` referencing `PO-2026-3501`).
   - Immediately resolves `VND-105` and `PO-2026-3501` without restarting, approving cleanly (`Approve`, `$0.00` remaining on `PO-2026-3501`).
