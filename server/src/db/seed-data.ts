import type { PurchaseOrder, SettingsMap, Vendor } from '@paypilot/shared';

const SEED_CREATED_AT = '2026-01-01T00:00:00.000Z';

export const DEFAULT_SETTINGS: SettingsMap = {
  tolerance_bps: 200,
  tax_rounding_tolerance_cents: 1,
  duplicate_window_days: 7,
  low_confidence_threshold: 0.75,
  vendor_match_probable_threshold: 0.80,
  vendor_match_lookalike_threshold: 0.65,
  vendor_match_ambiguity_margin: 0.05,
  tax_id_warn_distance: 1,
  max_upload_size_mb: 10,
  max_pages: 10,
};

export const SEED_VENDORS: ReadonlyArray<Vendor> = [
  // Scenario vendors (VND-001..VND-007)
  {
    id: 'VND-001',
    name: 'Northstar Industrial Supply Inc',
    normalized_name: 'northstar industrial supply',
    aliases: ['Northstar Industrial', 'Northstar Supply Co'],
    tax_id: '943827104',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-002',
    name: 'Cascade Precision Components LLC',
    normalized_name: 'cascade precision components',
    aliases: ['Cascade Precision'],
    tax_id: '472910538',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-003',
    name: 'BlueRidge Packaging Solutions Corp',
    normalized_name: 'blueridge packaging solutions',
    aliases: ['BlueRidge Packaging'],
    tax_id: '815039264',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-004',
    name: 'Summit Cloud Infrastructure Ltd',
    normalized_name: 'summit cloud infrastructure',
    aliases: ['Summit Cloud'],
    tax_id: '639184720',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-005',
    name: 'Harborview Logistics Services Co',
    normalized_name: 'harborview logistics services',
    aliases: ['Harborview Logistics'],
    tax_id: '358471920',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-006',
    name: 'Redwood Office Equipment Inc',
    normalized_name: 'redwood office equipment',
    aliases: ['Redwood Office'],
    tax_id: '729405813',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-007',
    name: 'Horizon Semiconductor Supply Inc',
    normalized_name: 'horizon semiconductor supply',
    aliases: ['Horizon Semiconductor'],
    tax_id: '518294067',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },

  // Additional reference vendors (blocked & unverified null tax ID)
  {
    id: 'VND-008',
    name: 'Apex Counterfeit Trading LLC',
    normalized_name: 'apex counterfeit trading',
    aliases: [],
    tax_id: '194827365',
    status: 'blocked',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-009',
    name: 'Silverline Facilities Maintenance Corp',
    normalized_name: 'silverline facilities maintenance',
    aliases: ['Silverline Facilities'],
    tax_id: null,
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },

  // Disjoint history vendors (for Phase 4 pre-warmed seed runs)
  {
    id: 'VND-101',
    name: 'Meridian Janitorial Partners Inc',
    normalized_name: 'meridian janitorial partners',
    aliases: ['Meridian Janitorial'],
    tax_id: '204958173',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-102',
    name: 'Pacific Metro Telecom LLC',
    normalized_name: 'pacific metro telecom',
    aliases: ['Pacific Metro'],
    tax_id: '318492056',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-103',
    name: 'Granite Safety Apparel Ltd',
    normalized_name: 'granite safety apparel',
    aliases: ['Granite Safety'],
    tax_id: '427105938',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'VND-104',
    name: 'Crescent Analytical Labs Corp',
    normalized_name: 'crescent analytical labs',
    aliases: ['Crescent Labs'],
    tax_id: '539201847',
    status: 'approved',
    created_at: SEED_CREATED_AT,
  },
];

