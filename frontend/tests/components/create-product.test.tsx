import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import CreateProduct from '../../src/pages/CreateProduct';
import { openWorkspace, product } from './workspace';

const mocks = vi.hoisted(() => ({ createProduct: vi.fn(), getCategories: vi.fn(), getMe: vi.fn(), getProducts: vi.fn(), getRecentMovements: vi.fn() }));
vi.mock('../../src/services/productService', () => mocks);

let actor = 0;
beforeEach(() => {
  actor++;
  vi.resetAllMocks();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(id = 'creator-' + actor) {
  const user = { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
  const router = createMemoryRouter([
    { path: '/productos/nuevo', element: <CreateProduct /> },
    { path: '*', element: <h1>Otra página</h1> },
  ], { initialEntries: ['/productos/nuevo'] });
  const view = render(
    <AuthContext.Provider value={{
      user, session: { user, access_token: 'fixture-access', refresh_token: '', token_type: 'bearer', expires_in: 900 },
      loading: false, configurationError: null,
      login: async () => ({ error: null }), logout: async () => ({ error: null }),
    }}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  );
  return { router, unmount: view.unmount };
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const write = (values: Record<string, string>) =>
  Object.entries(values).forEach(([name, value]) => fireEvent.change(field(name), { target: { value } }));
const submit = (name = 'Crear producto') => fireEvent.click(screen.getByRole('button', { name }));
const answer = (status: number, detail?: unknown) =>
  Object.assign(new AxiosError('PRIVATE_FIXTURE'), { response: { status, data: { detail } } as AxiosResponse });
const keys = () => mocks.createProduct.mock.calls.map(([, key]) => key);

it('shows field-level validation, goes to the first error and does not submit invalid values', () => {
  open();
  submit();
  expect(screen.getByText('Ingresa el nombre del producto.')).toBeTruthy();
  expect(screen.getByText('Ingresa el precio unitario.')).toBeTruthy();
  expect(field('Nombre').getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(field('Nombre'));
  write({ Nombre: 'X' });
  expect(screen.getByText('Usa al menos 2 caracteres.')).toBeTruthy();
  expect(mocks.createProduct).not.toHaveBeenCalled();
});

it('uses zero when stock fields are left empty', async () => {
  mocks.createProduct.mockResolvedValue({ id: 8 });
  open();
  write({ Nombre: 'Producto sin stock', Precio: '10' });
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledWith(
    expect.objectContaining({ stock_actual: 0, stock_minimo: 0 }), expect.any(String), 'creator-' + actor));
});

it('rejects negative and fractional stock values', () => {
  open();
  write({ Nombre: 'Camiseta básica', Precio: '25.50', 'Stock inicial': '-1', 'Stock mínimo': '1.5' });
  submit();
  expect(screen.getAllByText('Usa un número entero igual o mayor que cero.')).toHaveLength(2);
  expect(mocks.createProduct).not.toHaveBeenCalled();
});

it.each([
  ['0', 'El precio debe ser mayor que cero.'],
  ['-5', 'Escribe el precio como 9.50, sin símbolos.'],
  ['$5', 'Escribe el precio como 9.50, sin símbolos.'],
  // Three digits after the comma would be thousands: better ask than guess.
  ['1,234', 'Escribe el precio como 9.50, sin símbolos.'],
  ['1000000000', 'El precio excede el límite permitido.'],
])('rejects the price "%s"', (price, message) => {
  open();
  write({ Nombre: 'Camiseta', Precio: price });
  submit();
  expect(screen.getByRole('alert').textContent).toBe(message);
  expect(document.activeElement).toBe(field('Precio'));
  expect(mocks.createProduct).not.toHaveBeenCalled();
});

it('submits a normalized product using essential and optional fields', async () => {
  mocks.createProduct.mockResolvedValue({ id: 8 });
  open();
  write({ Nombre: '  Camiseta básica  ', Precio: '25,5', 'Stock inicial': '12', 'Stock mínimo': '3',
    'Descripción (opcional)': '  Algodón suave  ', 'Talla (opcional)': ' M ' });
  fireEvent.click(field('Aplica IVA'));
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledWith({
    nombre: 'Camiseta básica',
    descripcion: 'Algodón suave',
    precio_unitario: 25.5,
    talla: 'M',
    stock_actual: 12,
    stock_minimo: 3,
    aplica_iva: false,
  }, expect.any(String), 'creator-' + actor));
});

it('opens the new product and starts the next one empty, with another key', async () => {
  mocks.createProduct.mockResolvedValue({ id: 8 });
  const { router } = open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  await screen.findByText('Otra página');
  expect(router.state.location.pathname).toBe('/productos/8');
  await act(() => router.navigate('/productos/nuevo'));
  expect(field('Nombre').value).toBe('');
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledTimes(2));
  expect(keys()[0]).not.toBe(keys()[1]);
});

it('says in the panel that the product was created', async () => {
  mocks.getProducts.mockResolvedValue([product]);
  mocks.getRecentMovements.mockResolvedValue([]);
  const { router } = openWorkspace('/home', 'creator-' + actor);
  await act(() => router.navigate('/productos/8', { state: { created: 8 } }));
  const heading = await screen.findByRole('heading', { name: 'Camiseta, talla M' });
  expect(screen.getByText('Producto creado con el código PRD-00008.').getAttribute('role')).toBe('status');
  // The focus goes to the name, which is read with the notice.
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(document.getElementById(heading.getAttribute('aria-describedby')!)?.textContent).toContain('Producto creado');
});

it('sends one request for a double click', async () => {
  const saving = Promise.withResolvers<{ id: number }>();
  mocks.createProduct.mockReturnValue(saving.promise);
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  const form = screen.getByRole('button', { name: 'Crear producto' }).closest('form')!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(mocks.createProduct).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Guardando…' }).disabled).toBe(true);
  await act(async () => saving.resolve({ id: 8 }));
});

it.each([
  ['a lost answer', () => new AxiosError('Network Error', 'ERR_NETWORK')],
  ['a gateway error', () => answer(502)],
  ['a server error', () => answer(500, 'PRIVATE_FIXTURE')],
])('keeps what was written after %s and retries with the same key only when asked', async (_, failure) => {
  mocks.createProduct.mockRejectedValueOnce(failure()).mockResolvedValueOnce({ id: 8 });
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('El servidor no respondió y no sabemos si se creó. Puedes reintentar: no se creará dos veces.');
  await waitFor(() => expect(document.activeElement).toBe(alert));
  expect(field('Nombre').value).toBe('Camiseta');
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  await act(async () => {});
  expect(mocks.createProduct).toHaveBeenCalledTimes(1);
  submit('Reintentar');
  await screen.findByText('Otra página');
  const [first, second] = mocks.createProduct.mock.calls;
  expect(second).toEqual(first);
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(true);
});

it('keeps the draft and its key for the same person after signing in again, never for another', async () => {
  mocks.createProduct.mockRejectedValueOnce(answer(401)).mockResolvedValueOnce({ id: 8 });
  const first = open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se guardó: tu sesión terminó o no tiene permiso. Vuelve a iniciar sesión, lo que escribiste seguirá aquí.');
  first.unmount();
  const other = open('other-creator');
  expect(field('Nombre').value).toBe('');
  other.unmount();
  open();
  expect(field('Nombre').value).toBe('Camiseta');
  submit();
  await screen.findByText('Otra página');
  expect(keys()[1]).toBe(keys()[0]);
});

it('sends nothing for the person who wrote it when the session is already of another one', async () => {
  const other = () => new AxiosError('Inventory session unavailable', 'ERR_INVENTORY_SESSION');
  mocks.createProduct.mockRejectedValueOnce(other()).mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))
    .mockRejectedValueOnce(other());
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se envió: tu sesión terminó o en este navegador entró otra persona. Vuelve a iniciar sesión con tu cuenta, lo que escribiste seguirá aquí.');
  expect(field('Nombre').value).toBe('Camiseta');
  // Nothing was sent, so there is nothing to confirm.
  submit('Crear producto');
  await screen.findByRole('button', { name: 'Reintentar' });
  submit('Reintentar');
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(
    'No se envió: tu sesión terminó o en este navegador entró otra persona. Todavía no sabemos si el primer envío creó el producto. Vuelve a iniciar sesión con tu cuenta y presiona Reintentar: no se creará dos veces.'));
  expect(new Set(keys()).size).toBe(1);
});

