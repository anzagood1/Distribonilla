import { isAxiosError } from 'axios';
import { inventoryServiceUnavailable } from '../auth/useAuthorizedInventoryRead';
import type { Category, Product, ProductChange } from '../types/product';
import { formatPrice } from '../utils/format';
import { createActorStore } from './actorStore';
import { rejectedIn, toProduct, validateProduct, type ProductErrors, type ProductValues } from './productDraft';
import { SESSION_CHANGED } from './serverWake';

type EditValues = Omit<ProductValues, 'stock_actual'>;
export type ProductEdit = Readonly<{
  /** The product as the person saw it. The server compares it with the current one. */
  original: Product;
  values: EditValues;
  saving?: boolean;
  /** An attempt had no answer: nobody knows whether it was saved. */
  unanswered?: boolean;
}>;

export const productEdits = createActorStore<ProductEdit>();

const toValues = (product: Product): EditValues => ({
  nombre: product.nombre, talla: product.talla ?? '', descripcion: product.descripcion ?? '',
  categoria_id: String(product.categoria_id ?? ''),
  precio_unitario: Number(product.precio_unitario).toFixed(2), stock_minimo: String(product.stock_minimo),
  aplica_iva: product.aplica_iva,
});
export const newProductEdit = (product: Product): ProductEdit => ({ original: product, values: toValues(product) });

function touched({ original, values }: ProductEdit) {
  const before = toValues(original);
  return (Object.keys(values) as (keyof EditValues)[]).filter((field) => values[field] !== before[field]);
}

export const isEdited = (edit: ProductEdit) => touched(edit).length > 0;

/** An old value that nobody touched does not prevent saving the rest. */
export function validateEdit(edit: ProductEdit): ProductErrors {
  const errors = validateProduct({ ...edit.values, stock_actual: '' });
  return Object.fromEntries(touched(edit).filter((field) => field !== 'aplica_iva' && errors[field])
    .map((field) => [field, errors[field as keyof ProductErrors]]));
}

/** Only what changed. */
export function toChange(edit: ProductEdit, withCategory: boolean): Partial<Omit<Product, 'id'>> {
  const next = toProduct({ ...edit.values, stock_actual: '' }, withCategory);
  // The server stores the size like this.
  const product = { ...next, talla: next.talla?.toUpperCase() ?? null };
  return Object.fromEntries(touched(edit).filter((field) => field in product && product[field] !== edit.original[field])
    .map((field) => [field, product[field]]));
}

const seenFields = ['nombre', 'talla', 'descripcion', 'precio_unitario', 'stock_minimo', 'aplica_iva', 'activo'] as const;
export const whatWasSeen = (product: Product, withCategory: boolean): ProductChange['esperado'] => ({
  ...Object.fromEntries(seenFields.map((field) => [field, product[field]])),
  ...(withCategory && { categoria_id: product.categoria_id }),
});

/** What the person did not touch takes the new values. What was written stays. */
export function rebase(edit: ProductEdit, current: Product): ProductEdit {
  const written = Object.fromEntries(touched(edit).map((field) => [field, edit.values[field]]));
  return { original: current, values: { ...toValues(current), ...written } };
}

/** "Precio: $30.00" for each thing that is no longer as it was. */
export function differences(before: Product, now: Product, categories: Category[]) {
  const categoryOf = ({ categoria_id }: Product) =>
    categoria_id === null ? 'ninguna' : categories.find(({ id }) => id === categoria_id)?.nombre ?? 'otra';
  const shown = (product: Product) => [
    `Nombre: ${product.nombre}`, `Talla: ${product.talla ?? 'ninguna'}`, `Descripción: ${product.descripcion ?? 'ninguna'}`,
    `Precio: ${formatPrice(product.precio_unitario)}`, `Stock mínimo: ${product.stock_minimo}`,
    `Aplica IVA: ${product.aplica_iva ? 'sí' : 'no'}`, `Estado: ${product.activo ? 'activo' : 'inactivo'}`,
    ...(categories.length > 0 ? [`Categoría: ${categoryOf(product)}`] : []),
  ];
  const old = shown(before);
  return shown(now).filter((line, index) => line !== old[index]);
}

export type ChangeFailure = Readonly<{
  message?: string;
  fields?: ProductErrors;
  /** The product as it is now: it changed since the person saw it. */
  current?: Product;
  unanswered?: boolean;
}>;

export function explainChange(error: unknown): ChangeFailure {
  const invalid = { message: 'No se guardó. Revisa los datos e inténtalo de nuevo.' };
  if (!isAxiosError<{ detail?: unknown; actual?: Product }>(error)) return invalid;
  if (error.code === SESSION_CHANGED) {
    return { message: 'No se guardó: tu sesión terminó o en este navegador entró otra persona. Vuelve a iniciar sesión con tu cuenta, lo que escribiste seguirá aquí.' };
  }
  const { status, data } = error.response ?? {};
  switch (status) {
    case 401: return { message: 'No se guardó: tu sesión terminó. Vuelve a iniciar sesión, lo que escribiste seguirá aquí.' };
    case 403: return { message: 'No se guardó: solo un administrador puede hacer este cambio.' };
    case 404: return { message: 'No se guardó: este producto ya no existe.' };
    case 409: return data?.actual ? { current: data.actual } : invalid;
    case 422: {
      const fields = rejectedIn(data?.detail);
      return fields ? { fields } : invalid;
    }
    case 503: return { message: inventoryServiceUnavailable };
    // The server recognizes the same change: sending it again is safe.
    default: return { message: 'El servidor no respondió y no sabemos si se guardó. Puedes intentarlo otra vez sin problema.', unanswered: true };
  }
}
