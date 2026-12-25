import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import ProductKardex from '../../src/pages/ProductKardex';

const user = { id: 'fixture-authorized', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
const auth = {
  user, session: { user, access_token: 'fixture-access', refresh_token: 'fixture-refresh',
    token_type: 'bearer', expires_in: 3600 },
  loading: false, configurationError: null,
  login: async () => ({ error: null }), logout: async () => ({ error: null }),
};

const scope = expect.objectContaining({ actor: user.id, signal: expect.any(AbortSignal) });

const mocks = vi.hoisted(() => ({
  getProduct: vi.fn(),
  getProductMovements: vi.fn(),
}));

vi.mock('../../src/services/productService', () => mocks);

function page(id = '8') {
  return (
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={[`/productos/${id}/kardex`]}>
        <Routes><Route path="/productos/:productId/kardex" element={<ProductKardex />} /></Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

const product = {
  id: 8, codigo: 'PRD-00008', activo: true, stock_bajo: false, nombre: 'Camiseta', descripcion: null, categoria_id: null,
  precio_unitario: 20, talla: 'M', stock_actual: 5, stock_minimo: 2,
  aplica_iva: true,
};
const movement = {
  id: 1, producto_id: 8, tipo: 'salida', cantidad: 4, motivo: 'merma',
  notas: 'Prueba', fecha: '2026-11-22T12:00:00Z', usuario_id: 3, usuario_nombre: 'Luis Inventado',
  stock_anterior: 5, stock_resultante: 1,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T15:00:00Z') });
  vi.resetAllMocks();
  mocks.getProduct.mockResolvedValue(product);
  mocks.getProductMovements.mockResolvedValue([movement]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('loads a product movement with stock history and a link back', async () => {
  render(page());
  expect(await screen.findByText('Salida: merma')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Historial de Camiseta, talla M' })).toBeTruthy();
  expect(screen.getByText('Prueba')).toBeTruthy();
  expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '', '');
  expect(mocks.getProduct).toHaveBeenCalledWith(scope, 8);
  expect(screen.getByRole('link', { name: 'Volver al producto' }).getAttribute('href')).toBe('/productos/8');
  expect(screen.getByText('PRD-00008, 5 unidades en bodega, mínimo 2')).toBeTruthy();
  expect(within(screen.getByRole('table')).getAllByRole('row')[1].textContent).toBe(
    '−4Salida: mermaPruebaLuis Inventado5 → 122 nov, 07:00');
});

it('filters movements by date and clears the selected range', async () => {
  render(page());
  await screen.findByText('Salida: merma');
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-11-01' } });
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-22' } });
  await waitFor(() => expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '2026-11-01', '2026-11-22'));
  fireEvent.click(screen.getByRole('button', { name: /Limpiar/ }));
  await waitFor(() => expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '', ''));
});

it('rejects an inverted date range before requesting movements', async () => {
  render(page());
  await screen.findByText('Salida: merma');
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-01' } });
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(mocks.getProductMovements).not.toHaveBeenCalledWith(expect.anything(), 8, '2026-12-01', '2026-11-01');
});

it('shows an empty state when the product has no movements', async () => {
  mocks.getProductMovements.mockResolvedValue([]);
  render(page());
  expect(await screen.findByText('Sin movimientos registrados')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Historial de Camiseta, talla M' })).toBeTruthy();
});

it('reports a load failure and retries successfully', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mocks.getProductMovements.mockRejectedValueOnce(new Error('fixture'));
    render(page());
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Salida: merma')).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});

it('shows the newest movements first, 50 at a time', async () => {
  mocks.getProductMovements.mockResolvedValue(Array.from({ length: 120 }, (_, index) => ({
    ...movement, id: index + 1, motivo: 'motivo ' + (index + 1), notas: null, tipo: index % 3 ? 'entrada' : 'salida' })));
  render(page());
  await screen.findByText('Entrada: motivo 120');
  const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => /motivo \d+/.exec(row.textContent)![0]);
  expect(rows()).toHaveLength(50);
  expect(rows()[0]).toBe('motivo 120');
  expect(screen.getByText('120 movimientos: 80 entradas y 40 salidas')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar 50 más' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar 20 más' }));
  expect(rows()).toHaveLength(120);
  expect(rows().at(-1)).toBe('motivo 1');
  expect(screen.queryByRole('button', { name: /más$/ })).toBeNull();
});

it('says that a product does not exist, without asking the server for an impossible number', async () => {
  mocks.getProduct.mockRejectedValue(Object.assign(new AxiosError('Synthetic'), { response: { status: 404 } }));
  const view = render(page());
  expect((await screen.findByRole('alert')).textContent).toContain('Este producto no existe.');
  expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Ver los productos' }).getAttribute('href')).toBe('/productos');
  view.unmount();
  vi.clearAllMocks();
  render(page('abc'));
  expect((await screen.findByRole('alert')).textContent).toContain('Este producto no existe.');
  expect(mocks.getProduct).not.toHaveBeenCalled();
});
