import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Boxes,
  History,
  Minus,
  PackagePlus,
  Home,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  inventoryAccessDenied, inventoryConnectionHelp, inventoryServiceUnavailable, inventorySessionRequired,
  useAuthorizedInventoryRead, useInventoryAuthorization,
} from '../auth/useAuthorizedInventoryRead';
import { getProducts } from '../services/productService';
import {
  expireInventoryMovement, reconcileInventoryMovement, retryInventoryMovement, useInventoryMovement,
} from '../services/inventoryMovementIntent';
import InventoryAdjustmentDialog, {
  type InventoryAdjustmentType,
} from '../components/InventoryAdjustmentDialog';
import type { Product } from '../types/product';

const readErrors: Partial<Record<string, string>> = {
  denied: inventoryAccessDenied,
  unavailable: inventoryServiceUnavailable,
  error: 'No se pudieron cargar los productos.',
  'no-session': inventorySessionRequired,
};
const noProducts: Product[] = [];

function ProductCatalog() {
  const navigate = useNavigate();
  const authorization = useInventoryAuthorization();
  const actor = authorization?.actor;
  const activity = useInventoryMovement(actor);
  const revision = activity?.revision ?? 0;
  const recoveryRef = useRef<HTMLElement>(null);
  const openerId = useRef('');
  const [search, setSearch] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [unsentRetry, setUnsentRetry] = useState('');
  const inventory = useAuthorizedInventoryRead(authorization, getProducts, String(reloadKey) + ':' + revision);
  const products = inventory.data ?? noProducts;
  const pending = inventory.data ? activity?.pending : undefined;
  const loading = inventory.status === 'loading';
  const error = readErrors[inventory.status] ?? '';
  const [adjustment, setAdjustment] = useState<{
    actor: string;
    productId: number;
    type: InventoryAdjustmentType;
  } | null>(null);

  const ownAdjustment = adjustment?.actor === actor ? adjustment : null;
  const adjustedProduct = ownAdjustment
    ? products.find((product) => product.id === ownAdjustment.productId) : undefined;
  const activeAdjustment = loading || adjustedProduct ? ownAdjustment : null;

  useEffect(() => {
    if (pending && !activeAdjustment) {
      expireInventoryMovement(pending.actor, pending.key);
      recoveryRef.current?.focus();
    }
  }, [pending, activeAdjustment]);

  const openAdjustment = (opener: string, productId: number, type: InventoryAdjustmentType) => {
    if (!actor) return;
    openerId.current = opener;
    setAdjustment({ actor, productId, type });
  };

  // A confirmed movement reloads the table, so its button is found again by id.
  // A passive effect could run after the next click and forget its button.
  useLayoutEffect(() => {
    if (!openerId.current || activeAdjustment || pending || loading) return;
    const opener = document.getElementById(openerId.current);
    openerId.current = '';
    if (document.activeElement !== document.body) return;
    // Without stock the exit button is disabled and cannot take the focus.
    const target = opener?.matches(':disabled') ? opener.closest('tr') : opener;
    target?.focus();
  }, [activeAdjustment, pending, loading]);

  const filteredProducts = useMemo(() => {
    const searchValue = search.trim().toLowerCase();

    if (!searchValue) {
      return products;
    }

    return products.filter((product) => {
      const matchesId = String(product.id).includes(searchValue);
      const matchesName = product.nombre.toLowerCase().includes(searchValue);

      return matchesId || matchesName;
    });
  }, [products, search]);

  const renderCatalog = () => {
    if (loading) {
      return (
        <div className="catalog-loading" aria-label="Cargando productos">
          {[0, 1, 2, 3].map((item) => (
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
    }

    if (error) {
      return (
        <div className="catalog-error" role="alert">
          <div className="error-icon"><AlertCircle size={22} /></div>
          <div>
            <strong>{error}</strong>
            {inventory.status === 'error' && <p>{inventoryConnectionHelp}</p>}
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            <RefreshCw size={16} />
            Reintentar
          </button>
        </div>
      );
    }

    if (filteredProducts.length === 0) {
      return (
        <div className="empty-state">
          <div className="empty-icon"><Boxes size={28} /></div>
          <h3>{search ? 'Sin coincidencias' : 'Todavía no hay productos'}</h3>
          <p>
            {search
              ? `No encontramos productos para "${search}".`
              : 'Registra el primer producto para comenzar.'}
          </p>
          {search ? (
            <button type="button" className="secondary-button" onClick={() => setSearch('')}>
              <X size={16} /> Limpiar búsqueda
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              onClick={() => void navigate('/productos/nuevo')}
            >
              <PackagePlus size={17} /> Crear producto
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="table-container">
        <table className="products-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Producto</th>
              <th>Descripción</th>
              <th>Talla</th>
              <th>Precio</th>
              <th>Stock actual</th>
              <th>Stock mínimo</th>
              <th>Acciones</th>
            </tr>
          </thead>

          <tbody>
            {filteredProducts.map((product) => (
              <tr key={product.id} tabIndex={0}>
                <td><span className="product-id">#{product.id}</span></td>
                <td>
                  <div className="product-cell">
                    <span className="product-avatar">{product.nombre.charAt(0).toUpperCase()}</span>
                    <div>
                      <span className="product-name">{product.nombre}</span>
                      <span className="product-code">Código {product.id.toString().padStart(5, '0')}</span>
                    </div>
                  </div>
                </td>
                <td>{product.descripcion || '—'}</td>
                <td>{product.talla ? <span className="size-badge">{product.talla}</span> : '—'}</td>
                <td><strong className="price">${Number(product.precio_unitario).toFixed(2)}</strong></td>
                <td>
                  <span className={`stock-badge ${product.stock_actual <= product.stock_minimo ? 'stock-low' : 'stock-ok'}`}>
                    {product.stock_actual} unidades
                  </span>
                </td>
                <td>{product.stock_minimo}</td>
                <td>
                  <div className="stock-actions">
                    <button
                      type="button"
                      className="stock-adjust-button stock-add"
                      id={`entrada-${product.id}`}
                      onClick={(event) => openAdjustment(event.currentTarget.id, product.id, 'entrada')}
                      disabled={!actor || Boolean(pending)}
                      aria-label={`Aumentar stock de ${product.nombre}`}
                    >
                      <Plus size={14} /> Entrada
                    </button>
                    <button
                      type="button"
                      className="stock-adjust-button stock-remove"
                      id={`salida-${product.id}`}
                      onClick={(event) => openAdjustment(event.currentTarget.id, product.id, 'salida')}
                      disabled={!actor || Boolean(pending) || product.stock_actual === 0}
                      aria-label={`Disminuir stock de ${product.nombre}`}
                    >
                      <Minus size={14} /> Salida
                    </button>
                    <button
                      type="button"
                      className="kardex-button"
                      onClick={() => void navigate(`/productos/${product.id}/kardex`)}
                      aria-label={`Abrir kardex de ${product.nombre}`}
                    >
                      <History size={15} /> Historial
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <main className="products-page">
      <header className="catalog-header">
        <div className="catalog-brand">
          <span className="catalog-brand-mark">D</span>
          <div>
            <span className="brand-name">Distribonilla</span>
            <span className="brand-section">Gestión de inventario</span>
          </div>
        </div>
        <nav className="catalog-nav" aria-label="Navegación principal">
          <button type="button" onClick={() => void navigate('/home')}>
            <Home size={16} /> Inicio
          </button>
          <button type="button" onClick={() => void navigate('/productos/nuevo')}>
            <PackagePlus size={16} /> Nuevo producto
          </button>
        </nav>
      </header>

      <div className="catalog-content">
        <section className="catalog-heading">
          <div>
            <span className="eyebrow">Catálogo</span>
            <h1>Productos</h1>
            <p>Consulta, busca y administra tu inventario.</p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Actualizar catálogo"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            <RefreshCw size={18} />
          </button>
        </section>

        <div role="status">{activity?.confirmed ? 'Movimiento confirmado.' : null}</div>
        {pending && !activeAdjustment && (
          <section ref={recoveryRef} tabIndex={-1} aria-label="Movimiento pendiente" className="form-card">
            <p role="status">
              {pending.phase === 'sending'
                ? 'Confirmando movimiento…'
                : `${pending.phase === 'reconcile' ? 'Movimiento por conciliar' : 'Movimiento sin confirmar'}: ${pending.type} de ${pending.payload.cantidad} unidades del producto #${pending.payload.producto_id}.`}
            </p>
            {pending.phase !== 'sending' && (
              <>
                {pending.phase === 'uncertain' && unsentRetry === pending.key && (
                  <p role="alert">No se pudo comprobar tu sesión. El movimiento sigue pendiente: revisa tu conexión o vuelve a iniciar sesión y reintenta.</p>
                )}
                <p>Revisa el Kardex y las existencias antes de registrar el movimiento de nuevo.</p>
                <p>No recargues la página hasta resolverlo. Si no puedes confirmarlo, contacta a soporte.</p>
                <div className="inventory-adjustment-actions">
                  {pending.phase === 'uncertain' && (
                    <button type="button" className="primary-button"
                      onClick={async () => {
                        const outcome = await retryInventoryMovement(pending.actor, pending.key);
                        setUnsentRetry(outcome === 'actor' ? pending.key : '');
                      }}>
                      Reintentar movimiento
                    </button>
                  )}
                  <button type="button" className="secondary-button"
                    onClick={() => void navigate(`/productos/${pending.payload.producto_id}/kardex`)}>
                    Abrir Kardex para conciliar
                  </button>
                  <button type="button" className="secondary-button"
                    onClick={() => {
                      reconcileInventoryMovement(pending.actor, pending.key);
                      setReloadKey((value) => value + 1);
                    }}>
                    Ya revisé el Kardex y las existencias
                  </button>
                </div>
              </>
            )}
          </section>
        )}

        <section className="metrics-grid" aria-label="Resumen del inventario">
          <article className="metric-card metric-primary">
            <span className="metric-icon"><Boxes size={20} /></span>
            <div>
              <span>Total de productos</span>
              <strong>{!inventory.data ? '—' : products.length}</strong>
            </div>
            <ArrowUpRight className="metric-arrow" size={18} />
          </article>
          <article className="metric-card">
            <span className="metric-icon metric-success"><Boxes size={20} /></span>
            <div>
              <span>Existencias</span>
              <strong>{!inventory.data ? '—' : products.reduce((sum, product) => sum + product.stock_actual, 0)}</strong>
            </div>
          </article>
          <article className="metric-card">
            <span className="metric-icon metric-warning"><AlertCircle size={20} /></span>
            <div>
              <span>Stock bajo</span>
              <strong>{!inventory.data ? '—' : products.filter((product) => product.stock_actual <= product.stock_minimo).length}</strong>
            </div>
          </article>
        </section>

        <section className="catalog-card">
          <div className="catalog-toolbar">
            <div>
              <h2>Inventario</h2>
              <p>{filteredProducts.length} {filteredProducts.length === 1 ? 'producto encontrado' : 'productos encontrados'}</p>
            </div>
            <div className="search-container">
              <Search size={18} />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar por ID o producto"
                aria-label="Buscar productos por ID o nombre"
              />
              {search && (
                <button type="button" className="clear-search" aria-label="Limpiar búsqueda" onClick={() => setSearch('')}>
                  <X size={16} />
                </button>
              )}
            </div>
          </div>
          {renderCatalog()}
        </section>
      </div>
      {activeAdjustment && (
        <InventoryAdjustmentDialog
          product={adjustedProduct}
          type={activeAdjustment.type}
          actor={activeAdjustment.actor}
          saving={pending?.phase === 'sending'}
          onClose={() => setAdjustment((current) => current === activeAdjustment ? null : current)}
        />
      )}
    </main>
  );
}

export default ProductCatalog;