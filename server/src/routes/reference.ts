import { Router, type Response } from 'express';
import {
  PurchaseOrdersListResponseSchema,
  SamplesListResponseSchema,
  VendorsListResponseSchema,
} from '@paypilot/shared';
import type { SqliteDb } from '../db/connection.js';
import {
  getPurchaseOrderWithBalanceById,
  listPurchaseOrdersWithBalances,
} from '../db/purchase-orders.repo.js';
import { getRunStats } from '../db/runs.repo.js';
import { listVendors } from '../db/vendors.repo.js';
import {
  DEFAULT_TEST_INVOICES_DIR,
  loadSampleManifest,
} from '../services/intake-files.js';

export interface ReferenceRouterOptions {
  db: SqliteDb;
  testInvoicesDir?: string;
  sendError: (
    res: Response,
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) => void;
}

export function createReferenceRouter(options: ReferenceRouterOptions): Router {
  const { db, sendError } = options;
  const testInvoicesDir = options.testInvoicesDir ?? DEFAULT_TEST_INVOICES_DIR;
  const router = Router();

  router.get('/stats', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(getRunStats(db));
  });

  router.get('/vendors', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(VendorsListResponseSchema.parse({ items: listVendors(db) }));
  });

  router.get('/purchase-orders', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(
      PurchaseOrdersListResponseSchema.parse({
        items: listPurchaseOrdersWithBalances(db),
      }),
    );
  });

  router.get('/purchase-orders/:id', (req, res) => {
    const poId = req.params.id ?? '';
    const po = getPurchaseOrderWithBalanceById(db, poId);
    if (!po) {
      sendError(res, 404, 'PO_NOT_FOUND', `Purchase order "${poId}" was not found`);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(po);
  });

  router.get('/samples', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(
      SamplesListResponseSchema.parse({
        items: loadSampleManifest(testInvoicesDir),
      }),
    );
  });

  return router;
}
