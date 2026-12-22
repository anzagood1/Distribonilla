import type { Product } from '../types/product';

export const IVA_RATE = 0.15;
export const IVA_PERCENT = Math.round(IVA_RATE * 100);

export interface CartLine {
  product: Product;
  cantidad: number;
}

export interface SaleTotals {
  subtotalSinIva: number;
  subtotalConIva: number;
  subtotal: number;
  iva: number;
  total: number;
  unidades: number;
}

const toCents = (value: number) => Math.round(value * 100);
const fromCents = (cents: number) => cents / 100;

export function lineSubtotal(line: CartLine): number {
  return fromCents(toCents(line.product.precio_unitario) * line.cantidad);
}

export function calculateSaleTotals(lines: CartLine[]): SaleTotals {
  let sinIvaCents = 0;
  let conIvaCents = 0;
  let unidades = 0;

  for (const line of lines) {
    const cents = toCents(line.product.precio_unitario) * line.cantidad;
    if (line.product.aplica_iva) {
      conIvaCents += cents;
    } else {
      sinIvaCents += cents;
    }
    unidades += line.cantidad;
  }

  const ivaCents = Math.round(conIvaCents * IVA_RATE);
  const subtotalCents = sinIvaCents + conIvaCents;

  return {
    subtotalSinIva: fromCents(sinIvaCents),
    subtotalConIva: fromCents(conIvaCents),
    subtotal: fromCents(subtotalCents),
    iva: fromCents(ivaCents),
    total: fromCents(subtotalCents + ivaCents),
    unidades,
  };
}

export function clampQuantity(value: number, stock: number): number {
  if (!Number.isFinite(value) || stock < 1) {
    return 1;
  }
  return Math.min(Math.max(Math.trunc(value), 1), stock);
}

export function formatMoney(value: number): string {
  return `$${value.toFixed(2)}`;
}
