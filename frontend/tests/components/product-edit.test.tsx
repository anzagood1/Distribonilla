import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startInventoryMovement } from '../../src/services/inventoryMovementIntent';
import { SESSION_CHANGED } from '../../src/services/serverWake';
import { openWorkspace, product } from './workspace';

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(), getCategories: vi.fn(), getRecentMovements: vi.fn(), getMe: vi.fn(), updateProduct: vi.fn(), registerInventoryEntry: vi.fn(),
}));
vi.mock('../../src/services/productService', () => mocks);

const shirt = { ...product, descripcion: 'Algodón' };
const other = { ...product, id: 9, codigo: 'PRD-00009', nombre: 'Mandil', talla: null };
const seen = {
  nombre: 'Camiseta', talla: 'M', descripcion: 'Algodón', precio_unitario: 20, stock_minimo: 2, aplica_iva: true, activo: true,
};
const answer = (status: number, data: unknown = {}) =>
  Object.assign(new AxiosError('PRIVATE_FIXTURE'), { response: { status, data } as AxiosResponse });

let actor = 0;
const person = () => 'editor-' + actor;
const open = (path = '/productos/8') => openWorkspace(path, person());
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const write = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const save = () => fireEvent.click(button('Guardar cambios'));
async function edit() {
  const page = open();
  fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
  return page;
}

beforeEach(() => {
  actor++;
  vi.resetAllMocks();
  mocks.getProducts.mockResolvedValue([shirt, other]);
  mocks.getRecentMovements.mockResolvedValue([]);
  mocks.getMe.mockResolvedValue({ nombre: 'Rosa', rol: 'Administrador' });
  // The API answers with the whole product.
  mocks.updateProduct.mockImplementation(async (id: number, change: object) => {
    const saved = { ...(id === 8 ? shirt : other), ...change, esperado: undefined };
    mocks.getProducts.mockResolvedValue(id === 8 ? [saved, other] : [shirt, saved]);
    return saved;
  });
});
afterEach(cleanup);

it.each([
  ['an employee', async () => ({ nombre: 'Luis', rol: 'Empleado' })],
  ['somebody without a role', async () => ({ nombre: 'Luis', rol: null })],
  ['a role that could not be read', async () => { throw answer(500); }],
  ['a server without that address', async () => { throw answer(404); }],
])('hides Editar for %s and nothing else changes', async (_, me) => {
  mocks.getMe.mockImplementation(me);
  open();
  await screen.findByText('Todavía no tiene movimientos.');
  await act(async () => {});
  expect(mocks.getMe).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /editar|desactivar/i })).toBeNull();
  expect(button('Registrar entrada').disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the data of the product, with the code as text and without the stock', async () => {
  await edit();
  expect(['Nombre', 'Talla (opcional)', 'Descripción (opcional)', 'Precio', 'Stock mínimo'].map((name) => field(name).value))
    .toEqual(['Camiseta', 'M', 'Algodón', '20.00', '2']);
  expect(field('Aplica IVA').checked).toBe(true);
  expect(document.activeElement).toBe(field('Nombre'));
  const panel = screen.getByRole('region', { name: 'Producto elegido' });
  expect(panel.textContent).toContain('PRD-00008');
  expect(panel.textContent).toContain('El código no se puede cambiar. El stock cambia con las entradas y salidas.');
  expect(screen.queryByLabelText(/código|stock inicial/i, { selector: '.product-panel *' })).toBeNull();
  expect(panel.textContent).not.toContain('en bodega');
});

it('sends only what changed, with what was on screen, and shows the result', async () => {
  await edit();
  write('Precio', '24,5');
  write('Talla (opcional)', ' l ');
  // Written again the same.
  write('Stock mínimo', '02');
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls).toEqual([
    [8, { precio_unitario: 24.5, talla: 'L', esperado: seen }, person()],
  ]);
  expect(screen.getByRole('heading', { name: 'Camiseta, talla L' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /Camiseta, talla L/ }).textContent).toContain('$24.50');
  await waitFor(() => expect(document.activeElement).toBe(button('Editar')));
});

it('empties the optional fields', async () => {
  await edit();
  write('Talla (opcional)', '');
  write('Descripción (opcional)', '  ');
  write('Stock mínimo', '');
  fireEvent.click(field('Aplica IVA'));
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[0][1])
    .toEqual({ talla: null, descripcion: null, stock_minimo: 0, aplica_iva: false, esperado: seen });
});

it('closes without sending when nothing changed', async () => {
  await edit();
  write('Precio', '20');
  save();
  expect(await screen.findByText('No había cambios que guardar.')).toBeTruthy();
  expect(mocks.updateProduct).not.toHaveBeenCalled();
});

