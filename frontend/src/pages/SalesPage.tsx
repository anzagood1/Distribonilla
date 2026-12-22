import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Home,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { getProducts } from '../services/productService';
import type { Product } from '../types/product';
import {
  IVA_PERCENT,
  calculateSaleTotals,
  clampQuantity,
  formatMoney,
  lineSubtotal,
  type CartLine,
} from '../utils/salesTotals';
import '../../styles/sales.css';

function SalesPage() {
  const navigate = useNavigate();
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);

  useEffect(() => {
    const loadProducts = async () => {
      try {
        setLoading(true);
        setError('');
        setProducts(await getProducts());
      } catch (err: unknown) {
        console.error('Error al cargar los productos:', err);
        setError('No se pudieron cargar los productos.');
      } finally {
        setLoading(false);
      }
    };

    void loadProducts();
  }, [reloadKey]);

  const results = useMemo(() => {
    const value = search.trim().toLowerCase();
    if (!value) {
      return [];
    }
    return products.filter(
      (product) =>
        product.nombre.toLowerCase().includes(value) ||
        String(product.id).includes(value) ||
        (product.codigo ?? '').toLowerCase().includes(value),
    );
  }, [products, search]);

  const totals = useMemo(() => calculateSaleTotals(cart), [cart]);

  const quantityInCart = (productId: number) =>
    cart.find((line) => line.product.id === productId)?.cantidad ?? 0;

  const addProduct = (product: Product) => {
    setCart((current) => {
      const existing = current.find((line) => line.product.id === product.id);
      if (!existing) {
        return [...current, { product, cantidad: 1 }];
      }
      return current.map((line) =>
        line.product.id === product.id
          ? { ...line, cantidad: clampQuantity(line.cantidad + 1, product.stock_actual) }
          : line,
      );
    });
  };

  const setQuantity = (productId: number, value: number) => {
    setCart((current) =>
      current.map((line) =>
        line.product.id === productId
          ? { ...line, cantidad: clampQuantity(value, line.product.stock_actual) }
          : line,
      ),
    );
  };

  const removeProduct = (productId: number) => {
    setCart((current) => current.filter((line) => line.product.id !== productId));
  };

  const renderResults = () => {
    if (loading) {
      return <p className="sales-hint">Cargando productos...</p>;
    }

    if (error) {
      return (
        <div className="catalog-error" role="alert">
          <div className="error-icon"><AlertCircle size={22} /></div>
          <strong>{error}</strong>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            <RefreshCw size={16} /> Reintentar
          </button>
        </div>
      );
    }

    if (!search.trim()) {
      return <p className="sales-hint">Escribe el nombre, código o ID del producto.</p>;
    }

    if (results.length === 0) {
      return <p className="sales-hint">No encontramos productos para "{search}".</p>;
    }

    return (
      <ul className="sales-results" aria-label="Resultados de búsqueda">
        {results.map((product) => {
          const available = product.stock_actual - quantityInCart(product.id);
          return (
            <li key={product.id}>
              <div>
                <span className="product-name">{product.nombre}</span>
                <span className="product-code">
                  {product.codigo ?? `#${product.id}`}
                  {product.talla ? ` · Talla ${product.talla}` : ''}
                </span>
              </div>
              <span className="price">{formatMoney(product.precio_unitario)}</span>
              <span className={available > 0 ? 'stock-badge stock-ok' : 'stock-badge stock-low'}>
                {available > 0 ? `${available} disp.` : 'Sin stock'}
              </span>
              <button
                type="button"
                className="secondary-button"
                aria-label={`Agregar ${product.nombre}`}
                disabled={available <= 0}
                onClick={() => addProduct(product)}
              >
                <Plus size={16} /> Agregar
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <main className="products-page">
      <header className="catalog-header">
        <div className="catalog-brand">
          <span className="catalog-brand-mark">D</span>
          <div>
            <span className="brand-name">Distribonilla</span>
            <span className="brand-section">Ventas</span>
          </div>
        </div>
        <nav className="catalog-nav" aria-label="Navegación principal">
          <button type="button" onClick={() => void navigate('/home')}>
            <Home size={16} /> Inicio
          </button>
          <button type="button" onClick={() => void navigate('/productos')}>
            Productos
          </button>
        </nav>
      </header>

      <div className="catalog-content">
        <section className="catalog-heading">
          <div>
            <span className="eyebrow">Punto de venta</span>
            <h1>Nueva venta</h1>
            <p>Busca productos, ajusta cantidades y revisa el total.</p>
          </div>
        </section>

        <div className="sales-layout">
          <div className="sales-main">
            <section className="catalog-card">
              <div className="catalog-toolbar">
                <h2>Buscar productos</h2>
                <div className="search-container">
                  <Search size={18} />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Nombre, código o ID"
                    aria-label="Buscar productos para la venta"
                  />
                  {search && (
                    <button
                      type="button"
                      className="clear-search"
                      aria-label="Limpiar búsqueda"
                      onClick={() => setSearch('')}
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
              </div>
              {renderResults()}
            </section>

            <section className="catalog-card">
              <div className="catalog-toolbar">
                <h2>Detalle de la venta</h2>
                <p>{totals.unidades} {totals.unidades === 1 ? 'unidad' : 'unidades'}</p>
              </div>
              {cart.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon"><ShoppingCart size={28} /></div>
                  <h3>Sin productos</h3>
                  <p>Agrega productos desde la búsqueda.</p>
                </div>
              ) : (
                <div className="table-container">
                  <table className="products-table" aria-label="Detalle de la venta">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Precio</th>
                        <th>Cantidad</th>
                        <th>IVA</th>
                        <th>Subtotal</th>
                        <th aria-label="Quitar" />
                      </tr>
                    </thead>
                    <tbody>
                      {cart.map((line) => (
                        <tr key={line.product.id}>
                          <td><span className="product-name">{line.product.nombre}</span></td>
                          <td>{formatMoney(line.product.precio_unitario)}</td>
                          <td>
                            <div className="sales-quantity">
                              <button
                                type="button"
                                aria-label={`Restar ${line.product.nombre}`}
                                disabled={line.cantidad <= 1}
                                onClick={() => setQuantity(line.product.id, line.cantidad - 1)}
                              >
                                <Minus size={14} />
                              </button>
                              <input
                                type="number"
                                min={1}
                                max={line.product.stock_actual}
                                value={line.cantidad}
                                aria-label={`Cantidad de ${line.product.nombre}`}
                                onChange={(event) =>
                                  setQuantity(line.product.id, Number(event.target.value))
                                }
                              />
                              <button
                                type="button"
                                aria-label={`Sumar ${line.product.nombre}`}
                                disabled={line.cantidad >= line.product.stock_actual}
                                onClick={() => setQuantity(line.product.id, line.cantidad + 1)}
                              >
                                <Plus size={14} />
                              </button>
                            </div>
                          </td>
                          <td>{line.product.aplica_iva ? `${IVA_PERCENT}%` : '0%'}</td>
                          <td><strong>{formatMoney(lineSubtotal(line))}</strong></td>
                          <td>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Quitar ${line.product.nombre}`}
                              onClick={() => removeProduct(line.product.id)}
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <aside className="catalog-card sales-summary" aria-label="Resumen de la venta">
            <h2>Resumen</h2>
            <dl>
              <div><dt>Subtotal 0%</dt><dd>{formatMoney(totals.subtotalSinIva)}</dd></div>
              <div><dt>Subtotal {IVA_PERCENT}%</dt><dd>{formatMoney(totals.subtotalConIva)}</dd></div>
              <div><dt>Subtotal</dt><dd>{formatMoney(totals.subtotal)}</dd></div>
              <div><dt>IVA {IVA_PERCENT}%</dt><dd>{formatMoney(totals.iva)}</dd></div>
              <div className="sales-total"><dt>Total</dt><dd>{formatMoney(totals.total)}</dd></div>
            </dl>
            <button type="button" className="primary-button" disabled={cart.length === 0}>
              Registrar venta
            </button>
            {cart.length > 0 && (
              <button type="button" className="secondary-button" onClick={() => setCart([])}>
                Vaciar venta
              </button>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}

export default SalesPage;
