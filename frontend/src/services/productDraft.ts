import type { ProductCreate } from '../types/product';
import { createActorStore } from './actorStore';

type TextField = Exclude<keyof ProductCreate, 'aplica_iva'>;
export type ProductErrors = Partial<Record<TextField, string>>;
export type ProductDraft = Readonly<Record<TextField, string> & {
  aplica_iva: boolean;
  /** The same for every attempt, so that the server never creates the product twice. */
  key: string;
  /** Moment of the first attempt that nobody has confirmed: it is on its way or its answer was lost. */
  unansweredSince?: number;
}>;

export const newProductDraft = (): ProductDraft => ({
  nombre: '', descripcion: '', precio_unitario: '', talla: '', stock_actual: '', stock_minimo: '',
  aplica_iva: true, key: crypto.randomUUID(),
});

export const productDrafts = createActorStore<ProductDraft>();

export const wholeNumberError = 'Usa un número entero igual o mayor que cero.';

function priceError(price: string) {
  if (!price) return 'Ingresa el precio unitario.';
  if (!/^\d+([.,]\d{1,2})?$/.test(price)) return 'Escribe el precio como 9.50, sin símbolos.';
  if (toNumber(price) <= 0) return 'El precio debe ser mayor que cero.';
  if (toNumber(price) > 999_999_999) return 'El precio excede el límite permitido.';
}

function nameError(name: string) {
  if (!name) return 'Ingresa el nombre del producto.';
  if (name.length < 2) return 'Usa al menos 2 caracteres.';
}

const stockError = (stock: string) => /^\d*$/.test(stock) ? undefined : wholeNumberError;
const toNumber = (value: string) => Number(value.replace(',', '.'));

export function validateProduct(draft: ProductDraft): ProductErrors {
  return {
    nombre: nameError(draft.nombre.trim()),
    precio_unitario: priceError(draft.precio_unitario.trim()),
    stock_actual: stockError(draft.stock_actual.trim()),
    stock_minimo: stockError(draft.stock_minimo.trim()),
  };
}

export function toProduct(draft: ProductDraft): ProductCreate {
  return {
    nombre: draft.nombre.trim(),
    descripcion: draft.descripcion.trim() || null,
    precio_unitario: toNumber(draft.precio_unitario.trim()),
    talla: draft.talla.trim() || null,
    // An empty stock is zero.
    stock_actual: Number(draft.stock_actual),
    stock_minimo: Number(draft.stock_minimo),
    aplica_iva: draft.aplica_iva,
  };
}