it('validates what was changed and leaves alone an old value that was not', async () => {
  mocks.getProducts.mockResolvedValue([{ ...shirt, nombre: 'X' }]);
  await edit();
  write('Precio', '0');
  save();
  expect(await screen.findByText('El precio debe ser mayor que cero.')).toBeTruthy();
  expect(screen.queryByText('Usa al menos 2 caracteres.')).toBeNull();
  expect(document.activeElement).toBe(field('Precio'));
  expect(mocks.updateProduct).not.toHaveBeenCalled();
  write('Precio', '5');
  save();
  await waitFor(() => expect(mocks.updateProduct).toHaveBeenCalledTimes(1));
});

it('sends once although the button is pressed twice, and nobody leaves while it is being saved', async () => {
  const sending = Promise.withResolvers<unknown>();
  mocks.updateProduct.mockReturnValue(sending.promise);
  await edit();
  write('Nombre', 'Camisa');
  fireEvent.submit(field('Nombre').form!);
  fireEvent.submit(field('Nombre').form!);
  expect(button('Guardando…').disabled).toBe(true);
  fireEvent.click(screen.getByRole('link', { name: /Mandil/ }));
  await screen.findByRole('dialog', { name: 'Se están guardando los cambios' });
  expect(screen.queryByRole('button', { name: 'Descartar' })).toBeNull();
  await act(async () => sending.resolve({ ...shirt, nombre: 'Camisa' }));
  await screen.findByRole('heading', { name: 'Mandil' });
  expect(mocks.updateProduct).toHaveBeenCalledTimes(1);
});

it('shows what another person changed, keeps what was written and saves over what was seen', async () => {
  const current = { ...shirt, nombre: 'Camiseta polo', precio_unitario: 30, stock_minimo: 6, stock_actual: 1 };
  mocks.updateProduct.mockRejectedValueOnce(answer(409, { detail: 'Otra persona cambió este producto', actual: current }));
  await edit();
  write('Precio', '25');
  save();
  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('No se guardó: este producto cambió mientras lo editabas.');
  expect(within(notice).getAllByRole('listitem').map((row) => row.textContent))
    .toEqual(['Nombre: Camiseta polo', 'Precio: $30.00', 'Stock mínimo: 6']);
  expect(document.activeElement).toBe(notice);
  // What was written stays, the rest is up to date.
  expect(['Nombre', 'Precio', 'Stock mínimo'].map((name) => field(name).value)).toEqual(['Camiseta polo', '25', '6']);
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[1][1])
    .toEqual({ precio_unitario: 25, esperado: { ...seen, nombre: 'Camiseta polo', precio_unitario: 30, stock_minimo: 6 } });
});

it.each([
  [answer(401), 'No se guardó: tu sesión terminó. Vuelve a iniciar sesión, lo que escribiste seguirá aquí.'],
  [new AxiosError('PRIVATE_FIXTURE', SESSION_CHANGED), 'No se guardó: tu sesión terminó o en este navegador entró otra persona. Vuelve a iniciar sesión con tu cuenta, lo que escribiste seguirá aquí.'],
  [answer(403), 'No se guardó: solo un administrador puede hacer este cambio.'],
  [answer(404), 'No se guardó: este producto ya no existe.'],
  [answer(409, { detail: 'x' }), 'No se guardó. Revisa los datos e inténtalo de nuevo.'],
  [answer(422, { detail: [{ loc: ['body', 'esperado', 'talla'] }] }), 'No se guardó. Revisa los datos e inténtalo de nuevo.'],
  [answer(503), 'El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos.'],
  [new AxiosError('PRIVATE_FIXTURE', 'ECONNABORTED'), 'El servidor no respondió y no sabemos si se guardó. Puedes intentarlo otra vez sin problema.'],
])('explains %s in the form without losing what was written', async (error, message) => {
  mocks.updateProduct.mockRejectedValue(error);
  await edit();
  write('Nombre', 'Camisa');
  save();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(message);
  expect(document.activeElement).toBe(alert);
  expect(field('Nombre').value).toBe('Camisa');
  expect(button('Guardar cambios').disabled).toBe(false);
});

it('marks the field that the server rejected', async () => {
  mocks.updateProduct.mockRejectedValue(answer(422, { detail: [{ loc: ['body', 'talla'] }] }));
  await edit();
  write('Talla (opcional)', 'XL');
  save();
  expect(await screen.findByText('Usa una talla de hasta 10 caracteres.')).toBeTruthy();
  expect(document.activeElement).toBe(field('Talla (opcional)'));
  write('Talla (opcional)', 'L');
  expect(screen.queryByText('Usa una talla de hasta 10 caracteres.')).toBeNull();
});

