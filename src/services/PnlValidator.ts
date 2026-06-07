import type { ActualOrderMetrics, OrderInput, ValidationResult } from "../types.js";

function closeEnough(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= 2;
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat("vi-VN").format(Math.round(value));
}

export class PnlValidator {
  validate(spec: OrderInput, actual: ActualOrderMetrics, screenshotFolder: string): ValidationResult {
    const failures: string[] = [];

    if (!closeEnough(actual.subtotal, spec.expectedSubtotal)) {
      failures.push(`Subtotal lệch ${formatMoney(spec.expectedSubtotal)} vs ${formatMoney(actual.subtotal)}`);
    }
    if (!closeEnough(actual.discount, spec.discount)) {
      failures.push(`Discount lệch ${formatMoney(spec.discount)} vs ${formatMoney(actual.discount)}`);
    }
    if (!closeEnough(actual.vat, spec.expectedVAT)) {
      failures.push(`VAT lệch ${formatMoney(spec.expectedVAT)} vs ${formatMoney(actual.vat)}`);
    }
    if (!closeEnough(actual.grandTotal, spec.expectedGrandTotal)) {
      failures.push(`GrandTotal lệch ${formatMoney(spec.expectedGrandTotal)} vs ${formatMoney(actual.grandTotal)}`);
    }

    return {
      orderCode: spec.orderCode,
      orderNumber: actual.orderNumber,
      expectedSubtotal: spec.expectedSubtotal,
      actualSubtotal: actual.subtotal,
      expectedVAT: spec.expectedVAT,
      actualVAT: actual.vat,
      expectedGrandTotal: spec.expectedGrandTotal,
      actualGrandTotal: actual.grandTotal,
      expectedDiscount: spec.discount,
      actualDiscount: actual.discount,
      status: failures.length ? "FAIL" : "PASS",
      rootCause: failures.length ? failures.join(". ") : "PASS",
      screenshotFolder,
    };
  }
}
