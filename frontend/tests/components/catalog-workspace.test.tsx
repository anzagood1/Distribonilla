import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openWorkspace, product } from './workspace';

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getCategories: vi.fn(),
  getMe: vi.fn(),
  getRecentMovements: vi.fn(),
  registerInventoryEntry: vi.fn(),
  registerInventoryExit: vi.fn(),
}));
vi.mock('../../src/services/productService', () => mocks);

const catalog = [
  product,
  { ...product, id: 9, codigo: 'PRD-00009', nombre: 'Pantalón cargo', talla: '32', precio_unitario: '1234.5', stock_actual: 3, stock_minimo: 10, stock_bajo: true },
  // The API also marks a product without stock as low.
  { ...product, id: 10, codigo: 'PRD-00010', nombre: 'Camisa Oxford', talla: null, stock_actual: 0, stock_bajo: true },
  { ...product, id: 11, codigo: 'PRD-00011', nombre: 'Mandil retirado', activo: false },
];
const movement = {
  id: 1, producto_id: 8, tipo: 'salida', cantidad: 4, motivo: 'daño', notas: null, fecha: '2026-12-24T15:42:00Z',
  usuario_id: 2, usuario_nombre: 'Luis Inventado', stock_anterior: 12, stock_resultante: 8,
};

let actor = 0;
const open = (path: string) => openWorkspace(path, 'workspace-' + actor);
const rows = () => within(screen.getByRole('region', { name: 'Lista de productos' })).queryAllByRole('listitem').map((row) => row.textContent);
const search = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Buscar por código, nombre o talla' });

beforeEach(() => {
  actor++;
  vi.resetAllMocks();
  mocks.getProducts.mockResolvedValue(catalog);
  mocks.getRecentMovements.mockResolvedValue([]);
  mocks.registerInventoryEntry.mockResolvedValue('confirmed');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('invites to choose a product instead of choosing one', async () => {
  open('/productos');
  await screen.findByText('Camiseta, talla M');
  expect(screen.getByRole('region', { name: 'Producto elegido' }).textContent).toContain('Elige un producto');
  expect(screen.queryByRole('button', { name: 'Registrar entrada' })).toBeNull();
  expect(mocks.getRecentMovements).not.toHaveBeenCalled();
});

it('shows the real code, the price and the state as text', async () => {
  open('/productos');
  await screen.findByText('Camiseta, talla M');
  expect(rows()).toEqual([
    'Camiseta, talla MPRD-00008$20.008 unidadesDisponible',
    'Pantalón cargo, talla 32PRD-00009$1,234.503 unidadesStock bajo',
    'Camisa OxfordPRD-00010$20.000 unidadesAgotado',
  ]);
});

it.each([
  ['Activos, 3', undefined, ['PRD-00008', 'PRD-00009', 'PRD-00010']],
  ['Stock bajo, 1', 'bajo', ['PRD-00009']],
  ['Agotados, 1', 'agotados', ['PRD-00010']],
  ['Inactivos, 1', 'inactivos', ['PRD-00011']],
])('filters %s with its real amount and keeps the filter in the address', async (label, value, codes) => {
  const { router } = open('/productos?filtro=inactivos');
  const button = await screen.findByRole('button', { name: label });
  fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
  expect(rows().map((row) => /PRD-\d+/.exec(row!)![0])).toEqual(codes);
  expect(new URLSearchParams(router.state.location.search).get('filtro')).toBe(value ?? null);
});

it.each([
  ['pantalon', ['PRD-00009']],
  ['CARGO  pantalón', ['PRD-00009']],
  ['32 cargo', ['PRD-00009']],
  ['prd-00010', ['PRD-00010']],
  ['camis', ['PRD-00008', 'PRD-00010']],
  // A size is a whole word: the "m" of "Camisa Oxford" is not a size.
  ['camis m', ['PRD-00008']],
  ['talla m', ['PRD-00008']],
  ['retirado', []],
])('finds "%s" by code, name or size', async (text, codes) => {
  const { router } = open('/productos');
  await screen.findByText('Camiseta, talla M');
  fireEvent.change(search(), { target: { value: text } });
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('q')).toBe(text));
  expect(rows().map((row) => /PRD-\d+/.exec(row!)![0])).toEqual(codes);
});