it('asks before discarding, from Cancelar and when leaving', async () => {
  const { router } = await edit();
  write('Nombre', 'Camisa');
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  fireEvent.click(button('Cancelar'));
  let dialog = await screen.findByRole('dialog', { name: '¿Descartar lo que escribiste?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
  expect(field('Nombre').value).toBe('Camisa');

  fireEvent.click(screen.getByRole('link', { name: /Mandil/ }));
  dialog = await screen.findByRole('dialog', { name: '¿Descartar lo que escribiste?' });
  expect(dialog.textContent).toContain('Los cambios del producto todavía no se guardaron.');
  expect(router.state.location.pathname).toBe('/productos/8');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));

  fireEvent.click(button('Cancelar'));
  fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
  await waitFor(() => expect(document.activeElement).toBe(button('Editar')));
  expect(screen.getByRole('heading', { name: 'Camiseta, talla M' })).toBeTruthy();
  expect(mocks.updateProduct).not.toHaveBeenCalled();
});

it('does not ask when nothing was written', async () => {
  await edit();
  fireEvent.click(button('Cancelar'));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('Editar'));
  fireEvent.click(screen.getByRole('link', { name: /Mandil/ }));
  await screen.findByRole('heading', { name: 'Mandil' });
});

it('reads the product again after discarding a change without an answer', async () => {
  mocks.updateProduct.mockRejectedValue(new AxiosError('PRIVATE_FIXTURE', 'ERR_NETWORK'));
  await edit();
  write('Nombre', 'Camisa');
  save();
  await screen.findByRole('alert');
  mocks.getProducts.mockResolvedValue([{ ...shirt, nombre: 'Camisa' }, other]);
  fireEvent.click(button('Cancelar'));
  fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
  expect(await screen.findByRole('heading', { name: 'Camisa, talla M' })).toBeTruthy();
});

it('keeps what was written through a new sign-in, only for that person', async () => {
  const { router, signIn } = await edit();
  write('Nombre', 'Camisa');
  await act(() => router.navigate('/login'));
  await screen.findByText('Otra página');
  signIn('somebody-else');
  await act(() => router.navigate('/productos/8'));
  await screen.findByRole('button', { name: 'Editar' });
  await act(() => router.navigate('/login'));
  signIn(person(), 2);
  await act(() => router.navigate('/productos/8'));
  await screen.findByLabelText('Nombre');
  expect(field('Nombre').value).toBe('Camisa');
});

it('says how many units are left before deactivating, and can activate it again', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Desactivar producto' }));
  let dialog = await screen.findByRole('dialog', { name: '¿Desactivar Camiseta, talla M?' });
  expect(dialog.textContent).toContain('Todavía quedan 8 unidades en bodega.');
  expect(dialog.textContent).toContain('Su historial se conserva');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(mocks.updateProduct).not.toHaveBeenCalled();

  fireEvent.click(button('Desactivar producto'));
  dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Desactivar' }));
  expect(await screen.findByText('Producto desactivado.')).toBeTruthy();
  expect(mocks.updateProduct).toHaveBeenLastCalledWith(8, { activo: false, esperado: { activo: true, stock_actual: 8 } }, person());
  expect(button('Registrar entrada').disabled).toBe(true);
  // The question took the focus and is gone.
  expect(document.activeElement).toBe(button('Reactivar producto'));

  fireEvent.click(button('Reactivar producto'));
  expect(await screen.findByText('Producto reactivado.')).toBeTruthy();
  expect(mocks.updateProduct).toHaveBeenLastCalledWith(8, { activo: true, esperado: { activo: false, stock_actual: 8 } }, person());
  expect(button('Registrar entrada').disabled).toBe(false);
});

it.each([[1, 'Todavía queda 1 unidad en bodega.'], [0, '']])('counts %s units in the question', async (stock_actual, text) => {
  mocks.getProducts.mockResolvedValue([{ ...shirt, stock_actual }]);
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Desactivar producto' }));
  const dialog = await screen.findByRole('dialog');
  if (text) expect(dialog.textContent).toContain(text);
  else expect(dialog.textContent).not.toContain('bodega');
});

it('does not deactivate over units that arrived meanwhile', async () => {
  mocks.updateProduct.mockRejectedValueOnce(answer(409, { actual: { ...shirt, stock_actual: 10 } }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Desactivar producto' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Desactivar' }));
  expect((await screen.findByRole('alert')).textContent).toBe('No se guardó: este producto cambió. Revisa cómo está ahora e inténtalo de nuevo.');
  expect(document.querySelector('.stock-number')!.textContent).toBe('10');
});

it('does not deactivate a product with an unconfirmed movement, but another one yes', async () => {
  mocks.registerInventoryEntry.mockResolvedValue('uncertain');
  await startInventoryMovement(person(), { name: 'Camiseta', code: 'PRD-00008' },
    { type: 'entrada', payload: { producto_id: 8, cantidad: 1, motivo: 'Compra' } });
  const { router } = open();
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Desactivar producto' })).disabled).toBe(true);
  expect(screen.getByText('Resuelve primero el movimiento pendiente.')).toBeTruthy();
  await act(() => router.navigate('/productos/9'));
  await screen.findByRole('heading', { name: 'Mandil' });
  expect(button('Desactivar producto').disabled).toBe(false);
});
