import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { useAuthorizedInventoryRead, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { ReadNotice } from '../components/ReadNotice';
import { UnitsChart } from '../components/UnitsChart';
import { usePage } from '../hooks/usePage';
import { useInventoryMovement } from '../services/inventoryMovementIntent';
import { isWritten, movementDrafts, newMovementDraft } from '../services/movementDraft';
import { getSummary } from '../services/productService';
import type { InventorySummary, Product } from '../types/product';
import { formatMoment } from '../utils/format';
import { productState, productTitle } from '../utils/products';

const many = (amount: number, one: string, more: string) => amount === 1 ? one : more;

// Another figure, such as the sales of the day, is one more line here.
const figuresOf = ({ activos, stock_bajo, agotados }: InventorySummary) => [
  { to: '/productos', value: activos, label: many(activos, 'producto activo', 'productos activos') },
  { to: '/productos?filtro=bajo', value: stock_bajo, label: 'con stock bajo', alert: 'stock-low' },
  { to: '/productos?filtro=agotados', value: agotados, label: many(agotados, 'agotado', 'agotados'), alert: 'stock-out' },
];

function restockNote({ stock_actual, stock_minimo }: Product) {
  const left = stock_actual === 0 ? 'Agotado' : `${many(stock_actual, 'Queda', 'Quedan')} ${stock_actual}`;
  return `${left}, mínimo ${stock_minimo}`;
}

function Restock({ actor, products, total }: Readonly<{ actor: string; products: Product[]; total: number }>) {
  const pending = useInventoryMovement(actor)?.pending;
  const draft = movementDrafts.use(actor);
  const openForm = (productId: number) => {
    // With a movement to solve first, the page of the product explains it.
    if (pending || (draft?.productId === productId && isWritten(draft))) return;
    movementDrafts.set(actor, newMovementDraft(productId, 'entrada'));
  };

  return (
    <section className="card home-section">
      <h2 id="restock-title">Por reponer</h2>
      {products.length === 0 && <p className="muted">Nada por reponer. Todos los productos superan su mínimo.</p>}
      {total > products.length && <p className="muted">Los {products.length} más urgentes de {total}.</p>}
      {products.length > 0 && (
        <ul className="restock-list" aria-labelledby="restock-title">
          {products.map((product) => (
            <li key={product.id}>
              <span>
                <strong>{productTitle(product)}</strong>
                <span className={productState(product).className}>{restockNote(product)}</span>
              </span>
              <Link to={`/productos/${product.id}`} aria-label={`Registrar entrada de ${productTitle(product)}`}
                onClick={() => openForm(product.id)}>
                Registrar entrada
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Newest({ movements }: Readonly<{ movements: InventorySummary['movimientos_recientes'] }>) {
  return (
    <section className="card home-section recent-movements">
      <h2 id="newest-title">Movimientos recientes</h2>
      {movements.length === 0 ? <p className="muted">Todavía no hay movimientos.</p> : (
        <ul aria-labelledby="newest-title">
          {movements.map(({ id, tipo, cantidad, motivo, fecha, producto_nombre, producto_talla, usuario_nombre }) => (
            <li key={id}>
              <strong>{tipo === 'entrada' ? '+' : '−'}{cantidad}</strong>
              <span>
                <span>{productTitle({ nombre: producto_nombre, talla: producto_talla })}</span>
                <span className="muted">
                  {tipo === 'entrada' ? 'Entrada' : 'Salida'}: {motivo}{usuario_nombre && `. ${usuario_nombre}`}
                </span>
              </span>
              <time className="muted" dateTime={fecha}>{formatMoment(fecha)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Summary({ actor, summary }: Readonly<{ actor: string; summary: InventorySummary }>) {
  if (summary.activos + summary.inactivos === 0) {
    return (
      <div className="card notice">
        <strong>Todavía no hay productos.</strong>
        <p>Agrega el primero para empezar a registrar entradas y salidas.</p>
        <Link className="secondary-button" to="/productos/nuevo">Agregar el primer producto</Link>
      </div>
    );
  }
  return (
    <>
      <ul className="home-figures">
        {figuresOf(summary).map(({ to, value, label, alert }) => (
          <li key={to}>
            <Link to={to} className={value > 0 && alert ? `card ${alert}` : 'card'}>
              <strong>{value}</strong> <span>{label}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="home-sections">
        <Restock actor={actor} products={summary.por_reponer} total={summary.stock_bajo + summary.agotados} />
        <Newest movements={summary.movimientos_recientes} />
        <section className="card home-section">
          <h2 id="units-title">Entradas y salidas</h2>
          <p className="muted">Unidades por día, últimos 7 días</p>
          <UnitsChart days={summary.dias} labelledBy="units-title" />
        </section>
      </div>
    </>
  );
}

export function HomePage() {
  const { user } = useAuth();
  const heading = usePage('Inicio');
  const authorization = useInventoryAuthorization();
  const revision = useInventoryMovement(authorization?.actor)?.revision ?? 0;
  const [attempt, setAttempt] = useState(0);
  const { status, data, refreshing } = useAuthorizedInventoryRead(authorization, getSummary, `${attempt}:${revision}`);
  const reload = () => setAttempt((value) => value + 1);

  return (
    <div className="home">
      <header className="home-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>Inicio</h1>
          {user?.email && <p className="home-account">Sesión iniciada como <strong>{user.email}</strong></p>}
        </div>
        <div className="actions">
          <Link className="primary-button" to="/productos">Registrar movimiento</Link>
          <Link className="secondary-button" to="/productos/nuevo">Nuevo producto</Link>
        </div>
      </header>
      {status === 'loading' && (
        <div className="card list-skeleton">
          <p role="status" className="visually-hidden">Cargando el resumen</p>
          {Array.from({ length: 4 }, (_, index) => <div key={index} />)}
        </div>
      )}
      {data && authorization ? (
        <>
          <Summary actor={authorization.actor} summary={data} />
          <button type="button" className="refresh-button" onClick={reload} disabled={refreshing}>
            {refreshing ? 'Actualizando…' : 'Actualizar resumen'}
          </button>
        </>
      ) : status !== 'loading' && (
        <div className="card">
          {/* An older server without the summary answers 404: no product is missing. */}
          <ReadNotice status={status === 'missing' ? 'error' : status} failure="No se pudo cargar el resumen." onRetry={reload} />
        </div>
      )}
    </div>
  );
}
