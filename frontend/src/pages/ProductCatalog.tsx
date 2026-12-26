import { useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { useAuthorizedInventoryRead, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { LeaveDialog } from '../components/LeaveDialog';
import { ProductList, type ListView } from '../components/ProductList';
import { ProductPanel } from '../components/ProductPanel';
import { ReadNotice } from '../components/ReadNotice';
import { useCategories } from '../hooks/useCategories';
import { usePage } from '../hooks/usePage';
import { isInventoryMovementSending, useInventoryMovement } from '../services/inventoryMovementIntent';
import { isWritten, movementDrafts } from '../services/movementDraft';
import { isEdited, productEdits } from '../services/productEdit';
import { getMe, getProducts } from '../services/productService';
import type { Product } from '../types/product';
import { productTitle } from '../utils/products';

function readView(address: string): ListView {
  const params = new URLSearchParams(address);
  return {
    search: params.get('q') ?? '', filter: params.get('filtro') ?? '',
    page: Math.max(1, Math.trunc(Number(params.get('pagina'))) || 1),
  };
}

/** The search and the filter live in the address: they survive a reload, back and forward. */
function useListView() {
  const { productId } = useParams();
  const { key, search: address } = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  // The field answers at once, without waiting for the router.
  const [view, setView] = useState(() => readView(address));
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    // Writing in the field replaces the address. Any other navigation decides what is shown.
    if (navigationType !== 'REPLACE') setView(readView(address));
  }

  const addressOf = (change: Partial<ListView>, product: string | number = '') => {
    const next = { ...view, ...change };
    const params = new URLSearchParams();
    if (next.search) params.set('q', next.search);
    if (next.filter) params.set('filtro', next.filter);
    if (next.page > 1) params.set('pagina', String(next.page));
    const query = params.toString();
    return `/productos${product === '' ? '' : `/${product}`}${query && `?${query}`}`;
  };
  // shortcut: Safari allows 100 address changes every 30 seconds, wait between keys if somebody reaches it.
  const show = (change: Partial<ListView>, replace = false) => {
    const next = { page: 1, ...change };
    setView({ ...view, ...next });
    void navigate(addressOf(next, productId), { replace });
  };
  return { view, addressOf, show };
}

function ProductCatalog() {
  const { productId } = useParams();
  const { view, addressOf, show } = useListView();
  const authorization = useInventoryAuthorization();
  const actor = authorization?.actor;
  const activity = useInventoryMovement(actor);
  const [attempt, setAttempt] = useState(0);
  const inventory = useAuthorizedInventoryRead(authorization, getProducts, `${attempt}:${activity?.revision ?? 0}`);
  const reload = () => setAttempt((value) => value + 1);
  // What was just saved is seen at once, until the list is read again.
  const [changed, setChanged] = useState<{ read: Product[] | null; products: Product[] }>();
  const products = changed && changed.read === inventory.data ? changed.products : inventory.data;
  // The answer to a change may arrive after another reading of the list.
  const latest = useRef({ read: inventory.data, products });
  useEffect(() => { latest.current = { read: inventory.data, products }; });
  const showChanged = (saved: Product) => {
    const { read, products: shown } = latest.current;
    if (shown) setChanged({ read, products: shown.map((one) => one.id === saved.id ? saved : one) });
    reload();
  };
  const me = useAuthorizedInventoryRead(authorization, productId === undefined ? null : getMe, 0);
  const categories = useCategories(productId !== undefined);
  const product = products?.find(({ id }) => String(id) === productId);
  const heading = usePage(product ? productTitle(product) : 'Productos', productId === undefined);

  // The focus follows the choice: to the product, or back to its row in the list.
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const arrived = useLocation().key !== 'default';
  const focused = useRef(arrived ? undefined : productId);
  const productReady = product !== undefined;
  useEffect(() => {
    if (focused.current === productId || (productId !== undefined && !productReady)) return;
    const row = document.getElementById(`producto-${focused.current}`);
    focused.current = productId;
    if (productId === undefined) {
      row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: 'center' });
      return;
    }
    // On a phone the product takes the place of the list.
    if (!row?.offsetParent) document.documentElement.scrollTop = 0;
    // A form that was opened from Inicio already has the focus in its first field.
    if (!document.activeElement?.closest('.product-panel form')) panelHeading.current?.focus({ preventScroll: true });
  }, [productId, productReady]);

  const draft = movementDrafts.use(actor);
  const saving = actor !== undefined && isInventoryMovementSending(actor);
  const edit = productEdits.use(actor);
  const editing = edit !== undefined && String(edit.original.id) === productId && (Boolean(edit.saving) || isEdited(edit));
  const written = editing || (draft !== undefined && String(draft.productId) === productId && (saving || isWritten(draft)));
  const busy = editing ? Boolean(edit.saving) : saving;
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    written && nextLocation.pathname !== currentLocation.pathname && nextLocation.pathname !== '/login');
  const discardEdit = () => {
    // The list may not know about a change without an answer.
    if (edit?.unanswered) reload();
    if (actor) productEdits.set(actor, undefined);
  };
  const discard = () => {
    discardEdit();
    if (actor) movementDrafts.set(actor, undefined);
  };
  useEffect(() => {
    if (blocker.state === 'blocked' && !written) blocker.proceed();
  }, [blocker, written]);
  // A form left open without anything written does not wait for the person to return.
  useEffect(() => {
    if (actor && draft && String(draft.productId) !== productId) movementDrafts.set(actor, undefined);
  }, [actor, draft, productId]);
  useEffect(() => {
    if (actor && edit && !edit.saving && String(edit.original.id) !== productId) productEdits.set(actor, undefined);
  }, [actor, edit, productId]);

  const renderPanel = () => {
    if (product && actor) {
      return (
        <ProductPanel key={product.id} actor={actor} product={product} refreshing={inventory.refreshing} headingRef={panelHeading}
          editable={me.data?.rol === 'Administrador'} categories={categories} onChange={showChanged} onDiscardEdit={discardEdit} />
      );
    }
    return productId === undefined ? (
      <>
        <h2>Elige un producto</h2>
        <p className="muted">Aquí verás su stock y podrás registrar entradas y salidas.</p>
      </>
    ) : (
      <>
        <h2 ref={panelHeading} tabIndex={-1}>Este producto no existe.</h2>
        <p className="muted">Búscalo en la lista por su código o su nombre.</p>
      </>
    );
  };

  const renderContent = () => {
    if (inventory.status === 'loading') {
      return (
        <div className="card list-skeleton">
          <p role="status" className="visually-hidden">Cargando productos</p>
          {Array.from({ length: 6 }, (_, index) => <div key={index} />)}
        </div>
      );
    }
    if (!products) {
      return (
        <div className="card">
          <ReadNotice status={inventory.status} failure="No se pudieron cargar los productos." onRetry={reload} />
        </div>
      );
    }
    if (products.length === 0) {
      return (
        <div className="card notice">
          <strong>Todavía no hay productos.</strong>
          <p>Agrega el primero para empezar a registrar entradas y salidas.</p>
          <Link className="primary-button" to="/productos/nuevo">Agregar el primer producto</Link>
        </div>
      );
    }
    return (
      <div className="workspace">
        <ProductList products={products} view={view} selectedId={product?.id} refreshing={inventory.refreshing}
          address={addressOf} onFilter={(filter) => show({ filter })} onClear={() => show({ search: '', filter: '' })}
          onRefresh={reload} />
        <section className="product-panel" aria-label="Producto elegido">{renderPanel()}</section>
      </div>
    );
  };

  return (
    <div className={productId === undefined ? 'products' : 'products product-open'}>
      <Link className="back-link back-to-list" to={addressOf({})}>Volver a productos</Link>
      <header className="products-header">
        <h1 ref={heading} tabIndex={-1}>Productos</h1>
        <input type="search" aria-label="Buscar por código, nombre o talla" placeholder="Código, nombre o talla"
          value={view.search} onChange={(event) => show({ search: event.target.value }, true)} />
        <Link className="secondary-button" to="/productos/nuevo">Nuevo producto</Link>
      </header>
      {renderContent()}
      {blocker.state === 'blocked' && written && (
        <LeaveDialog title={busy ? (editing ? 'Se están guardando los cambios' : 'Se está guardando el movimiento') : '¿Descartar lo que escribiste?'}
          text={busy ? 'Al terminar irás a la página que elegiste.'
            : editing ? 'Los cambios del producto todavía no se guardaron.' : 'El movimiento todavía no se guardó.'}
          stay={busy ? 'Quedarme aquí' : 'Seguir editando'} onStay={() => blocker.reset()}
          discard="Descartar" onDiscard={busy ? undefined : discard} />
      )}
    </div>
  );
}

export default ProductCatalog;
