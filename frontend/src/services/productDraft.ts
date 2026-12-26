import type { ProductCreate } from '../types/product';
import { createActorStore } from './actorStore';

type TextField = Exclude<keyof ProductCreate, 'aplica_iva'>;
export type ProductErrors = Partial<Record<TextField, string>>;
/** What is written in the form. */
export type ProductValues = Readonly<Record<TextField, string> & { aplica_iva: boolean }>;
export type ProductDraft = Readonly<ProductValues & {
  /** The same for every attempt, so that the server never creates the product twice. */
  key: string;
  /** Moment of the first attempt that nobody has confirmed: it is on its way or its answer was lost. */
  unansweredSince?: number;
}>;

export const newProductDraft = (): ProductDraft => ({
  nombre: '', descripcion: '', categoria_id: '', precio_unitario: '', talla: '', stock_actual: '', stock_minimo: '',
  aplica_iva: true, key: crypto.randomUUID(),
});

export const productDrafts = createActorStore<ProductDraft>();

const wholeNumberError = 'Usa un número entero igual o mayor que cero.';

const rejectedFields: Required<ProductErrors> = {
  nombre: 'Usa un nombre de hasta 150 caracteres.',
  descripcion: 'Usa una descripción más corta.',
  categoria_id: 'Esta categoría ya no existe. Elige otra o déjalo sin categoría.',
  precio_unitario: 'Escribe un precio mayor que cero, con hasta dos decimales.',
  talla: 'Usa una talla de hasta 10 caracteres.',
  stock_actual: wholeNumberError,
  stock_minimo: wholeNumberError,
};

/** The fields that the server names in a 422, with their explanation. */
export function rejectedIn(detail: unknown): ProductErrors | undefined {
  const rejected: { loc?: unknown[] }[] = Array.isArray(detail) ? detail : [];
  const fields = Object.entries(rejectedFields).filter(([field]) => rejected.some(({ loc }) => loc?.[1] === field));
  return fields.length > 0 ? Object.fromEntries(fields) : undefined;
}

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

export function validateProduct(draft: ProductValues): ProductErrors {
  return {
    nombre: nameError(draft.nombre.trim()),
    precio_unitario: priceError(draft.precio_unitario.trim()),
    stock_actual: stockError(draft.stock_actual.trim()),
    stock_minimo: stockError(draft.stock_minimo.trim()),
  };
}

/** The category goes only if there was a list to choose it from: an older server may reject it. */
export function toProduct(draft: ProductValues, withCategory: boolean): ProductCreate {
  return {
    nombre: draft.nombre.trim(),
    descripcion: draft.descripcion.trim() || null,
    ...(withCategory && { categoria_id: Number(draft.categoria_id) || null }),
    precio_unitario: toNumber(draft.precio_unitario.trim()),
    talla: draft.talla.trim() || null,
    // An empty stock is zero.
    stock_actual: Number(draft.stock_actual),
    stock_minimo: Number(draft.stock_minimo),
    aplica_iva: draft.aplica_iva,
  };
}
