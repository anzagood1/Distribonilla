import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import { AppShell } from '../../src/components/AppShell';
import { HomePage } from '../../src/pages/HomePage';
import ProductCatalog from '../../src/pages/ProductCatalog';
import { movementDrafts, newMovementDraft } from '../../src/services/movementDraft';
import { startInventoryMovement } from '../../src/services/inventoryMovementIntent';
import { product } from './workspace';

const mocks = vi.hoisted(() => ({
  getSummary: vi.fn(), getProducts: vi.fn(), getCategories: vi.fn(), getRecentMovements: vi.fn(), getMe: vi.fn(), registerInventoryEntry: vi.fn(),
}));
vi.mock('../../src/services/productService', () => mocks);

const low = { ...product, stock_actual: 3, stock_minimo: 10, stock_bajo: true };
const out = { ...product, id: 9, codigo: 'PRD-00009', nombre: 'Mandil', talla: null, stock_actual: 0, stock_minimo: 12, stock_bajo: true };
const move = {
  id: 1, tipo: 'salida', cantidad: 4, motivo: 'daño', fecha: '2026-12-26T15:42:00Z', producto_id: 8,
  producto_nombre: 'Camiseta', producto_talla: 'M', usuario_nombre: 'Luis Inventado',
};
const quiet = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']
  .map((fecha) => ({ fecha, entradas: 0, salidas: 0 }));
const summary = {
  activos: 120, stock_bajo: 6, agotados: 2, inactivos: 3, por_reponer: [out, low], movimientos_recientes: [move],
  dias: quiet.map((day, index) => index === 6 ? { ...day, entradas: 40, salidas: 10 } : index === 4 ? { ...day, salidas: 20 } : day),
};
const nothing = { ...summary, activos: 0, stock_bajo: 0, agotados: 0, inactivos: 0, por_reponer: [], movimientos_recientes: [], dias: quiet };

let actor = 0;
beforeEach(() => {
  actor++;
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T17:00:00Z') });
  vi.stubGlobal('fetch', async () => new Response());
  mocks.getSummary.mockResolvedValue(summary);
  mocks.getProducts.mockResolvedValue([low, out]);
  mocks.getRecentMovements.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const person = () => 'home-' + actor;

function open() {
  const user = { id: person(), email: 'rosa@example.com', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
  const router = createMemoryRouter([{
    element: <AppShell />,
    children: [
      { path: '/home', element: <HomePage /> },
      { path: '/productos/:productId?', element: <ProductCatalog /> },
      { path: '*', element: <h1>Otra página</h1> },
    ],
  }], { initialEntries: ['/home'] });
  render(
    <AuthContext.Provider value={{
      user, session: { user, access_token: 'fixture-access', refresh_token: '', token_type: 'bearer', expires_in: 900 },
      loading: false, configurationError: null, ended: false,
      login: async () => ({ error: null }), logout: async () => ({ error: null }),
    }}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  );
  return router;
}
const link = (name: string | RegExp) => screen.getByRole('link', { name });
const failure = (status?: number) => Object.assign(new AxiosError('PRIVATE_FIXTURE', status ? undefined : 'ERR_NETWORK'),
  status ? { response: { status, data: {} } as AxiosResponse } : {});

it('shows three figures that open their filter', async () => {
  open();
  await screen.findByText('productos activos');
  expect([/^120 productos activos$/, /^6 con stock bajo$/, /^2 agotados$/].map((name) => link(name).getAttribute('href')))
    .toEqual(['/productos', '/productos?filtro=bajo', '/productos?filtro=agotados']);
  // The email is the only sign of whose session it is on a shared computer.
  expect(screen.getByText('rosa@example.com', { selector: 'strong' })).toBeTruthy();
});

it('writes one unit in singular and does not alarm with a zero', async () => {
  mocks.getSummary.mockResolvedValue({ ...summary, activos: 1, stock_bajo: 0, agotados: 1 });
  open();
  await screen.findByText('producto activo');
  expect(link('1 agotado').className).toContain('stock-out');
  expect(link('0 con stock bajo').className).not.toContain('stock-low');
});

it('lists what to restock and opens the form of the entry without saving anything', async () => {
  const router = open();
  const list = within(await screen.findByRole('list', { name: 'Por reponer' }));
  expect(list.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'MandilAgotado, mínimo 12Registrar entrada', 'Camiseta, talla MQuedan 3, mínimo 10Registrar entrada',
  ]);
  expect(screen.getByText('Los 2 más urgentes de 8.')).toBeTruthy();
  fireEvent.click(list.getByRole('link', { name: 'Registrar entrada de Camiseta, talla M' }));
  expect(router.state.location.pathname).toBe('/productos/8');
  await screen.findByRole('heading', { name: 'Registrar entrada' });
  // Ready to write the quantity.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Cantidad')));
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();
});

it('keeps an entry of that product that was already being written', async () => {
  movementDrafts.set(person(), { ...newMovementDraft(8, 'entrada'), notes: 'A medias' });
  open();
  fireEvent.click(await screen.findByRole('link', { name: 'Registrar entrada de Camiseta, talla M' }));
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Notas (opcional)')).value).toBe('A medias');
});

it('opens only the product while another movement is unconfirmed, and reads again when it is solved', async () => {
  mocks.registerInventoryEntry.mockResolvedValue('uncertain');
  await startInventoryMovement(person(), { name: 'Mandil', code: 'PRD-00009' },
    { type: 'entrada', payload: { producto_id: 9, cantidad: 1, motivo: 'Compra' } });
  open();
  await screen.findByRole('region', { name: 'Movimiento pendiente' });
  await screen.findByText('productos activos');
  mocks.registerInventoryEntry.mockResolvedValue('confirmed');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar movimiento' }));
  await waitFor(() => expect(mocks.getSummary).toHaveBeenCalledTimes(2));

  mocks.registerInventoryEntry.mockResolvedValue('uncertain');
  await act(async () => {
    await startInventoryMovement(person(), { name: 'Mandil', code: 'PRD-00009' },
      { type: 'entrada', payload: { producto_id: 9, cantidad: 1, motivo: 'Compra' } });
  });
  fireEvent.click(link('Registrar entrada de Camiseta, talla M'));
  await screen.findByText('Resuelve primero el movimiento pendiente.');
  expect(screen.queryByRole('heading', { name: 'Registrar entrada' })).toBeNull();
  // Once it is solved, no form opens by itself.
  mocks.registerInventoryEntry.mockResolvedValue('confirmed');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar movimiento' }));
  await waitFor(() => expect(screen.queryByText('Resuelve primero el movimiento pendiente.')).toBeNull());
  expect(screen.queryByRole('heading', { name: 'Registrar entrada' })).toBeNull();
});

it('shows the newest movements with product, person and time', async () => {
  mocks.getSummary.mockResolvedValue({ ...summary, movimientos_recientes: [
    move, { ...move, id: 2, tipo: 'entrada', cantidad: 30, motivo: 'Compra', producto_talla: null, usuario_nombre: null, fecha: '2026-12-25T14:15:00Z' },
  ] });
  open();
  const list = within(await screen.findByRole('list', { name: 'Movimientos recientes' }));
  expect(list.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    '−4Camiseta, talla MSalida: daño. Luis InventadoHoy, 10:42', '+30CamisetaEntrada: CompraAyer, 09:15',
  ]);
});

it('draws the units of each day with the same scale and writes every value', async () => {
  open();
  const table = await screen.findByRole('table', { name: 'Entradas y salidas' });
  const rows = within(table).getAllByRole('row');
  expect(rows.map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
    ['Día', 'Entradas', 'Salidas'],
    ['Hoy', '40', '10'], ['Ayer', '0', '0'], ['jue 24 dic', '0', '20'], ['mié 23 dic', '0', '0'],
    ['mar 22 dic', '0', '0'], ['lun 21 dic', '0', '0'], ['dom 20 dic', '0', '0'],
  ]);
  const shares = [...table.querySelectorAll<HTMLElement>('.units-bar')].map((bar) => bar.style.getPropertyValue('--share'));
  expect(shares.slice(0, 6)).toEqual(['1', '0.25', '0', '0', '0', '0.5']);
});