it('shows the rejection of the server in its field', async () => {
  mocks.createProduct.mockRejectedValue(answer(422, [
    { type: 'string_too_long', loc: ['body', 'talla'], msg: 'PRIVATE_FIXTURE' },
    { type: 'less_than_equal', loc: ['body', 'stock_minimo'], msg: 'PRIVATE_FIXTURE' },
  ]));
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  expect(await screen.findByText('Usa una talla de hasta 10 caracteres.')).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(field('Talla (opcional)')));
  expect(field('Stock mínimo').getAttribute('aria-invalid')).toBe('true');
  expect(document.body.textContent).not.toContain('PRIVATE_FIXTURE');
  // It belongs to the value that was sent.
  write({ 'Talla (opcional)': 'M' });
  expect(field('Talla (opcional)').getAttribute('aria-invalid')).toBe('false');
  expect(field('Stock mínimo').getAttribute('aria-invalid')).toBe('true');
});

const categories = [{ id: 3, nombre: 'Escolar' }, { id: 1, nombre: 'Industrial' }];
const categoryField = () => screen.findByLabelText<HTMLSelectElement>('Categoría (opcional)');
const choose = async (value: string) => fireEvent.change(await categoryField(), { target: { value } });

it('offers the categories, without one at first, and sends the chosen one', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.createProduct.mockResolvedValue({ id: 8 });
  const { router } = open();
  expect([...(await categoryField()).options].map(({ text }) => text)).toEqual(['Sin categoría', 'Escolar', 'Industrial']);
  expect((await categoryField()).value).toBe('');
  write({ Nombre: 'Camiseta', Precio: '20' });
  await choose('3');
  submit();
  await screen.findByText('Otra página');
  await act(() => router.navigate('/productos/nuevo'));
  write({ Nombre: 'Gorra', Precio: '5' });
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledTimes(2));
  expect(mocks.createProduct.mock.calls.map(([sent]) => sent.categoria_id)).toEqual([3, null]);
});

