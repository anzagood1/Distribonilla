import type { Product } from '../types/product';

export const productTitle = ({ nombre, talla }: Pick<Product, 'nombre' | 'talla'>) =>
  talla ? `${nombre}, talla ${talla}` : nombre;

export const productCount = (amount: number) => `${amount} ${amount === 1 ? 'unidad' : 'unidades'}`;

export function productState({ activo, stock_actual, stock_bajo }: Product) {
  if (!activo) return { label: 'Inactivo', className: 'stock-inactive' };
  if (stock_actual === 0) return { label: 'Agotado', className: 'stock-out' };
  // The API decides what is low.
  if (stock_bajo) return { label: 'Stock bajo', className: 'stock-low' };
  return { label: 'Disponible', className: 'stock-ok' };
}

/** The first filter is the default one. Its value is what the address shows. */
export const productFilters: readonly { value: string; label: string; test: (product: Product) => boolean }[] = [
  { value: '', label: 'Activos', test: (product) => product.activo },
  { value: 'bajo', label: 'Stock bajo', test: (product) => productState(product).label === 'Stock bajo' },
  { value: 'agotados', label: 'Agotados', test: (product) => productState(product).label === 'Agotado' },
  { value: 'inactivos', label: 'Inactivos', test: (product) => !product.activo },
];

const words = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Every word must be in the code, the name or the size, in any order. */
export function matchesSearch(product: Product, search: string) {
  const code = product.codigo.toLowerCase();
  const text = words(`${product.nombre} talla ${product.talla ?? ''}`);
  // One or two letters are a size or the start of a word, not any part of it.
  return words(search).every((word) => code.includes(word) ||
    text.some((part) => word.length < 3 ? part.startsWith(word) : part.includes(word)));
}
