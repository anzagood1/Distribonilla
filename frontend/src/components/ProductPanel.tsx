import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuthorizedInventoryRead, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { useInventoryMovement } from '../services/inventoryMovementIntent';
import { movementDrafts, newMovementDraft, type MovementDraft } from '../services/movementDraft';
import { newProductEdit, productEdits } from '../services/productEdit';
import { getRecentMovements, type InventoryRead } from '../services/productService';
import type { Category, Product } from '../types/product';
import { formatMoment, formatPrice } from '../utils/format';
import { productCount, productState, productTitle } from '../utils/products';
import { ActiveSwitch } from './ActiveSwitch';
import { MovementForm } from './MovementForm';
import { ProductEditor } from './ProductEditor';
import { ReadNotice } from './ReadNotice';

function stockNote({ activo, stock_actual, stock_minimo, stock_bajo }: Product) {
  if (!activo || stock_actual === 0) return '';
  if (!stock_bajo) return ` Mínimo ${stock_minimo}.`;
  const missing = stock_minimo - stock_actual;
  if (missing === 0) return ` Llegó al mínimo de ${stock_minimo}.`;
  return ` Mínimo ${stock_minimo}, ${missing === 1 ? 'falta' : 'faltan'} ${missing}.`;
}

function blockedReason({ activo, stock_actual }: Product, pending: boolean) {
  if (!activo) return 'Está inactivo: no se pueden registrar entradas ni salidas.';
  if (pending) return 'Resuelve primero el movimiento pendiente.';
  if (stock_actual === 0) return 'No quedan unidades para registrar una salida.';
}

function RecentMovements({ productId, revision }: Readonly<{ productId: number; revision: number }>) {
  const [attempt, setAttempt] = useState(0);
  const read = useCallback((scope: InventoryRead) => getRecentMovements(scope, productId), [productId]);
  const { status, data } = useAuthorizedInventoryRead(useInventoryAuthorization(), read, `${revision}:${attempt}`);

  return (
    <div className="recent-movements">
      <h3 id="recent-title">Últimos movimientos</h3>
      {status === 'loading' && <p className="muted">Cargando movimientos…</p>}
      <ReadNotice status={status} failure="No se pudieron cargar los últimos movimientos."
        onRetry={() => setAttempt((value) => value + 1)} />
      {data?.length === 0 && <p className="muted">Todavía no tiene movimientos.</p>}
      {data && data.length > 0 && (
        <ul aria-labelledby="recent-title">
          {data.map(({ id, tipo, cantidad, motivo, usuario_nombre, fecha }) => (
            <li key={id}>
              <strong>{tipo === 'entrada' ? '+' : '−'}{cantidad}</strong>
              <span>
                <span>{tipo === 'entrada' ? 'Entrada' : 'Salida'}: {motivo}</span>
                {usuario_nombre && <span className="muted">{usuario_nombre}</span>}
              </span>
              <time className="muted" dateTime={fecha}>{formatMoment(fecha)}</time>
            </li>
          ))}
        </ul>
      )}
      <Link className="back-link" to={`/productos/${productId}/kardex`}>Ver todo el historial</Link>
    </div>
  );
}

interface ProductPanelProps {
  readonly actor: string;
  readonly product: Product;
  /** The stock on screen is being read again. */
  readonly refreshing: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  /** Only an administrator sees how to edit it. */
  readonly editable: boolean;
  readonly categories: Category[];
  readonly onChange: (product: Product) => void;
  readonly onDiscardEdit: () => void;
}