it('explains an inventory without problems, movements or units', async () => {
  mocks.getSummary.mockResolvedValue({ ...nothing, activos: 4 });
  open();
  expect(await screen.findByText('Nada por reponer. Todos los productos superan su mínimo.')).toBeTruthy();
  expect(screen.getByText('Todavía no hay movimientos.')).toBeTruthy();
  expect(screen.getByText('No hubo entradas ni salidas en estos 7 días.')).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
});

it('offers to create the first product when there is none', async () => {
  mocks.getSummary.mockResolvedValue(nothing);
  open();
  await screen.findByText('Todavía no hay productos.');
  expect(link('Agregar el primer producto').getAttribute('href')).toBe('/productos/nuevo');
  expect(screen.queryByText('productos activos')).toBeNull();
});

it.each([
  [undefined, 'El servidor está despertando.'],
  [500, 'No se pudo cargar el resumen.'],
  [503, 'El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos.'],
  // An older server without this address: it is not a product that does not exist.
  [404, 'No se pudo cargar el resumen.'],
])('keeps the shortcuts when the summary fails (%s)', async (status, message) => {
  mocks.getSummary.mockRejectedValue(failure(status));
  open();
  expect((await screen.findByText(message))).toBeTruthy();
  expect(link('Registrar movimiento').getAttribute('href')).toBe('/productos');
  expect(link('Nuevo producto').getAttribute('href')).toBe('/productos/nuevo');
  expect(document.body.textContent).not.toContain('PRIVATE_FIXTURE');
});

it('says that there is no internet', async () => {
  vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
  mocks.getSummary.mockRejectedValue(failure());
  open();
  expect(await screen.findByText('No tienes internet.')).toBeTruthy();
});

it('announces that it is loading, retries after a failure and updates when asked', async () => {
  mocks.getSummary.mockRejectedValueOnce(failure(500));
  open();
  expect(screen.getByText('Cargando el resumen').getAttribute('role')).toBe('status');
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  await screen.findByText('productos activos');
  mocks.getSummary.mockResolvedValue({ ...summary, activos: 121 });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar resumen' }));
  // The previous figures stay while the new ones arrive.
  expect(link(/^120 productos activos$/)).toBeTruthy();
  await waitFor(() => expect(link(/^121 productos activos$/)).toBeTruthy());
});
