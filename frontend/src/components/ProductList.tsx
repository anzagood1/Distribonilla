import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import type { Product } from '../types/product';
import { formatPrice } from '../utils/format';
import { matchesSearch, productFilters, productState, productTitle } from '../utils/products';

const PAGE_SIZE = 50;

export type ListView = Readonly<{ search: string; filter: string; page: number }>;

interface ProductListProps {
  readonly products: Product[];
  readonly view: ListView;
  readonly selectedId: number | undefined;
  readonly refreshing: boolean;
  /** Address of the list with some change, or of a product keeping the list. */
  readonly address: (change: Partial<ListView>, productId?: number) => string;
  readonly onFilter: (filter: string) => void;
  readonly onClear: () => void;
  readonly onRefresh: () => void;
}

export function ProductList({
  products, view, selectedId, refreshing, address, onFilter, onClear, onRefresh,
}: ProductListProps) {
  const list = useRef<HTMLElement>(null);
  const { test } = productFilters.find(({ value }) => value === view.filter) ?? productFilters[0];
  const found = useMemo(
    () => products.filter((product) => test(product) && matchesSearch(product, view.search)),
    [products, test, view.search],
  );
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(view.page, pages);
  const first = (page - 1) * PAGE_SIZE;

  const shownPage = useRef(view.page);
  useEffect(() => {
    // A search also returns to the first page, but the person is still writing.
    const changed = shownPage.current !== view.page && !document.activeElement?.matches('input');
    shownPage.current = view.page;
    if (!changed) return;
    list.current?.focus();
    list.current?.scrollIntoView?.();
  }, [view.page]);

  return (
    <section ref={list} tabIndex={-1} className="product-list" aria-label="Lista de productos">
      <div className="product-filters">
        {productFilters.map((filter) => (
          <button key={filter.value} type="button" aria-pressed={filter.test === test} onClick={() => onFilter(filter.value)}>
            {filter.label}, {products.filter(filter.test).length}
          </button>
        ))}
      </div>
      <p role="status" className="visually-hidden">
        {view.search && `${found.length} ${found.length === 1 ? 'producto encontrado' : 'productos encontrados'}`}
      </p>
      {found.length === 0 ? (
        <div className="notice">
          <strong>No hay productos que coincidan.</strong>
          <p>Revisa el texto o quita los filtros.</p>
          <button type="button" className="secondary-button" onClick={onClear}>Ver todos los activos</button>
        </div>
      ) : (
        <ul>
          {found.slice(first, first + PAGE_SIZE).map((product) => {
            const state = productState(product);
            return (
              <li key={product.id}>
                <Link id={`producto-${product.id}`} className="product-row" to={address({ page }, product.id)}
                  aria-current={product.id === selectedId || undefined}>
                  <span className="product-name">{productTitle(product)}</span>
                  <span className="product-code">{product.codigo}</span>
                  <span className="price">{formatPrice(product.precio_unitario)}</span>
                  <span className="product-stock">
                    <strong>{product.stock_actual}</strong><span className="visually-hidden"> unidades</span>
                    <span className={state.className}>{state.label}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <footer className="list-footer">
        {pages > 1 && (
          <nav aria-label="Páginas de la lista">
            {page > 1 && <Link to={address({ page: page - 1 }, selectedId)} aria-label="Página anterior">Anterior</Link>}
            <span>{first + 1} a {Math.min(first + PAGE_SIZE, found.length)} de {found.length}</span>
            {page < pages && <Link to={address({ page: page + 1 }, selectedId)} aria-label="Página siguiente">Siguiente</Link>}
          </nav>
        )}
        <button type="button" className="refresh-button" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? 'Actualizando…' : 'Actualizar lista'}
        </button>
      </footer>
    </section>
  );
}
