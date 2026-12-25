import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import {
  expireInventoryMovement, forgetConfirmedMovement, reconcileInventoryMovement, retryInventoryMovement,
  useInventoryMovement, type MovementIntent,
} from '../services/inventoryMovementIntent';
import { productCount } from '../utils/products';

const phases = {
  sending: 'Confirmando movimiento',
  uncertain: 'Movimiento sin confirmar',
  reconcile: 'Movimiento por revisar',
};

function PendingMovement({ pending }: Readonly<{ pending: MovementIntent }>) {
  const { actor, key, phase, type, payload, product } = pending;
  const notice = useRef<HTMLElement>(null);
  const [sessionLost, setSessionLost] = useState(false);

  useEffect(() => {
    if (phase === 'sending') return;
    expireInventoryMovement(actor, key);
    notice.current?.focus();
  }, [actor, key, phase]);

  const retry = async () => setSessionLost(await retryInventoryMovement(actor, key) === 'actor');

  return (
    <section ref={notice} tabIndex={-1} aria-label="Movimiento pendiente" className="pending-movement">
      <p role="status">
        {phases[phase]}: {type} de {productCount(payload.cantidad)} de {product.name} ({product.code}).
      </p>
      {phase === 'uncertain' && (
        <>
          {sessionLost && (
            <p role="alert">No se pudo comprobar tu sesión. El movimiento sigue pendiente: revisa tu conexión o vuelve a iniciar sesión y reintenta.</p>
          )}
          <p>El servidor no respondió y no sabemos si se guardó. Puedes reintentar: no se guardará dos veces.</p>
        </>
      )}
      {phase === 'reconcile' && (
        <p>Mira en su historial si la {type} aparece. Si no está, regístrala de nuevo.</p>
      )}
      {phase !== 'sending' && (
        <>
          <p>No recargues la página hasta resolverlo.</p>
          <div className="actions">
            {phase === 'uncertain' && (
              <button type="button" className="primary-button" onClick={retry}>Reintentar movimiento</button>
            )}
            <Link className="secondary-button" to={`/productos/${payload.producto_id}/kardex`}>Ver historial</Link>
            <button type="button" className="secondary-button" onClick={() => reconcileInventoryMovement(actor, key)}>
              Ya lo revisé
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** A movement without an answer, on every page until it is solved. */
export function MovementNotice() {
  const actor = useInventoryAuthorization()?.actor;
  const activity = useInventoryMovement(actor);
  const { pathname } = useLocation();
  const { pending, confirmed } = activity ?? {};

  // The good news lasts until the person goes to another page.
  useEffect(() => () => { if (actor) forgetConfirmedMovement(actor); }, [actor, pathname]);

  // The page of the product tells it with the new stock. See ProductPanel.
  const elsewhere = confirmed && pathname !== `/productos/${confirmed.payload.producto_id}`;
  return (
    <>
      {/* The first time, the form itself says that it is saving. */}
      {pending && (pending.phase !== 'sending' || pending.replay) && <PendingMovement key={pending.key} pending={pending} />}
      <p role="status" className="saved-movement">
        {elsewhere && `${confirmed.type === 'entrada' ? 'Entrada' : 'Salida'} guardada: ${productCount(confirmed.payload.cantidad)} de ${confirmed.product.name}.`}
      </p>
    </>
  );
}
