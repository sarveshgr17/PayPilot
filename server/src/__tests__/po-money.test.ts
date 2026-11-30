import { describe, expect, it } from 'vitest';
import {
  calculateLineAmountCentsBigInt,
  calculatePoTotalsBigInt,
  calculatePurchaseOrderAmounts,
  findPoPrintedDiscrepancies,
  parseDecimalStringToScaledBigInt,
  parsePrintedMoneyStringToCents,
  parsePrintedNumericToDecimalString,
  PoMoneyValidationError,
} from '../services/po-money.js';

describe('V1.1 PO money calculation engine (decimal strings & BigInt)', () => {
  it('parses decimal strings without floating-point drift (0.1 + 0.2, 1.005)', () => {
    expect(parseDecimalStringToScaledBigInt('0.1', 4, 'qty')).toBe(1_000n);
    expect(parseDecimalStringToScaledBigInt('1.005', 4, 'price')).toBe(10_050n);
    expect(parseDecimalStringToScaledBigInt('1234.50', 2, 'tax')).toBe(123_450n);
    expect(parsePrintedNumericToDecimalString('$1,234.50', 2)).toBe('1234.50');
    expect(parsePrintedNumericToDecimalString('USD 2,500', 2)).toBe('2500');
    expect(parsePrintedMoneyStringToCents('$1,234.50', 'total')).toBe(123_450);
  });

  it('rounds half-cent boundaries strictly HALF UP using exact BigInt arithmetic', () => {
    // 1 * $10.005 = 1000.5 cents -> 1001 cents
    expect(calculateLineAmountCentsBigInt(10_000n, 100_050n)).toBe(1001n);
    // 1 * $10.0049 = 1000.49 cents -> 1000 cents
    expect(calculateLineAmountCentsBigInt(10_000n, 100_049n)).toBe(1000n);
    // 3 * $0.005 = 1.5 cents -> 2 cents
    expect(calculateLineAmountCentsBigInt(30_000n, 50n)).toBe(2n);
    // 2.5 * $0.005 = 1.25 cents -> 1 cent
    expect(calculateLineAmountCentsBigInt(25_000n, 50n)).toBe(1n);
    // 1 * $0.015 = 1.5 cents -> 2 cents
    expect(calculateLineAmountCentsBigInt(10_000n, 150n)).toBe(2n);
  });

  it('supports 4-decimal quantities and 4-decimal unit prices accurately', () => {
    const calc = calculatePurchaseOrderAmounts({
      tax_amount: '15.25',
      line_items: [
        {
          description: 'Precision Alloy Wire (kg)',
          quantity: '12.3456',
          unit_price: '45.6789',
        },
        {
          description: 'Micro Sensor Chip',
          quantity: '0.1250',
          unit_price: '1200.0040',
        },
      ],
    });

    // 12.3456 * 45.6789 = 563.93342784 dollars = 56393.342784 cents -> 56393 cents
    expect(calc.lineItems[0]?.amount_cents).toBe(56_393);
    expect(calc.lineItems[0]?.unit_price_e4).toBe(456_789);
    expect(calc.lineItems[0]?.quantity).toBe(12.3456);
    // 0.125 * 1200.004 = 150.0005 dollars = 15000.05 cents -> 15000 cents
    expect(calc.lineItems[1]?.amount_cents).toBe(15_000);
    expect(calc.subtotalCents).toBe(71_393);
    expect(calc.taxCents).toBe(1_525);
    expect(calc.totalCents).toBe(72_918);
  });

  it('handles huge products exceeding Number.MAX_SAFE_INTEGER cleanly via BigInt', () => {
    // 1,000,000 * 1,000,000: scaled product is 10^20 (>> MAX_SAFE_INTEGER 9.007e15)
    const qtyE4 = parseDecimalStringToScaledBigInt('1000000', 4, 'qty');
    const unitPriceE4 = parseDecimalStringToScaledBigInt('1000000.0000', 4, 'unit_price');
    const amountCentsBig = calculateLineAmountCentsBigInt(qtyE4, unitPriceE4);
    expect(amountCentsBig).toBe(100_000_000_000_000n); // $1,000,000,000,000.00

    // BigInt sum across 100 max-size lines (> MAX_SAFE_INTEGER) stays exact
    const hugeLines = Array.from({ length: 100 }, () => amountCentsBig);
    const hugeTotals = calculatePoTotalsBigInt(hugeLines, 500n);
    expect(hugeTotals.subtotalCents).toBe(10_000_000_000_000_000n);
    expect(hugeTotals.totalCents).toBe(10_000_000_000_000_500n);

    // Public calculation converting back to SQLite number rejects unsafe JS integer overflow cleanly
    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '0.00',
        line_items: Array.from({ length: 100 }, (_, i) => ({
          description: `Huge line ${String(i + 1)}`,
          quantity: '1000000',
          unit_price: '1000000',
        })),
      }),
    ).toThrow(PoMoneyValidationError);
  });

  it('rejects negative values, zero quantities/prices, excess precision, and over-limit amounts', () => {
    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '-1.00',
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    ).toThrow(PoMoneyValidationError);

    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '1.005',
        line_items: [{ description: 'Item', quantity: '1', unit_price: '10' }],
      }),
    ).toThrow(PoMoneyValidationError);

    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '0',
        line_items: [{ description: 'Item', quantity: '0', unit_price: '10' }],
      }),
    ).toThrow(PoMoneyValidationError);

    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '0',
        line_items: [{ description: 'Item', quantity: '1.12345', unit_price: '10' }],
      }),
    ).toThrow(PoMoneyValidationError);

    expect(() =>
      calculatePurchaseOrderAmounts({
        tax_amount: '0',
        line_items: [{ description: 'Item', quantity: '1000000.0001', unit_price: '10' }],
      }),
    ).toThrow(PoMoneyValidationError);
  });

  it('detects printed-value discrepancies exceeding tax_rounding_tolerance_cents', () => {
    const calculated = calculatePurchaseOrderAmounts({
      tax_amount: '10.00',
      line_items: [
        { description: 'Widget', quantity: '2', unit_price: '50.00' },
      ],
    });

    // 1 cent off is tolerated when tolerance_cents = 1
    expect(
      findPoPrintedDiscrepancies(
        {
          line_items: [
            { description: 'Widget', quantity: '2', unit_price: '50.00', printed_amount: '100.01' },
          ],
          printed_subtotal: '100.01',
          printed_tax: '10.00',
          printed_total: '110.01',
        },
        calculated,
        1,
      ),
    ).toEqual([]);

    // 2 cents or $50 off is rejected
    const discrepancies = findPoPrintedDiscrepancies(
      {
        line_items: [
          { description: 'Widget', quantity: '2', unit_price: '50.00', printed_amount: '95.00' },
        ],
        printed_subtotal: '100.00',
        printed_tax: '10.00',
        printed_total: '160.00',
      },
      calculated,
      1,
    );
    expect(discrepancies.map((d) => d.field)).toEqual(['line_amount', 'total']);
  });
});
