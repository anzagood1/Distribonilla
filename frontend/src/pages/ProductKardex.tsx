import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuthorizedInventoryRead, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { Field } from '../components/Field';
import { ReadNotice } from '../components/ReadNotice';
import { usePage } from '../hooks/usePage';
import { useInventoryMovement } from '../services/inventoryMovementIntent';
import { getProduct, getProductMovements, type InventoryRead } from '../services/productService';
import type { InventoryMovement } from '../types/product';
import { formatMoment } from '../utils/format';
import { productCount, productTitle } from '../utils/products';

const PAGE_SIZE = 50;

/** The newest first. A long history appears in parts. */
function MovementTable({ movements }: Readonly<{ movements: InventoryMovement[] }>) {
  const [shown, setShown] = useState(PAGE_SIZE);
  const entries = movements.filter(({ tipo }) => tipo === 'entrada').length;
  const rest = Math.min(PAGE_SIZE, movements.length - shown);

  return (
    <>
      <p className="history-summary">
        {movements.length} {movements.length === 1 ? 'movimiento' : 'movimientos'}: {entries} {entries === 1 ? 'entrada' : 'entradas'}
        {' y '}{movements.length - entries} {movements.length - entries === 1 ? 'salida' : 'salidas'}
      </p>
      <table className="history-table">
        <thead>
          <tr><th>Cantidad</th><th>Movimiento</th><th>Registrado por</th><th>Stock</th><th>Fecha</th></tr>
        </thead>
        <tbody>
          {movements.toReversed().slice(0, shown).map((movement) => (
            <tr key={movement.id}>
              <td className="history-quantity">{movement.tipo === 'entrada' ? '+' : '−'}{movement.cantidad}</td>
              <td className="history-movement">
                <span>{movement.tipo === 'entrada' ? 'Entrada' : 'Salida'}: {movement.motivo}</span>
                {movement.notas && <span className="muted">{movement.notas}</span>}
              </td>
              <td className="history-user">{movement.usuario_nombre ?? '—'}</td>
              <td className="history-stock">{movement.stock_anterior} → {movement.stock_resultante}</td>
              <td className="history-date"><time dateTime={movement.fecha}>{formatMoment(movement.fecha)}</time></td>
            </tr>
          ))}
        </tbody>
      </table>
      {rest > 0 && (
        <button type="button" className="secondary-button history-more" onClick={() => setShown(shown + PAGE_SIZE)}>
          Mostrar {rest} más
        </button>
      )}
    </>
  );
}

function ProductKardex() {
  const { productId = '' } = useParams();
  const authorization = useInventoryAuthorization();
  const revision = useInventoryMovement(authorization?.actor)?.revision ?? 0;
  const [attempt, setAttempt] = useState(0);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const filterError = fromDate && toDate && fromDate > toDate
    ? 'La fecha inicial no puede ser posterior a la fecha final.' : undefined;
  const possible = /^\d{1,9}$/.test(productId);

  const read = useCallback(async (scope: InventoryRead) => {
    const id = Number(productId);
    const [product, movements] = await Promise.all([
      getProduct(scope, id),
      getProductMovements(scope, id, fromDate, toDate),
    ]);
    return { product, movements };
  }, [productId, fromDate, toDate]);
  const { status, data, refreshing } = useAuthorizedInventoryRead(
    authorization, possible && !filterError ? read : null, `${attempt}:${revision}`);
  const product = data?.product;
  const missing = !possible || status === 'missing';
  const heading = usePage(product ? `Historial de ${productTitle(product)}` : 'Historial');

  const renderMovements = () => {
    if (status === 'loading') {
      return (
        <div className="list-skeleton">
          <p role="status" className="visually-hidden">Cargando historial</p>
          {Array.from({ length: 4 }, (_, index) => <div key={index} />)}
        </div>
      );
    }
    if (!data) {
      return (
        <ReadNotice status={missing ? 'missing' : status} failure="No se pudo cargar el historial del producto."
          onRetry={() => setAttempt((value) => value + 1)} />
      );
    }
    if (data.movements.length === 0) {
      return (
        <div className="notice">
          <strong>Sin movimientos registrados</strong>
          <p>{fromDate || toDate ? 'No hay movimientos entre esas fechas.' : 'Las entradas y salidas de este producto aparecerán aquí.'}</p>
        </div>
      );
    }
    return <MovementTable key={`${fromDate}:${toDate}`} movements={data.movements} />;
  };

  return (
    <div className="history">
      <header>
        <Link className="back-link" to={missing ? '/productos' : `/productos/${productId}`}>
          {missing ? 'Volver a productos' : 'Volver al producto'}
        </Link>
        <h1 ref={heading} tabIndex={-1}>{product ? `Historial de ${productTitle(product)}` : 'Historial del producto'}</h1>
        {product && (
          <p className="muted">{product.codigo}, {productCount(product.stock_actual)} en bodega, mínimo {product.stock_minimo}</p>
        )}
      </header>

      {!missing && <section className="history-filters" aria-label="Filtros por fecha">
        <Field id="history-from" label="Desde">
          {(control) => <input {...control} type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />}
        </Field>
        <Field id="history-to" label="Hasta" error={filterError}>
          {(control) => <input {...control} type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />}
        </Field>
        {(fromDate || toDate) && (
          <button type="button" className="plain-button" onClick={() => { setFromDate(''); setToDate(''); }}>
            Limpiar fechas
          </button>
        )}
        <button type="button" className="refresh-button" disabled={refreshing}
          onClick={() => setAttempt((value) => value + 1)}>
          Actualizar historial
        </button>
      </section>}

      {!filterError && <section className="card history-card" aria-label="Movimientos">{renderMovements()}</section>}
    </div>
  );
}

export default ProductKardex;