it('says when nothing matches and clears the search and the filter', async () => {
  const { router } = open('/productos/8?q=nada&filtro=bajo');
  await screen.findByText('No hay productos que coincidan.');
  expect(search().value).toBe('nada');
  fireEvent.click(screen.getByRole('button', { name: 'Ver todos los activos' }));
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(search().value).toBe('');
  expect(router.state.location.pathname + router.state.location.search).toBe('/productos/8');
});

it('shows 50 products per page and goes back to the first page after a search', async () => {
  mocks.getProducts.mockResolvedValue(Array.from({ length: 120 }, (_, index) => ({
    ...product, id: index + 1, codigo: 'PRD-' + String(index + 1).padStart(5, '0'),
  })));
  const { router } = open('/productos?pagina=99');
  await screen.findByText('101 a 120 de 120');
  expect(rows()).toHaveLength(20);
  expect(screen.queryByRole('link', { name: 'Página siguiente' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Página anterior' }));
  await screen.findByText('51 a 100 de 120');
  expect(rows()).toHaveLength(50);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Lista de productos' })));
  fireEvent.change(search(), { target: { value: '0001' } });
  await waitFor(() => expect(rows()).toHaveLength(11));
  expect(router.state.location.search).toBe('?q=0001');
  expect(screen.queryByText(/ de 11$/)).toBeNull();
});

it('filters, searches and changes the page in a browser without URLSearchParams.size or URL.canParse', async () => {
  // iOS 16 and Chrome before 113.
  vi.stubGlobal('URLSearchParams', class extends URLSearchParams { override get size() { return undefined as never; } });
  vi.stubGlobal('URL', class extends URL { static override canParse = undefined as never; });
  mocks.getProducts.mockResolvedValue([
    ...Array.from({ length: 60 }, (_, index) => ({ ...product, id: index + 100, nombre: 'Gorra ' + index })), catalog[1],
  ]);
  const { router } = open('/productos');
  fireEvent.click(await screen.findByRole('link', { name: 'Página siguiente' }));
  await waitFor(() => expect(rows()).toHaveLength(11));
  expect(router.state.location.search).toBe('?pagina=2');
  fireEvent.click(screen.getByRole('button', { name: 'Stock bajo, 1' }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(router.state.location.search).toBe('?filtro=bajo');
  fireEvent.change(search(), { target: { value: 'cargo' } });
  await waitFor(() => expect(router.state.location.search).toBe('?q=cargo&filtro=bajo'));
  await act(() => router.navigate(-1));
  expect(router.state.location.search).toBe('?pagina=2');
  expect(rows()).toHaveLength(11);
});

it('opens a product in its own address, keeps the list and moves the focus with back and forward', async () => {
  const { router } = open('/productos?q=cami');
  const row = await screen.findByRole('link', { name: /Camiseta/ });
  fireEvent.click(row);
  const heading = await screen.findByRole('heading', { name: 'Camiseta, talla M' });
  expect(router.state.location.pathname + router.state.location.search).toBe('/productos/8?q=cami');
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(row.getAttribute('aria-current')).toBe('true');
  expect(document.title).toBe('Camiseta, talla M | DistriBonilla');
  expect(screen.getByRole('link', { name: 'Volver a productos' }).getAttribute('href')).toBe('/productos?q=cami');

  await act(() => router.navigate(-1));
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(search().value).toBe('cami');
  expect(document.title).toBe('Productos | DistriBonilla');
  await act(() => router.navigate(1));
  await screen.findByRole('heading', { name: 'Camiseta, talla M' });
  expect(mocks.getProducts).toHaveBeenCalledTimes(1);
});

it('restores the text of the search when going back', async () => {
  const { router } = open('/productos?q=cami');
  await screen.findByText('Camiseta, talla M');
  await act(() => router.navigate('/productos'));
  await waitFor(() => expect(search().value).toBe(''));
  await act(() => router.navigate(-1));
  await waitFor(() => expect(search().value).toBe('cami'));
});

it.each(['/productos/77', '/productos/abc', '/productos/8.0'])('says that %s does not exist', async (path) => {
  open(path);
  expect(await screen.findByText('Este producto no existe.')).toBeTruthy();
});

it('explains why an inactive product or one without stock cannot be moved', async () => {
  const { router } = open('/productos/11');
  const disabled = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name }).disabled;
  await screen.findByText('Está inactivo: no se pueden registrar entradas ni salidas.');
  expect([disabled('Registrar entrada'), disabled('Registrar salida')]).toEqual([true, true]);
  await act(() => router.navigate('/productos/10'));
  await screen.findByText('No quedan unidades para registrar una salida.');
  expect([disabled('Registrar entrada'), disabled('Registrar salida')]).toEqual([false, true]);
});

it.each([
  [{}, 'Disponible. Mínimo 2.'],
  [{ stock_actual: 3, stock_minimo: 10, stock_bajo: true }, 'Stock bajo. Mínimo 10, faltan 7.'],
  [{ stock_actual: 1, stock_minimo: 2, stock_bajo: true }, 'Stock bajo. Mínimo 2, falta 1.'],
  [{ stock_actual: 2, stock_minimo: 2, stock_bajo: true }, 'Stock bajo. Llegó al mínimo de 2.'],
  [{ stock_actual: 0, stock_minimo: 0, stock_bajo: true }, 'Agotado.'],
  [{ activo: false }, 'Inactivo.'],
])('describes the stock %j', async (change, text) => {
  mocks.getProducts.mockResolvedValue([{ ...product, ...change }]);
  open('/productos/8');
  expect(await screen.findByText(text)).toBeTruthy();
});

it('shows the last movements with the time of Ecuador and who made them', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T03:00:00Z') });
  mocks.getRecentMovements.mockResolvedValue([
    movement,
    // Yesterday in Ecuador, although in UTC it is the same day as the first one.
    { ...movement, id: 2, tipo: 'entrada', cantidad: 5, motivo: 'Compra', fecha: '2026-12-24T04:59:00Z', usuario_nombre: null },
    { ...movement, id: 3, fecha: '2026-12-21T14:05:00Z' },
    { ...movement, id: 4, fecha: '2025-12-21T14:05:00Z' },
  ]);
  open('/productos/8');
  const list = await screen.findByRole('list', { name: 'Últimos movimientos' });
  expect(within(list).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    '−4Salida: dañoLuis InventadoHoy, 10:42',
    '+5Entrada: CompraAyer, 23:59',
    '−4Salida: dañoLuis Inventado21 dic, 09:05',
    '−4Salida: dañoLuis Inventado21 dic 2025, 09:05',
  ]);
  expect(screen.getByRole('link', { name: 'Ver todo el historial' }).getAttribute('href')).toBe('/productos/8/kardex');
});

it('never mixes the movements of two products chosen quickly', async () => {
  const slow = Promise.withResolvers<unknown[]>();
  mocks.getRecentMovements.mockImplementation((_: unknown, id: number) => id === 8
    ? slow.promise : Promise.resolve([{ ...movement, producto_id: 9, motivo: 'merma' }]));
  const { router } = open('/productos/8');
  await waitFor(() => expect(mocks.getRecentMovements).toHaveBeenCalledTimes(1));
  await act(() => router.navigate('/productos/9'));
  await screen.findByText('Salida: merma');
  expect(mocks.getRecentMovements.mock.calls[0][0].signal.aborted).toBe(true);
  await act(async () => slow.resolve([movement]));
  expect(screen.queryByText('Salida: daño')).toBeNull();
  expect(screen.getByText('Salida: merma')).toBeTruthy();
});

it('keeps the product usable when its movements fail, and retries only them', async () => {
  mocks.getRecentMovements.mockRejectedValueOnce(new Error('synthetic'));
  open('/productos/8');
  expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar los últimos movimientos.');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Registrar entrada' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByText('Todavía no tiene movimientos.');
  expect(mocks.getProducts).toHaveBeenCalledTimes(1);
});

it('offers to create the first product', async () => {
  mocks.getProducts.mockResolvedValue([]);
  open('/productos');
  await screen.findByText('Todavía no hay productos.');
  expect(screen.getAllByRole('link', { name: 'Nuevo producto' })[0].getAttribute('href')).toBe('/productos/nuevo');
});

async function write(notes = 'A medias') {
  fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }));
  fireEvent.change(screen.getByLabelText('Notas (opcional)'), { target: { value: notes } });
}

