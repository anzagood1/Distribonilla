import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthRetryableFetchError, type Session } from '@supabase/supabase-js';
import axios, { AxiosError, type AxiosAdapter } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import { inventoryAccessDenied, inventoryServiceUnavailable, inventorySessionRequired } from '../../src/auth/useAuthorizedInventoryRead';

const getSession = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/supabase', () => ({ supabase: { auth: { getSession } } }));

function session(id: string, generation = 1): Session {
  return {
    user: { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
    access_token: 'synthetic-' + id + generation, refresh_token: '', token_type: 'bearer', expires_in: 900,
  };
}
const a = session('a');
const renewed = session('a', 2);
const b = session('b');
const result = (value: Session | null) => ({ data: { session: value }, error: null });
const base = '/api/v1/inventory/items/';
const sent: Array<{ path?: string; method?: string; credential: string }> = [];
let status: number;
let barrier: Promise<void> | undefined;
let catalog: Array<{ id: number }> | undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// The real Axios instance inherits only a test transport. Never retain header values.
const transport: AxiosAdapter = async (config) => {
  const credential = Object.entries({ a, renewed, b }).find(
    ([, value]) => config.headers.get('Authorization') === 'Bearer ' + value.access_token,
  )?.[0] ?? 'unexpected';
  sent.push({ method: config.method, path: config.url, credential });
  const item = { id: 8, nombre: 'Product ' + credential, codigo: 'PRD-00008', activo: true, stock_bajo: true, stock_actual: 2, stock_minimo: 3, precio_unitario: 5 };
  const skip = config.params?.skip ?? 0;
  const one = config.url?.endsWith('/movements') ? [] : item;
  const data = config.url === base ? catalog?.slice(skip, skip + 100) ?? [item] : one;
  const response = { config, data, status, headers: {}, statusText: 'synthetic' };
  await barrier;
  if (response.status !== 200) throw new AxiosError('Rejected', undefined, config, undefined, response);
  return response;
};
const previous = axios.defaults.adapter;
axios.defaults.adapter = transport;
const { getProducts } = await import('../../src/services/productService');
axios.defaults.adapter = previous;
const { default: Catalog } = await import('../../src/pages/ProductCatalog');
const { default: Kardex } = await import('../../src/pages/ProductKardex');

const routers = {
  catalog: createMemoryRouter([{ path: '/productos/:productId?', element: <Catalog /> }], { initialEntries: ['/productos'] }),
  kardex: createMemoryRouter([{ path: '/productos/:productId/kardex', element: <Kardex /> }], { initialEntries: ['/productos/8/kardex'] }),
};

function page(view: 'catalog' | 'kardex', active: Session | null) {
  return (
    <AuthContext.Provider value={{
      user: active?.user ?? null, session: active, loading: false, configurationError: null,
      login: async () => ({ error: null }), logout: async () => ({ error: null }),
    }}>
      <RouterProvider router={routers[view]} />
    </AuthContext.Provider>
  );
}

beforeEach(() => {
  // The website itself answers: there is internet.
  vi.stubGlobal('fetch', async () => new Response());
  sent.length = 0;
  status = 200;
  barrier = undefined;
  catalog = undefined;
  getSession.mockReset().mockResolvedValue(result(a));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(['catalog', 'kardex'] as const)('%s with real Axios', (view) => {
  const paths = view === 'catalog' ? [base] : [base + '8', base + '8/movements'];

  it('drops A snapshot and dispatches nothing with B, then recovers on A renewal', async () => {
    const ui = render(page(view, a));
    await screen.findByText(/Product a$/);
    if (view === 'catalog') expect(screen.getByText('Stock bajo').classList.contains('stock-low')).toBe(true);
    sent.length = 0;
    getSession.mockClear().mockResolvedValue(result(b));
    await act(async () => ui.rerender(page(view, session('a', 3))));
    expect(getSession).toHaveBeenCalledTimes(paths.length);
    expect(sent).toEqual([]);
    expect(screen.getByText(inventoryAccessDenied)).toBeTruthy();
    expect(screen.queryByText(/Product /)).toBeNull();
    expect(screen.queryByText('Stock bajo')).toBeNull();

    getSession.mockClear().mockResolvedValue(result(renewed));
    ui.rerender(page(view, renewed));
    await screen.findByText(/Product renewed$/);
    expect(sent).toEqual(paths.map((path) => ({ path, method: 'get', credential: 'renewed' })));
    expect(getSession).toHaveBeenCalledTimes(paths.length);
  });

  it('invalidates pending session lookups on an actor change', async () => {
    const lookup = deferred<ReturnType<typeof result>>();
    getSession.mockReturnValue(lookup.promise);
    const ui = render(page(view, a));
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(paths.length));
    getSession.mockResolvedValue(result(b));
    ui.rerender(page(view, b));
    await screen.findByText(/Product b$/);
    await act(async () => lookup.resolve(result(a)));
    expect(sent.map((event) => event.credential)).toEqual(paths.map(() => 'b'));
    expect(screen.queryByText(/Product a$/)).toBeNull();
  });

  it.each(['renew', 'logout'])('drops a delayed 200 after %s', async (transition) => {
    const first = deferred<void>();
    barrier = first.promise;
    const ui = render(page(view, a));
    await waitFor(() => expect(sent).toHaveLength(paths.length));
    barrier = undefined;
    getSession.mockResolvedValue(result(renewed));
    ui.rerender(page(view, transition === 'logout' ? null : renewed));
    const expected = transition === 'logout' ? inventorySessionRequired : /Product renewed$/;
    await screen.findByText(expected);
    await act(async () => first.resolve());
    expect(screen.queryByText(/Product a$/)).toBeNull();
    expect(screen.getByText(expected)).toBeTruthy();
    expect(sent).toHaveLength(paths.length * (transition === 'logout' ? 1 : 2));
  });

  it.each([401, 403])('clears the snapshot on HTTP %s and allows recovery', async (code) => {
    const ui = render(page(view, a));
    await screen.findByText(/Product a$/);
    status = code;
    ui.rerender(page(view, session('a', 3)));
    await screen.findByText(inventoryAccessDenied);
    expect(sent).toHaveLength(2 * paths.length);
    expect(screen.queryByText(/Product a$/)).toBeNull();
    status = 200;
    getSession.mockResolvedValue(result(renewed));
    ui.rerender(page(view, renewed));
    await screen.findByText(/Product renewed$/);
  });

  it('reports HTTP 503 as a service problem and allows recovery', async () => {
    status = 503;
    render(page(view, a));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(inventoryServiceUnavailable);
    expect(alert.textContent).not.toContain(inventoryAccessDenied);
    status = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(/Product a$/);
  });

  it('blames the connection when an expired session cannot be renewed offline', async () => {
    getSession.mockResolvedValue({ ...result(null), error: new AuthRetryableFetchError('Failed to fetch', 0) });
    render(page(view, a));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Comprueba la conexión con el servidor e inténtalo de nuevo.');
    expect(alert.textContent).not.toContain(inventoryAccessDenied);
    expect(sent).toEqual([]);
    getSession.mockResolvedValue(result(renewed));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(/Product renewed$/);
  });
});

const scope = { actor: 'a', signal: new AbortController().signal };
it.each([
  ['missing', result(null)],
  ['wrong actor', result(b)],
  ['empty credential', result({ ...a, access_token: ' ' })],
  ['expired', result({ ...a, expires_at: 1 })],
  ['provider error', { ...result(a), error: new Error('unusable') }],
] as const)('does not dispatch a low-stock request with %s', async (_, response) => {
  getSession.mockResolvedValue(response);
  const rejected = await getProducts(scope, 'low-stock').then(() => false, () => true);
  expect(sent).toEqual([]);
  expect(rejected).toBe(true);
  expect(getSession).toHaveBeenCalledTimes(1);
});

it('uses one renewed session for both matching and the low-stock bearer', async () => {
  getSession.mockResolvedValueOnce(result(renewed)).mockResolvedValue(result(b));
  await getProducts(scope, 'low-stock');
  expect(sent).toEqual([{ method: 'get', path: base + 'low-stock/', credential: 'renewed' }]);
  expect(getSession).toHaveBeenCalledTimes(1);
});

it.each([
  [0, 1], [99, 1], [100, 2], [101, 2], [201, 3],
])('loads each of %i products once, in %i requests with the same credential', async (total, requests) => {
  catalog = Array.from({ length: total }, (_, index) => ({ id: index + 1 }));
  const products = await getProducts(scope);
  expect(products.map((item) => item.id)).toEqual(catalog.map((item) => item.id));
  expect(sent).toEqual(Array.from({ length: requests }, () => ({ method: 'get', path: base, credential: 'a' })));
  expect(getSession).toHaveBeenCalledTimes(1);
});
