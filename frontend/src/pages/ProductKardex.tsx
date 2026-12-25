import { useCallback, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Boxes, CalendarDays, Home, RefreshCw, X } from 'lucide-react';
import { getProductMovements, getProducts, type InventoryRead } from '../services/productService';
import {
  inventoryAccessDenied, inventoryConnectionHelp, inventoryServiceUnavailable, inventorySessionRequired,
  useAuthorizedInventoryRead, useInventoryAuthorization,
} from '../auth/useAuthorizedInventoryRead';

const readErrors: Partial<Record<string, string>> = {
  denied: inventoryAccessDenied,
  unavailable: inventoryServiceUnavailable,
  error: 'No se pudo cargar el historial del producto.',
  'no-session': inventorySessionRequired,
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat('es-EC', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function ProductKardex() {
  const navigate = useNavigate();
  const { productId } = useParams();
  const authorization = useInventoryAuthorization();
  const [reloadKey, setReloadKey] = useState(0);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const filterError = fromDate && toDate && fromDate > toDate
    ? 'La fecha inicial no puede ser posterior a la fecha final.' : '';

  const read = useCallback(async (scope: InventoryRead) => {
    const id = Number(productId);
    const [products, movements] = await Promise.all([
      getProducts(scope),
      getProductMovements(scope, id, fromDate, toDate),
    ]);
    return { product: products.find((item) => item.id === id) ?? null, movements };
  }, [productId, fromDate, toDate]);
  const inventory = useAuthorizedInventoryRead(authorization, filterError ? null : read, reloadKey);
  const product = inventory.data?.product;
  const movements = inventory.data?.movements ?? [];
  const loading = inventory.status === 'loading';
  const error = readErrors[inventory.status] ?? '';

  let movementContent: ReactNode;
  if (loading) {
    movementContent = (
      <div className="catalog-loading kardex-loading">
        {[0, 1, 2].map((item) => (
          <div className="product-skeleton" key={item}>
            <div className="skeleton-block skeleton-icon" />
            <div className="skeleton-lines">
              <div className="skeleton-block skeleton-title" />
              <div className="skeleton-block skeleton-subtitle" />
            </div>
          </div>
        ))}
      </div>
    );
  } else if (error) {
    movementContent = (
      <div className="catalog-error" role="alert">
        <div>
          <strong>{error}</strong>
          {inventory.status === 'error' && <p>{inventoryConnectionHelp}</p>}
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => setReloadKey((value) => value + 1)}
        >
          Reintentar
        </button>
      </div>
    );
  } else if (movements.length === 0) {
    movementContent = (
      <div className="empty-state kardex-empty">
        <div className="empty-icon"><Boxes size={28} /></div>
        <h3>Sin movimientos registrados</h3>
        <p>
          {fromDate || toDate
            ? 'No existen movimientos en el período seleccionado.'
            : 'Las entradas y salidas de este producto aparecerán aquí.'}
        </p>
      </div>
    );
  } else {
    movementContent = (
      <section className="kardex-card">
        <div className="kardex-summary">
          <div>
            <span>Movimientos</span>
            <strong>{movements.length}</strong>
          </div>
          <div>
            <span>Entradas</span>
            <strong>{movements.filter((movement) => movement.tipo === 'entrada').length}</strong>
          </div>
          <div>
            <span>Salidas</span>
            <strong>{movements.filter((movement) => movement.tipo === 'salida').length}</strong>
          </div>
        </div>

        <div className="kardex-table-container">
          <table className="kardex-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Motivo</th>
                <th>Cantidad</th>
                <th>Stock anterior</th>
                <th>Stock resultante</th>
              </tr>
            </thead>
            <tbody>
              {movements.map((movement) => (
                <tr key={movement.id}>
                  <td data-label="Fecha">
                    <strong>{formatDate(movement.fecha)}</strong>
                    {movement.notas && <span className="movement-note">{movement.notas}</span>}
                  </td>
                  <td data-label="Tipo">
                    <span className={`movement-badge ${movement.tipo}`}>
                      {movement.tipo === 'entrada' ? 'Entrada' : 'Salida'}
                    </span>
                  </td>
                  <td data-label="Motivo">{movement.motivo}</td>
                  <td data-label="Cantidad" className={movement.tipo}>{movement.tipo === 'entrada' ? '+' : '-'}{movement.cantidad}</td>
                  <td data-label="Stock anterior">{movement.stock_anterior}</td>
                  <td data-label="Stock resultante"><strong>{movement.stock_resultante}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  return (
    <main className="products-page create-product-page kardex-page">
      <div className="kardex-content">
        <header className="kardex-header">
          <div>
            <button
              type="button"
              className="back-button"
              onClick={() => void navigate('/productos')}
            >
              <ArrowLeft size={16} />
              Volver al catálogo
            </button>
            <button
              type="button"
              className="back-button kardex-home-button"
              onClick={() => void navigate('/home')}
            >
              <Home size={16} /> Inicio
            </button>
            <span className="eyebrow">Historial de inventario</span>
            <h1>{product?.nombre ?? 'Kardex del producto'}</h1>
            {product && (
              <p>
                Stock actual: <strong>{product.stock_actual}</strong> · Stock mínimo:{' '}
                <strong>{product.stock_minimo}</strong>
              </p>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Actualizar kardex"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            <RefreshCw size={18} />
          </button>
        </header>

        <section className="kardex-filters" aria-label="Filtros por fecha">
          <div className="filter-title">
            <CalendarDays size={18} />
            <div>
              <strong>Filtrar por período</strong>
              <span>Consulta movimientos dentro de un rango de fechas.</span>
            </div>
          </div>
          <label htmlFor="kardex-from-date">
            <span>Desde</span>
            <input
              id="kardex-from-date"
              type="date"
              value={fromDate}
              onChange={(event) => setFromDate(event.target.value)}
            />
          </label>
          <label htmlFor="kardex-to-date">
            <span>Hasta</span>
            <input
              id="kardex-to-date"
              type="date"
              value={toDate}
              onChange={(event) => setToDate(event.target.value)}
            />
          </label>
          {(fromDate || toDate) && (
            <button
              type="button"
              className="clear-date-filter"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
            >
              <X size={15} /> Limpiar
            </button>
          )}
          {filterError && <p className="filter-error" role="alert">{filterError}</p>}
        </section>

        {movementContent}
      </div>
    </main>
  );
}

export default ProductKardex;
