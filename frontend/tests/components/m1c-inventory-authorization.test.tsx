import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import type { Session } from '@supabase/supabase-js';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import ProductCatalog from '../../src/pages/ProductCatalog';
import ProductKardex from '../../src/pages/ProductKardex';

const mock = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getCategories: vi.fn(),
  getMe: vi.fn(),
  getProductMovements: vi.fn(),
  getRecentMovements: vi.fn(),
  registerInventoryEntry: vi.fn(),
  registerInventoryExit: vi.fn(),
}));

vi.mock('../../src/services/productService', () => ({
  ...mock,
  // The history reads only its product. Both pages share the products of each test.
  getProduct: async (scope: unknown) => (await mock.getProducts(scope))[0],
}));

function session(actor: string, generation = 1): Session {
  return {
    access_token: 'fixture-access-' + generation,
    refresh_token: 'fixture-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    user: { id: actor, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
  };
}

const active = session('active-a');
type Page = 'catalog' | 'kardex';
// Leaving a half-written movement asks first, which needs a data router.
const routers = Object.fromEntries(Object.entries({ catalog: '/productos/8', kardex: '/productos/8/kardex' }).map(
  ([kind, path]) => [kind, createMemoryRouter([
    { path: '/productos/:productId?', element: <ProductCatalog /> },
    { path: '/productos/:productId/kardex', element: <ProductKardex /> },
  ], { initialEntries: [path] })],
));
function page(kind: Page, value: Session | null, user = value?.user ?? null, loading = false) {
  return (
    <AuthContext.Provider value={{
      session: value, user, loading, configurationError: null,
      login: async () => ({ error: null }), logout: async () => ({ error: null }),
    }}>
      <RouterProvider router={routers[kind]} />
    </AuthContext.Provider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.getProducts.mockResolvedValue([]);
  mock.getProductMovements.mockResolvedValue([]);
  mock.getRecentMovements.mockResolvedValue([]);
});
afterEach(cleanup);

describe.each(['catalog', 'kardex'] as const)('%s authorization preconditions', (kind) => {
  it('does not start a read when a user object exists without a session', () => {
    render(page(kind, null, active.user));
    expect(mock.getProducts).not.toHaveBeenCalled();
    expect(mock.getProductMovements).not.toHaveBeenCalled();
  });

  it('does not start a read while authorization is initializing', () => {
    render(page(kind, active, active.user, true));
    expect(mock.getProducts).not.toHaveBeenCalled();
    expect(mock.getProductMovements).not.toHaveBeenCalled();
  });

  it('revalidates with a new session for the same actor without dispatching a write', async () => {
    const view = render(page(kind, active));
    await screen.findByText(kind === 'catalog' ? 'Todavía no hay productos.' : 'Sin movimientos registrados');
    expect(mock.getProducts).toHaveBeenCalledTimes(1);
    view.rerender(page(kind, session('active-a', 2)));
    await waitFor(() => expect(mock.getProducts).toHaveBeenCalledTimes(2), { timeout: 400 });
    expect(mock.registerInventoryEntry).not.toHaveBeenCalled();
    expect(mock.registerInventoryExit).not.toHaveBeenCalled();
  });
});

const sample = {
  id: 8, codigo: 'PRD-00008', nombre: 'Artículo sintético A', descripcion: null, activo: true, stock_bajo: false, categoria_id: null,
  precio_unitario: 10, talla: null, stock_actual: 83, stock_minimo: 15, aplica_iva: false,
};
const other = { ...sample, nombre: 'Artículo sintético B', stock_actual: 27 };
const activity = {
  id: 18, producto_id: 8, tipo: 'entrada', cantidad: 13, motivo: 'Detalle ficticio A',
  notas: 'Nota ficticia A', fecha: '2026-12-10T00:00:00Z', usuario_id: 1, stock_anterior: 70,
  stock_resultante: 83,
};

