import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openWorkspace, product } from './workspace';

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  getCategories: vi.fn(),
  getMe: vi.fn(),
}));
vi.mock('../../src/services/productService', () => mocks);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

// The API compares the stock with the minimum. The screen shows its answer.
it.each([
  { stockActual: 2, stockMinimo: 3, expectedClass: 'stock-low', expectedAlert: true },
  { stockActual: 3, stockMinimo: 3, expectedClass: 'stock-low', expectedAlert: true },
  { stockActual: 4, stockMinimo: 3, expectedClass: 'stock-ok', expectedAlert: false },
])(
  'TC-INV-14 equivalence class: stock=$stockActual, minimum=$stockMinimo',
  async ({ stockActual, stockMinimo, expectedClass, expectedAlert }) => {
    mocks.getProducts.mockResolvedValue([
      { ...product, stock_actual: stockActual, stock_minimo: stockMinimo, stock_bajo: expectedAlert }]);

    openWorkspace('/productos');

    const badge = await screen.findByText(expectedAlert ? 'Stock bajo' : 'Disponible');
    expect(badge.classList.contains(expectedClass)).toBe(true);
    expect(badge.closest('li')?.textContent).toContain(`${stockActual} unidades`);
    expect(screen.getByRole('button', { name: `Stock bajo, ${expectedAlert ? 1 : 0}` })).toBeTruthy();
  },
);
