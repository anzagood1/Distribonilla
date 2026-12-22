import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SalesPage from '../../src/pages/SalesPage';
import {
  calculateSaleTotals,
  clampQuantity,
  formatMoney,
  lineSubtotal,
} from '../../src/utils/salesTotals';

const mocks = vi.hoisted(() => ({ getProducts: vi.fn(), navigate: vi.fn() }));
vi.mock('../../src/services/productService', () => ({ getProducts: mocks.getProducts }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));

function product(id: number, nombre: string, precio: number, stock: number, aplicaIva = true) {
  return {
    id,
    codigo: `PRD-${String(id).padStart(5, '0')}`,
    nombre,
    descripcion: null,
    categoria_id: null,
    precio_unitario: precio,
    talla: null,
    stock_actual: stock,
    stock_minimo: 0,
    aplica_iva: aplicaIva,
  };
}

const camiseta = product(1, 'Camiseta', 10, 3);
const gorra = product(2, 'Gorra', 5.5, 10, false);
const agotado = product(3, 'Camisa agotada', 8, 0);

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

function summaryValue(label: string) {
  const summary = screen.getByRole('complementary', { name: 'Resumen de la venta' });
  return within(summary).getByText(label).nextSibling?.textContent;
}

async function renderWithProducts() {
  mocks.getProducts.mockResolvedValue([camiseta, gorra, agotado]);
  render(<SalesPage />);
  await waitFor(() => expect(screen.queryByText('Cargando productos...')).toBeNull());
}

function searchFor(value: string) {
  fireEvent.change(screen.getByLabelText('Buscar productos para la venta'), {
    target: { value },
  });
}

describe('salesTotals', () => {
  it('applies 15% IVA only to taxable products', () => {
    const totals = calculateSaleTotals([
      { product: camiseta, cantidad: 2 },
      { product: gorra, cantidad: 1 },
    ]);
    expect(totals).toEqual({
      subtotalSinIva: 5.5,
      subtotalConIva: 20,
      subtotal: 25.5,
      iva: 3,
      total: 28.5,
      unidades: 3,
    });
  });

  it('returns zeros for an empty sale', () => {
    expect(calculateSaleTotals([]).total).toBe(0);
  });

  it('avoids floating point errors', () => {
    const line = { product: product(9, 'Media', 0.1, 10), cantidad: 3 };
    expect(lineSubtotal(line)).toBe(0.3);
    expect(calculateSaleTotals([line]).total).toBe(0.35);
  });

  it.each([
    [0, 5, 1],
    [3, 5, 3],
    [9, 5, 5],
    [2.7, 5, 2],
    [Number.NaN, 5, 1],
    [4, 0, 1],
  ])('clamps quantity %s with stock %s to %s', (value, stock, expected) => {
    expect(clampQuantity(value, stock)).toBe(expected);
  });

  it('formats money with two decimals', () => {
    expect(formatMoney(3)).toBe('$3.00');
  });
});

describe('SalesPage', () => {
  it('searches products by name and code', async () => {
    await renderWithProducts();
    expect(screen.getByText(/Escribe el nombre/)).toBeTruthy();

    searchFor('gorra');
    expect(screen.getByText('Gorra')).toBeTruthy();
    expect(screen.queryByText('Camiseta')).toBeNull();

    searchFor('PRD-00001');
    expect(screen.getByText('Camiseta')).toBeTruthy();

    searchFor('zapato');
    expect(screen.getByText(/No encontramos productos/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Limpiar búsqueda'));
    expect(screen.getByText(/Escribe el nombre/)).toBeTruthy();
  });

  it('adds products and updates totals live', async () => {
    await renderWithProducts();
    expect(screen.getByText('Sin productos')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Registrar venta' }) as HTMLButtonElement).disabled).toBe(true);

    searchFor('camiseta');
    fireEvent.click(screen.getByLabelText('Agregar Camiseta'));
    fireEvent.click(screen.getByLabelText('Agregar Camiseta'));
    searchFor('gorra');
    fireEvent.click(screen.getByLabelText('Agregar Gorra'));

    expect(summaryValue('Subtotal')).toBe('$25.50');
    expect(summaryValue('IVA 15%')).toBe('$3.00');
    expect(summaryValue('Total')).toBe('$28.50');
    expect(screen.getByText('3 unidades')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Registrar venta' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not allow more units than the available stock', async () => {
    await renderWithProducts();
    searchFor('cami');
    expect((screen.getByLabelText('Agregar Camisa agotada') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByLabelText('Agregar Camiseta'));
    fireEvent.click(screen.getByLabelText('Sumar Camiseta'));
    fireEvent.click(screen.getByLabelText('Sumar Camiseta'));
    expect((screen.getByLabelText('Sumar Camiseta') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Agregar Camiseta') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Cantidad de Camiseta'), { target: { value: '50' } });
    expect((screen.getByLabelText('Cantidad de Camiseta') as HTMLInputElement).value).toBe('3');
    expect(summaryValue('Total')).toBe('$34.50');
  });

  it('decreases, removes and clears products', async () => {
    await renderWithProducts();
    searchFor('camiseta');
    fireEvent.click(screen.getByLabelText('Agregar Camiseta'));
    fireEvent.click(screen.getByLabelText('Sumar Camiseta'));
    fireEvent.click(screen.getByLabelText('Restar Camiseta'));
    expect((screen.getByLabelText('Cantidad de Camiseta') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('Restar Camiseta') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByLabelText('Quitar Camiseta'));
    expect(screen.getByText('Sin productos')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Agregar Camiseta'));
    fireEvent.click(screen.getByRole('button', { name: 'Vaciar venta' }));
    expect(summaryValue('Total')).toBe('$0.00');
  });

  it('shows a safe error and retries loading products', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mocks.getProducts.mockRejectedValueOnce(new Error('PRIVATE_FIXTURE'));
      mocks.getProducts.mockResolvedValueOnce([camiseta]);
      render(<SalesPage />);
      await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
      expect(document.body.textContent).not.toContain('PRIVATE_FIXTURE');

      fireEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(mocks.getProducts).toHaveBeenCalledTimes(2);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('navigates to home and products', async () => {
    await renderWithProducts();
    fireEvent.click(screen.getByRole('button', { name: /Inicio/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Productos' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/home');
    expect(mocks.navigate).toHaveBeenCalledWith('/productos');
  });
});