it('asks before discarding what was written when another product is chosen', async () => {
  const { router } = open('/productos/8');
  await write();
  fireEvent.click(screen.getByRole('link', { name: /Pantalón/ }));
  const dialog = await screen.findByRole('dialog', { name: '¿Descartar lo que escribiste?' });
  expect(router.state.location.pathname).toBe('/productos/8');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByLabelText<HTMLTextAreaElement>('Notas (opcional)').value).toBe('A medias');

  fireEvent.click(screen.getByRole('link', { name: /Pantalón/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
  await screen.findByRole('heading', { name: 'Pantalón cargo, talla 32' });
  await act(() => router.navigate('/productos/8'));
  expect(await screen.findByRole('button', { name: 'Registrar entrada' })).toBeTruthy();
});

it('goes back only once after discarding', async () => {
  const { router } = open('/home');
  await act(() => router.navigate('/productos'));
  fireEvent.click(await screen.findByRole('link', { name: /Camiseta/ }));
  await write();
  await act(() => router.navigate(-1));
  fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
  await act(async () => {});
  expect(router.state.location.pathname).toBe('/productos');
  await waitFor(() => expect(document.activeElement?.id).toBe('producto-8'));
});

it('does not ask for an empty form, a search or a new sign-in', async () => {
  const { router } = open('/productos/8');
  fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }));
  fireEvent.click(screen.getByRole('link', { name: /Pantalón/ }));
  await screen.findByRole('heading', { name: 'Pantalón cargo, talla 32' });

  await write();
  fireEvent.change(search(), { target: { value: 'camis' } });
  await waitFor(() => expect(router.state.location.search).toBe('?q=camis'));
  // The session ended: the page leaves without asking and what was written waits in memory.
  await act(() => router.navigate('/login'));
  await screen.findByText('Otra página');
  await act(() => router.navigate('/productos/9'));
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Notas (opcional)')).value).toBe('A medias');
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it('waits for a movement that is being saved and then goes to the chosen product', async () => {
  const sending = Promise.withResolvers<string>();
  mocks.registerInventoryEntry.mockReturnValueOnce(sending.promise);
  open('/productos/8');
  await write();
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Compra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar entrada' }));
  fireEvent.click(screen.getByRole('link', { name: /Pantalón/ }));
  await screen.findByRole('dialog', { name: 'Se está guardando el movimiento' });
  await act(async () => sending.resolve('confirmed'));
  await screen.findByRole('heading', { name: 'Pantalón cargo, talla 32' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows an unconfirmed movement on any page, with its product, and confirms it from there', async () => {
  mocks.registerInventoryEntry.mockResolvedValueOnce('uncertain');
  const { router } = open('/productos/8');
  await write('');
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Compra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar entrada' }));
  await screen.findByRole('region', { name: 'Movimiento pendiente' });
  await act(() => router.navigate('/home'));
  await screen.findByText('Otra página');
  const notice = screen.getByRole('region', { name: 'Movimiento pendiente' });
  expect(notice.textContent).toContain('Movimiento sin confirmar: entrada de 1 unidad de Camiseta, talla M (PRD-00008).');
  expect(within(notice).getByRole('link', { name: 'Ver historial' }).getAttribute('href')).toBe('/productos/8/kardex');
  fireEvent.click(within(notice).getByRole('button', { name: 'Reintentar movimiento' }));
  expect(await screen.findByText('Entrada guardada: 1 unidad de Camiseta, talla M.')).toBeTruthy();
  const [first, second] = mocks.registerInventoryEntry.mock.calls;
  expect(second[1].key).toBe(first[1].key);
  await act(() => router.navigate('/productos'));
  expect(screen.queryByText(/Entrada guardada/)).toBeNull();
});