// In the products page the name is in the list and in the panel.
const visible = (name: string) => screen.findByRole('heading', { name: new RegExp(`(^|^Historial de )${name}$`) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function refresh(kind: Page) {
  fireEvent.click(screen.getByRole('button', { name: kind === 'catalog' ? 'Actualizar lista' : 'Actualizar historial' }));
}

function expectHidden(kind: Page) {
  for (const marker of ['Artículo sintético A', 'PRD-00008', '83', 'Salida: Detalle ficticio A', 'Entrada: Detalle ficticio A', 'Nota ficticia A', '+13']) {
    expect(screen.queryAllByText(marker, { exact: true })).toHaveLength(0);
  }
  expect(screen.queryByRole('table')).toBeNull();
  if (kind === 'catalog') {
    expect(screen.queryByRole('region', { name: 'Producto elegido' })).toBeNull();
    // Neither the amounts of the filters.
    expect(screen.queryByRole('button', { name: /Activos|Stock bajo|Agotados|Inactivos/ })).toBeNull();
  } else {
    expect(screen.getByRole('heading', { name: 'Historial del producto' })).toBeTruthy();
    expect(screen.queryByText(/en bodega/)).toBeNull();
  }
}

function readError(kind: Page, error: unknown) {
  const query = kind === 'catalog' ? mock.getProducts : mock.getProductMovements;
  query.mockRejectedValueOnce(error);
}

function deny(status: 401 | 403) {
  return Object.assign(new AxiosError('Synthetic rejection'), { response: { status } });
}

describe.each(['catalog', 'kardex'] as const)('%s protected display contract', (kind) => {
  beforeEach(() => {
    mock.getProducts.mockResolvedValue([sample]);
    mock.getProductMovements.mockResolvedValue([activity]);
    mock.getRecentMovements.mockResolvedValue([{ ...activity, tipo: 'salida' }]);
  });

  async function loadVisible() {
    const view = render(page(kind, active));
    await visible(sample.nombre);
    if (kind === 'catalog') {
      const panel = within(screen.getByRole('region', { name: 'Producto elegido' }));
      expect(screen.getByText('PRD-00008')).toBeTruthy();
      expect(panel.getByText('83')).toBeTruthy();
      expect(await panel.findByText('Salida: Detalle ficticio A')).toBeTruthy();
    } else {
      expect(screen.getByRole('heading', { name: 'Historial de ' + sample.nombre })).toBeTruthy();
      expect(screen.getByText('Entrada: Detalle ficticio A')).toBeTruthy();
      expect(screen.getByText('Nota ficticia A')).toBeTruthy();
      expect(screen.getByText('+13')).toBeTruthy();
    }
    return view;
  }

  it.each([401, 403] as const)('clears a previously visible snapshot on a current %s; authorized retry restores it', async (status) => {
    await loadVisible();
    readError(kind, deny(status));
    refresh(kind);
    expect((await screen.findByRole('alert')).textContent).toMatch(/sesión no está autorizada/);
    expectHidden(kind);
    fireEvent.click(screen.getByRole('button', {name: 'Reintentar'}));
    await visible(sample.nombre);
  });

  it('keeps the snapshot when the tab returns with a new session object and the same token', async () => {
    const view = await loadVisible();
    view.rerender(page(kind, session(active.user.id)));
    expect(await visible(sample.nombre)).toBeTruthy();
    await act(async () => {});
    expect(mock.getProducts).toHaveBeenCalledTimes(1);
  });

  it('requires a successful read for a replacement actor the service denies', async () => {
    const view = await loadVisible();
    readError(kind, deny(403));
    view.rerender(page(kind, session('denied-actor')));
    expectHidden(kind);
    expect((await screen.findByRole('alert')).textContent).toMatch(/sesión no está autorizada/);
    expectHidden(kind);
  });

  it.each(['new actor', 'same actor with replacement session'] as const)(
    'hides the previously authorized snapshot until fresh data for %s is accepted',
    async (change) => {
      const view = await loadVisible();
      const coming = deferred<typeof sample[]>();
      mock.getProducts.mockReturnValueOnce(coming.promise);
      view.rerender(page(kind, session(change === 'new actor' ? 'active-b' : active.user.id, 2)));
      expectHidden(kind);
      await act(async () => { coming.resolve([other]); });
      await visible(other.nombre);
      expect(screen.queryByText(sample.nombre, { exact: true })).toBeNull();
      expect(mock.registerInventoryEntry).not.toHaveBeenCalled();
      expect(mock.registerInventoryExit).not.toHaveBeenCalled();
    },
  );

  it('does not let an obsolete result replace a successful result of the current authorization', async () => {
    const obsolete = deferred<typeof sample[]>();
    mock.getProducts.mockReturnValueOnce(obsolete.promise).mockResolvedValueOnce([other]);
    mock.getRecentMovements.mockResolvedValue([]);
    mock.getProductMovements.mockResolvedValueOnce([activity]).mockResolvedValueOnce([
      { ...activity, motivo: 'Detalle ficticio B', notas: null },
    ]);
    const view = render(page(kind, active));
    expect(mock.getProducts).toHaveBeenCalledTimes(1);
    view.rerender(page(kind, session('active-b', 2)));
    await visible(other.nombre);
    await act(async () => { obsolete.resolve([sample]); });
    expect(await visible(other.nombre)).toBeTruthy();
    expect(screen.queryByText(sample.nombre, { exact: true })).toBeNull();
    expect(screen.queryByText(/Detalle ficticio A/)).toBeNull();
  });

  it('hides the snapshot on logout, starts no new read and ignores completion of pending work', async () => {
    const view = await loadVisible();
    const obsolete = deferred<typeof sample[]>();
    mock.getProducts.mockReturnValueOnce(obsolete.promise);
    refresh(kind);
    expect(mock.getProducts).toHaveBeenCalledTimes(2);
    view.rerender(page(kind, null));
    expectHidden(kind);
    await act(async () => { obsolete.resolve([sample]); });
    expectHidden(kind);
    expect(mock.getProducts).toHaveBeenCalledTimes(2);
  });

  it('distinguishes transport failure for the same actor from a denial, then restores via a good read', async () => {
    await loadVisible();
    readError(kind, new Error('Synthetic transport failure'));
    refresh(kind);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(kind === 'catalog' ? 'No se pudieron cargar los productos.' : 'No se pudo cargar el historial del producto.');
    expect(alert.textContent).not.toMatch(/no está autorizada/);
    expectHidden(kind);
    fireEvent.click(screen.getByRole('button', {name: 'Reintentar'}));
    await visible(sample.nombre);
  });
});