export function ProductPanel({
  actor, product, refreshing, headingRef, editable, categories, onChange, onDiscardEdit,
}: ProductPanelProps) {
  const activity = useInventoryMovement(actor);
  const { pending, confirmed, revision = 0 } = activity ?? {};
  const actorDraft = movementDrafts.use(actor);
  const draft = actorDraft?.productId === product.id ? actorDraft : undefined;
  const actorEdit = productEdits.use(actor);
  // What was written is shown even if the role could not be read: the server decides.
  const edit = actorEdit?.original.id === product.id ? actorEdit : undefined;
  const [notice, setNotice] = useState('');
  const form = edit ? 'editar' : draft?.type;
  const openForm = useRef<string>(undefined);
  const state = productState(product);
  const category = categories.find(({ id }) => id === product.categoria_id);
  const blocked = blockedReason(product, Boolean(pending));
  // CreateProduct leaves here who has just been born.
  const created = (useLocation().state as { created?: number } | null)?.created === product.id;
  const saved = confirmed?.payload.producto_id === product.id ? confirmed : undefined;

  // When the form closes, the focus returns to the button that opened it.
  // A passive effect could run after the next click.
  useLayoutEffect(() => {
    const panel = headingRef.current?.closest('section');
    const closed = form ? undefined : openForm.current;
    openForm.current = form;
    if (closed && document.activeElement === document.body) {
      panel?.querySelector<HTMLButtonElement>(`button[name="${closed}"]`)?.focus();
    }
    // A disabled button cannot keep the focus: without units, or while the new stock arrives.
    const { activeElement } = document;
    const lost = closed ? activeElement === document.body : !form && panel?.contains(activeElement) && activeElement?.matches(':disabled');
    if (lost) headingRef.current?.focus();
  });

  const open = (type: MovementDraft['type']) => {
    setNotice('');
    movementDrafts.set(actor, newMovementDraft(product.id, type));
  };
  const saveEdit = (changed?: Product) => {
    if (changed) onChange(changed);
    setNotice(changed ? 'Cambios guardados.' : 'No había cambios que guardar.');
  };

  return (
    <>
      <header>
        <h2 ref={headingRef} tabIndex={-1} aria-describedby={created ? 'product-notice' : undefined}>{productTitle(product)}</h2>
        <p className="muted">{product.codigo}, {formatPrice(product.precio_unitario)}</p>
        {!edit && category && <p className="muted">Categoría: {category.nombre}</p>}
        {!edit && product.descripcion && <p className="product-description">{product.descripcion}</p>}
        {editable && !form && (
          <button type="button" name="editar" className="secondary-button" onClick={() => {
            setNotice('');
            productEdits.set(actor, newProductEdit(product));
          }}>
            Editar
          </button>
        )}
      </header>
      {!edit && <div className="stock-summary" style={{ '--digits': String(product.stock_actual).length } as CSSProperties}>
        <span className="stock-number">{product.stock_actual}</span>
        <p>
          <strong>{product.stock_actual === 1 ? 'unidad' : 'unidades'} en bodega</strong>
          <span className={state.className}>{state.label}.{stockNote(product)}</span>
        </p>
      </div>}
      <p id="product-notice" role="status" className="saved-movement">
        {notice}
        {!notice && !edit && created && !saved && `Producto creado con el código ${product.codigo}.`}
        {!notice && !edit && saved && `${saved.type === 'entrada' ? 'Entrada' : 'Salida'} guardada.${refreshing ? '' : ` ${productTitle(product)} tiene ahora ${productCount(product.stock_actual)}.`}`}
      </p>
      {edit ? (
        <ProductEditor actor={actor} edit={edit} categories={categories} onSaved={saveEdit} onDiscard={onDiscardEdit} />
      ) : draft && !(pending && pending.phase !== 'sending') ? (
        <MovementForm key={draft.type} actor={actor} draft={draft} product={product} saving={Boolean(pending)} />
      ) : (
        <>
          <div>
            <div className="movement-openers">
              <button type="button" name="entrada" className="primary-button"
                disabled={!product.activo || Boolean(pending)} onClick={() => open('entrada')}>
                Registrar entrada
              </button>
              <button type="button" name="salida" className="secondary-button"
                disabled={Boolean(blocked)} onClick={() => open('salida')}>
                Registrar salida
              </button>
            </div>
            {blocked && <p className="blocked-reason">{blocked}</p>}
          </div>
          <RecentMovements productId={product.id} revision={revision} />
          {editable && (
            <ActiveSwitch actor={actor} product={product} pending={pending?.payload.producto_id === product.id}
              onChange={(changed, text) => {
                onChange(changed);
                setNotice(text);
              }} />
          )}
        </>
      )}
    </>
  );
}