export const SEED_PURCHASE_ORDERS: ReadonlyArray<PurchaseOrder> = [
  // Scenario 1 (and Scenario 5 deliberate duplicate reuse per spec.md)
  {
    id: 'PO-2026-1001',
    vendor_id: 'VND-001',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Heavy-Duty Torque Wrench Set',
        quantity: 10,
        unit_price_e4: 1_200_000,
        amount_cents: 120_000,
      },
      {
        line_number: 2,
        description: 'Stainless Fastener Assortment Kit',
        quantity: 20,
        unit_price_e4: 400_000,
        amount_cents: 80_000,
      },
    ],
    subtotal_cents: 200_000,
    tax_cents: 16_000,
    total_cents: 216_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenario 2: +1.5% Shipping & Handling ($30.00 on $2,000.00 PO)
  {
    id: 'PO-2026-1002',
    vendor_id: 'VND-002',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'CNC Machined Aluminum Bracket',
        quantity: 25,
        unit_price_e4: 800_000,
        amount_cents: 200_000,
      },
    ],
    subtotal_cents: 200_000,
    tax_cents: 0,
    total_cents: 200_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenario 3: Unit prices +6% above PO
  {
    id: 'PO-2026-1003',
    vendor_id: 'VND-003',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Corrugated Shipping Cartons 18x14x12',
        quantity: 50,
        unit_price_e4: 500_000,
        amount_cents: 250_000,
      },
      {
        line_number: 2,
        description: 'Reinforced Kraft Packing Tape Rolls',
        quantity: 20,
        unit_price_e4: 250_000,
        amount_cents: 50_000,
      },
    ],
    subtotal_cents: 300_000,
    tax_cents: 0,
    total_cents: 300_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenarios 4a, 4b, 4c: 100 units at $100.00, tax-exempt ($10,000)
  {
    id: 'PO-2026-1004',
    vendor_id: 'VND-004',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Managed Compute Node Allocation',
        quantity: 100,
        unit_price_e4: 1_000_000,
        amount_cents: 1_000_000,
      },
    ],
    subtotal_cents: 1_000_000,
    tax_cents: 0,
    total_cents: 1_000_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenario 6: Vendor F / PO-2026-1005
  {
    id: 'PO-2026-1005',
    vendor_id: 'VND-006',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Ergonomic Task Chair Model R4',
        quantity: 8,
        unit_price_e4: 2_500_000,
        amount_cents: 200_000,
      },
    ],
    subtotal_cents: 200_000,
    tax_cents: 0,
    total_cents: 200_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenario 7: Vendor E / PO-2026-1006
  {
    id: 'PO-2026-1006',
    vendor_id: 'VND-005',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Regional Freight Pallet Handling',
        quantity: 12,
        unit_price_e4: 1_500_000,
        amount_cents: 180_000,
      },
    ],
    subtotal_cents: 180_000,
    tax_cents: 0,
    total_cents: 180_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Scenario 8: Vendor G / PO-2026-1007
  {
    id: 'PO-2026-1007',
    vendor_id: 'VND-007',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Industrial Microcontroller Array',
        quantity: 40,
        unit_price_e4: 750_000,
        amount_cents: 300_000,
      },
    ],
    subtotal_cents: 300_000,
    tax_cents: 0,
    total_cents: 300_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Reference: Closed PO
  {
    id: 'PO-2026-1008',
    vendor_id: 'VND-009',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'HVAC Filter Replacement Service',
        quantity: 5,
        unit_price_e4: 1_000_000,
        amount_cents: 50_000,
      },
    ],
    subtotal_cents: 50_000,
    tax_cents: 0,
    total_cents: 50_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'closed',
    created_at: SEED_CREATED_AT,
  },

  // Reference: Expired PO (valid_until in the past; expired is derived via asOf > valid_until)
  {
    id: 'PO-2026-1009',
    vendor_id: 'VND-009',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Annual Fire Suppression Inspection',
        quantity: 10,
        unit_price_e4: 1_000_000,
        amount_cents: 100_000,
      },
    ],
    subtotal_cents: 100_000,
    tax_cents: 0,
    total_cents: 100_000,
    valid_from: '2025-01-01',
    valid_until: '2025-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },

  // Disjoint history POs (for Phase 4 pre-warmed seed runs)
  {
    id: 'PO-2026-2001',
    vendor_id: 'VND-101',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Monthly Facility Cleaning Retainer',
        quantity: 4,
        unit_price_e4: 2_500_000,
        amount_cents: 100_000,
      },
    ],
    subtotal_cents: 100_000,
    tax_cents: 0,
    total_cents: 100_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'PO-2026-2002',
    vendor_id: 'VND-102',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Dedicated Fiber Trunk Bandwidth',
        quantity: 6,
        unit_price_e4: 3_000_000,
        amount_cents: 180_000,
      },
    ],
    subtotal_cents: 180_000,
    tax_cents: 0,
    total_cents: 180_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'PO-2026-2003',
    vendor_id: 'VND-103',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'High-Visibility Safety Vest Pack',
        quantity: 30,
        unit_price_e4: 300_000,
        amount_cents: 90_000,
      },
    ],
    subtotal_cents: 90_000,
    tax_cents: 0,
    total_cents: 90_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },
  {
    id: 'PO-2026-2004',
    vendor_id: 'VND-104',
    currency: 'USD',
    line_items: [
      {
        line_number: 1,
        description: 'Materials Compliance Lab Assay',
        quantity: 10,
        unit_price_e4: 4_000_000,
        amount_cents: 400_000,
      },
    ],
    subtotal_cents: 400_000,
    tax_cents: 0,
    total_cents: 400_000,
    valid_from: '2026-01-01',
    valid_until: '2027-12-31',
    status: 'open',
    created_at: SEED_CREATED_AT,
  },
];
