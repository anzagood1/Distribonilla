import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  getProducts: vi.fn(),
  getProductMovements: vi.fn(),
}));

vi.mock('../../src/services/productService', () => ({
  getProducts: mocks.getProducts,
  getProductMovements: mocks.getProductMovements,
}));


function page() {
  return (
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={['/productos/8/kardex']}>
        <Routes><Route path="/productos/:productId/kardex" element={<ProductKardex />} /></Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

const product = {
  id: 8, nombre: 'Camiseta', descripcion: null, categoria_id: null,
  precio_unitario: 20, talla: 'M', stock_actual: 5, stock_minimo: 2,
  aplica_iva: true,
};
const movement = {
  id: 1, producto_id: 8, tipo: 'salida', cantidad: 4, motivo: 'merma',
  notas: 'Prueba', fecha: '2026-11-22T12:00:00Z', usuario_id: 3,
  stock_anterior: 5, stock_resultante: 1,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getProducts.mockResolvedValue([product]);
  mocks.getProductMovements.mockResolvedValue([movement]);
});
afterEach(cleanup);

it('loads a product movement with stock history and a link back', async () => {
  render(page());
  expect(await screen.findByText('merma')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Camiseta' })).toBeTruthy();
  expect(screen.getByText('Prueba')).toBeTruthy();
  expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '', '');
  expect(screen.getByRole('link', { name: 'Volver a productos' }).getAttribute('href')).toBe('/productos');
});

it('filters movements by date and clears the selected range', async () => {
  render(page());
  await screen.findByText('merma');
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-11-01' } });
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-22' } });
  await waitFor(() => expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '2026-11-01', '2026-11-22'));
  fireEvent.click(screen.getByRole('button', { name: /Limpiar/ }));
  await waitFor(() => expect(mocks.getProductMovements).toHaveBeenCalledWith(scope, 8, '', ''));
});

it('rejects an inverted date range before requesting movements', async () => {
  render(page());
  await screen.findByText('merma');
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-11-01' } });
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(mocks.getProductMovements).not.toHaveBeenCalledWith(expect.anything(), 8, '2026-12-01', '2026-11-01');
});

it('shows an empty state when the product has no movements', async () => {
  mocks.getProductMovements.mockResolvedValue([]);
  render(page());
  expect(await screen.findByText('Sin movimientos registrados')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Camiseta' })).toBeTruthy();
});

it('reports a load failure and retries successfully', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mocks.getProductMovements.mockRejectedValueOnce(new Error('fixture'));
    render(page());
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('merma')).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});
