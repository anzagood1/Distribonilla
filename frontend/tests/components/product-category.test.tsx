import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

const categories = [{ id: 3, nombre: 'Escolar' }, { id: 1, nombre: 'Industrial' }, { id: 2, nombre: 'Médica' }];
const school = { ...shirt, categoria_id: 3 };
const category = () => screen.findByLabelText<HTMLSelectElement>('Categoría (opcional)');
const choose = async (value: string) => fireEvent.change(await category(), { target: { value } });
const panel = () => screen.getByRole('region', { name: 'Producto elegido' });

it('shows the category of the product, and nothing when it has none', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.getProducts.mockResolvedValue([school, other]);
  const { router } = open();
  expect(await screen.findByText('Categoría: Escolar')).toBeTruthy();
  await act(() => router.navigate('/productos/9'));
  await screen.findByRole('heading', { name: 'Mandil' });
  expect(panel().textContent).not.toMatch(/categor/i);
});

it('changes the category, with the one that was on screen, and removes it', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.getProducts.mockResolvedValue([school, other]);
  await edit();
  expect([...(await category()).options].map(({ text }) => text)).toEqual(['Sin categoría', 'Escolar', 'Industrial', 'Médica']);
  expect((await category()).value).toBe('3');
  await choose('2');
  save();
  expect(await screen.findByText('Categoría: Médica')).toBeTruthy();
  fireEvent.click(button('Editar'));
  await choose('');
  save();
  await screen.findByText('Cambios guardados.');
  expect(screen.queryByText(/^Categoría/)).toBeNull();
  expect(mocks.updateProduct.mock.calls.map(([, change]) => change)).toEqual([
    { categoria_id: 2, esperado: { ...seen, categoria_id: 3 } },
    { categoria_id: null, esperado: { ...seen, categoria_id: 2 } },
  ]);
});

it.each([
  ['is empty', async () => []],
  ['fails', async () => { throw answer(500); }],
])('edits as before when the list of categories %s, without touching the category', async (_, read) => {
  mocks.getCategories.mockImplementation(read);
  mocks.getProducts.mockResolvedValue([school, other]);
  await edit();
  await act(async () => {});
  expect(mocks.getCategories).toHaveBeenCalled();
  expect(panel().textContent).not.toMatch(/categor/i);
  write('Precio', '25');
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[0][1]).toEqual({ precio_unitario: 25, esperado: seen });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not say or send the category of another person when there is no list to name it', async () => {
  mocks.getCategories.mockResolvedValue([]);
  mocks.updateProduct.mockRejectedValueOnce(answer(409, { actual: { ...school, precio_unitario: 30 } }));
  await edit();
  write('Nombre', 'Camisa');
  save();
  const rows = within(await screen.findByRole('alert')).getAllByRole('listitem').map((row) => row.textContent);
  expect(rows).toEqual(['Precio: $30.00']);
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[1][1]).toEqual({ nombre: 'Camisa', esperado: { ...seen, precio_unitario: 30 } });
});

it('names the category that another person put, and keeps the chosen one', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.updateProduct.mockRejectedValueOnce(answer(409, { actual: { ...shirt, categoria_id: 1 } }));
  await edit();
  await choose('2');
  save();
  const notice = await screen.findByRole('alert');
  expect(within(notice).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Categoría: Industrial']);
  expect((await category()).value).toBe('2');
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[1][1]).toEqual({ categoria_id: 2, esperado: { ...seen, categoria_id: 1 } });
});

it('takes the category of another person when it was not touched, also to none', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.getProducts.mockResolvedValue([school, other]);
  mocks.updateProduct.mockRejectedValueOnce(answer(409, { actual: shirt }));
  await edit();
  write('Nombre', 'Camisa');
  save();
  expect(within(await screen.findByRole('alert')).getByRole('listitem').textContent).toBe('Categoría: ninguna');
  expect((await category()).value).toBe('');
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[1][1]).toEqual({ nombre: 'Camisa', esperado: { ...seen, categoria_id: null } });
});

it('explains in its field that the category no longer exists and keeps what was written', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.updateProduct.mockRejectedValue(answer(422, { detail: [{ loc: ['body', 'categoria_id'] }] }));
  await edit();
  write('Nombre', 'Camisa');
  await choose('2');
  save();
  expect((await screen.findByRole('alert')).textContent).toBe('Esta categoría ya no existe. Elige otra o déjalo sin categoría.');
  expect(document.activeElement).toBe(await category());
  expect([field('Nombre').value, (await category()).value]).toEqual(['Camisa', '2']);
  await choose('');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps a category that is newer than the list', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  mocks.getProducts.mockResolvedValue([{ ...shirt, categoria_id: 7 }, other]);
  await edit();
  expect((await category()).selectedOptions[0].text).toBe('Otra categoría');
  write('Precio', '25');
  save();
  await screen.findByText('Cambios guardados.');
  expect(mocks.updateProduct.mock.calls[0][1]).toEqual({ precio_unitario: 25, esperado: { ...seen, categoria_id: 7 } });
});

it('asks before discarding a category, and keeps it through a new sign-in although the list fails', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  const { router, signIn } = await edit();
  await choose('2');
  fireEvent.click(button('Cancelar'));
  const dialog = await screen.findByRole('dialog', { name: '¿Descartar lo que escribiste?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));

  await act(() => router.navigate('/login'));
  mocks.getCategories.mockRejectedValue(answer(500));
  signIn(person(), 2);
  await act(() => router.navigate('/productos/8'));
  await act(async () => {});
  expect((await category()).value).toBe('2');
});

it('sends nothing about a category that was chosen from a list that is now empty', async () => {
  mocks.getCategories.mockResolvedValue(categories);
  const { router, signIn } = await edit();
  await choose('2');
  await act(() => router.navigate('/login'));
  mocks.getCategories.mockResolvedValue([]);
  signIn(person(), 2);
  await act(() => router.navigate('/productos/8'));
  await waitFor(() => expect(screen.queryByText('Categoría (opcional)')).toBeNull());
  save();
  expect(await screen.findByText('No había cambios que guardar.')).toBeTruthy();
  expect(mocks.updateProduct).not.toHaveBeenCalled();
});