it.each([
  ['is empty', async () => []],
  ['fails', async () => { throw answer(500); }],
])('creates as before when the list of categories %s', async (_, read) => {
  mocks.getCategories.mockImplementation(read);
  mocks.createProduct.mockResolvedValue({ id: 8 });
  open();
  await act(async () => {});
  expect(mocks.getCategories).toHaveBeenCalled();
  expect(screen.queryByText(/categor/i)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  await screen.findByText('Otra página');
  expect(mocks.createProduct.mock.calls[0][0]).not.toHaveProperty('categoria_id');
});

it('keeps the category after a lost answer and only for who chose it, also if the list fails later', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.createProduct.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK')).mockResolvedValueOnce({ id: 8 });
  const first = open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  await choose('3');
  submit();
  await screen.findByRole('button', { name: 'Reintentar' });
  first.unmount();
  const other = open('other-' + actor);
  expect((await categoryField()).value).toBe('');
  other.unmount();

  mocks.getCategories.mockRejectedValue(answer(500));
  open();
  await act(async () => {});
  expect((await categoryField()).value).toBe('3');
  submit('Reintentar');
  await screen.findByText('Otra página');
  const [sent, again] = mocks.createProduct.mock.calls;
  expect(again).toEqual(sent);
});

it('explains in its field that the category no longer exists and keeps what was written', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.createProduct.mockRejectedValue(answer(422, [{ type: 'value_error', loc: ['body', 'categoria_id'], msg: 'PRIVATE_FIXTURE' }]));
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  await choose('3');
  submit();
  const message = 'Esta categoría ya no existe. Elige otra o déjalo sin categoría.';
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  await waitFor(async () => expect(document.activeElement).toBe(await categoryField()));
  expect((await categoryField()).getAttribute('aria-invalid')).toBe('true');
  expect([field('Nombre').value, field('Precio').value]).toEqual(['Camiseta', '20']);
  await choose('');
  expect(screen.queryByText(message)).toBeNull();
});

it.each([
  [409, 'Ya existe un producto con ese código', 'No se guardó: el código que tocaba ya estaba en uso. Presiona Crear producto otra vez y se usará el siguiente.', true],
  [409, 'La clave de idempotencia ya fue utilizada con otro contenido', 'El producto ya se había creado con los datos del primer envío. Búscalo en la lista antes de crear otro.', false],
  [422, 'La categoría no existe', 'No se pudo crear el producto. Revisa los datos e inténtalo de nuevo.', true],
  [503, undefined, 'El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos.', true],
])('explains a %i "%s"', async (status, detail, message, sameKey) => {
  mocks.createProduct.mockRejectedValue(answer(status, detail));
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledTimes(2));
  expect(keys()[0] === keys()[1]).toBe(sameKey);
});

it('does not reuse a key that the server may have forgotten', async () => {
  mocks.createProduct.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  await screen.findByRole('button', { name: 'Reintentar' });
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 24 * 60 * 60_000);
  submit('Reintentar');
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Pasó más de un día desde el primer envío. Mira en la lista si el producto ya existe antes de crearlo otra vez.');
  expect(mocks.createProduct).toHaveBeenCalledTimes(1);
  submit();
  await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledTimes(2));
  expect(keys()[1]).not.toBe(keys()[0]);
});

it('forgets the draft with Cancelar', async () => {
  const { router } = open();
  write({ Nombre: 'Camiseta' });
  fireEvent.click(screen.getByRole('link', { name: 'Cancelar' }));
  await screen.findByText('Otra página');
  await act(() => router.navigate('/productos/nuevo'));
  expect(field('Nombre').value).toBe('');
});

const lost = () => new AxiosError('Network Error', 'ERR_NETWORK');
const cancel = () => fireEvent.click(screen.getByRole('link', { name: 'Cancelar' }));
async function loseTheAnswer() {
  mocks.createProduct.mockRejectedValueOnce(lost());
  const page = open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  await screen.findByRole('button', { name: 'Reintentar' });
  return page;
}

it('asks before forgetting a product that may already exist, and keeps its key when the person stays', async () => {
  const { router } = await loseTheAnswer();
  cancel();
  const dialog = screen.getByRole('dialog', { name: 'Quizá este producto ya se creó' });
  expect(dialog.textContent).toContain('podrías tener dos iguales');
  expect(router.state.location.pathname).toBe('/productos/nuevo');
  fireEvent.click(screen.getByRole('button', { name: 'Seguir aquí' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(field('Nombre').value).toBe('Camiseta');

  mocks.createProduct.mockResolvedValueOnce({ id: 8 });
  submit('Reintentar');
  await screen.findByText('Otra página');
  expect(keys()[1]).toBe(keys()[0]);
});

it('forgets it and goes to the list only when the person says so', async () => {
  const { router } = await loseTheAnswer();
  cancel();
  fireEvent.click(screen.getByRole('button', { name: 'Descartar e ir a la lista' }));
  await screen.findByText('Otra página');
  expect(router.state.location.pathname).toBe('/productos');
  await act(() => router.navigate('/productos/nuevo'));
  expect(field('Nombre').value).toBe('');
  expect(screen.getByRole('button', { name: 'Crear producto' })).toBeTruthy();
});

it('does not let go of a product that is still being sent', async () => {
  const saving = Promise.withResolvers<{ id: number }>();
  mocks.createProduct.mockReturnValueOnce(saving.promise);
  const { router } = open();
  write({ Nombre: 'Camiseta', Precio: '20' });
  submit();
  cancel();
  expect(screen.getByRole('dialog', { name: 'Se está guardando el producto' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Descartar e ir a la lista' })).toBeNull();
  // Leaving by another way and coming back does not lose the key either.
  await act(() => router.navigate('/productos'));
  await act(() => router.navigate('/productos/nuevo'));
  cancel();
  expect(screen.getByRole('dialog', { name: 'Quizá este producto ya se creó' })).toBeTruthy();
  await act(async () => saving.reject(lost()));
  expect(screen.getByRole('button', { name: 'Descartar e ir a la lista' })).toBeTruthy();
});

it.each([
  [401, undefined, 'Tu sesión terminó o no tiene permiso, y todavía no sabemos si el primer envío creó el producto. Vuelve a iniciar sesión y presiona Reintentar: no se creará dos veces.'],
  [403, undefined, 'Tu sesión terminó o no tiene permiso, y todavía no sabemos si el primer envío creó el producto. Vuelve a iniciar sesión y presiona Reintentar: no se creará dos veces.'],
  [503, undefined, 'El servicio no está disponible en este momento, y todavía no sabemos si el primer envío creó el producto. Reintenta en unos minutos: no se creará dos veces.'],
  // The server checks the values before looking for the first request.
  [422, [{ loc: ['body', 'nombre'] }], 'Usa un nombre de hasta 150 caracteres.'],
])('still remembers that the first request is unconfirmed after a %i', async (status, detail, message) => {
  const { unmount } = await loseTheAnswer();
  mocks.createProduct.mockRejectedValueOnce(answer(status, detail));
  submit('Reintentar');
  expect(await screen.findByText(message)).toBeTruthy();
  cancel();
  expect(screen.getByRole('dialog', { name: 'Quizá este producto ya se creó' })).toBeTruthy();
  // Also after signing in again.
  unmount();
  open();
  cancel();
  fireEvent.click(screen.getByRole('button', { name: 'Seguir aquí' }));
  mocks.createProduct.mockResolvedValueOnce({ id: 8 });
  submit('Reintentar');
  await screen.findByText('Otra página');
  expect(new Set(keys()).size).toBe(1);
});

it.each([
  ['the server rejects the first request', answer(503), 0],
  ['the server confirms that it did not create it', answer(409, 'Ya existe un producto con ese código'), 1],
])('does not ask when %s', async (_, failure, lostBefore) => {
  if (lostBefore) await loseTheAnswer();
  else {
    open();
    write({ Nombre: 'Camiseta', Precio: '20' });
  }
  mocks.createProduct.mockRejectedValueOnce(failure);
  submit(lostBefore ? 'Reintentar' : 'Crear producto');
  await screen.findByRole('button', { name: 'Crear producto' });
  cancel();
  await screen.findByText('Otra página');
});
