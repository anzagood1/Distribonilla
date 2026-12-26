import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../src/auth/AuthStore';
import ProductCatalog from '../../src/pages/ProductCatalog';

const mocks = vi.hoisted(() => ({
  getProducts: vi.fn(),
  registerInventoryEntry: vi.fn(),
  registerInventoryExit: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('../../src/services/productService', () => ({
  getProducts: mocks.getProducts,
  registerInventoryEntry: mocks.registerInventoryEntry,
  registerInventoryExit: mocks.registerInventoryExit,
}));

vi.mock('react-router-dom', async (original) => ({
  ...await original<typeof import('react-router-dom')>(),
  useNavigate: () => mocks.navigate,
}));

const product = {
  id: 8,
  nombre: 'Camiseta',
  descripcion: null,
  categoria_id: null,
  precio_unitario: 20,
  talla: 'M',
  stock_actual: 8,
  stock_minimo: 2,
  aplica_iva: true,
};

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      // Browsers focus the first control of the dialog.
      this.querySelector('button')?.focus();
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
});

let fixture = 0;
function catalog(actor = 'fixture-' + fixture, generation = 1) {
  const user = { id: actor, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
  return (
    <AuthContext.Provider value={{
      user,
      session: { user, access_token: 'fixture-access-' + generation, refresh_token: 'fixture-refresh',
        token_type: 'bearer', expires_in: 3600 },
      loading: false, configurationError: null,
      login: async () => ({ error: null }), logout: async () => ({ error: null }),
    }}>
      <MemoryRouter><ProductCatalog /></MemoryRouter>
    </AuthContext.Provider>
  );
}

async function openExit(quantity: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Disminuir stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: quantity } });
  return screen.getByRole('button', { name: 'Disminuir stock' });
}

beforeEach(() => {
  fixture++;
  vi.resetAllMocks();
  mocks.getProducts.mockResolvedValue([product]);
  mocks.registerInventoryEntry.mockResolvedValue('confirmed');
  mocks.registerInventoryExit.mockResolvedValue('confirmed');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('increases stock from the catalog and reloads the product list', async () => {
  render(catalog());
  fireEvent.click(await screen.findByRole('button', { name: 'Aumentar stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Compra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Aumentar stock' }));

  await waitFor(() => {
    expect(mocks.registerInventoryEntry.mock.calls[0]?.[0]).toEqual({
      producto_id: 8,
      cantidad: 5,
      motivo: 'Compra',
      notas: null,
    });
  });
  await waitFor(() => expect(mocks.getProducts).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('decreases stock with a valid exit reason', async () => {
  render(catalog());
  fireEvent.click(await screen.findByRole('button', { name: 'Disminuir stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'merma' } });
  fireEvent.click(screen.getByRole('button', { name: 'Disminuir stock' }));

  await waitFor(() => {
    expect(mocks.registerInventoryExit.mock.calls[0]?.[0]).toEqual({
      producto_id: 8,
      cantidad: 3,
      motivo: 'merma',
      notas: null,
    });
  });
});

it('prevents an exit larger than the current stock', async () => {
  render(catalog());
  fireEvent.click(await screen.findByRole('button', { name: 'Disminuir stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Disminuir stock' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    'Solo hay 8 unidades disponibles.'
  );
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it('TC-INV-13 transitions the low-stock alert after a 4 -> 3 -> 4 stock cycle', async () => {
  const initial = { ...product, stock_actual: 4, stock_minimo: 3 };
  const low = { ...initial, stock_actual: 3 };
  const recovered = { ...initial, stock_actual: 4 };

  mocks.getProducts
    .mockResolvedValueOnce([initial])
    .mockResolvedValueOnce([low])
    .mockResolvedValueOnce([recovered]);

  render(catalog());

  const initialBadge = await screen.findByText('4 unidades');
  expect(initialBadge.classList.contains('stock-ok')).toBe(true);

  fireEvent.click(
    screen.getByRole('button', { name: 'Disminuir stock de Camiseta' })
  );
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'merma' } });
  fireEvent.click(screen.getByRole('button', { name: 'Disminuir stock' }));

  const lowBadge = await screen.findByText('3 unidades');
  expect(lowBadge.classList.contains('stock-low')).toBe(true);

  await waitFor(() => {
    const stockLowMetric = screen.getByText('Stock bajo').closest('article');
    expect(stockLowMetric?.textContent).toContain('1');
  });

  fireEvent.click(
    screen.getByRole('button', { name: 'Aumentar stock de Camiseta' })
  );
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Compra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Aumentar stock' }));

  const recoveredBadge = await screen.findByText('4 unidades');
  expect(recoveredBadge.classList.contains('stock-ok')).toBe(true);

  await waitFor(() => {
    const stockLowMetric = screen.getByText('Stock bajo').closest('article');
    expect(stockLowMetric?.textContent).toContain('0');
  });

  expect(mocks.registerInventoryExit.mock.calls[0]?.[0]).toEqual({
    producto_id: 8,
    cantidad: 1,
    motivo: 'merma',
    notas: null,
  });
  expect(mocks.registerInventoryEntry.mock.calls[0]?.[0]).toEqual({
    producto_id: 8,
    cantidad: 1,
    motivo: 'Compra',
    notas: null,
  });
});

it('locks duplicate submits and prevents Escape while the write is in flight', async () => {
  const sending = Promise.withResolvers<string>();
  mocks.registerInventoryExit.mockReturnValueOnce(sending.promise);
  render(catalog());
  const submit = await openExit('3');
  const dialog = screen.getByRole('dialog');
  act(() => {
    fireEvent.submit(submit.closest('form')!);
    fireEvent.submit(submit.closest('form')!);
  });
  expect.soft(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  expect.soft(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
  sending.resolve('confirmed');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('keeps another actor\'s draft open when an earlier write settles', async () => {
  const sending = Promise.withResolvers<'confirmed'>();
  mocks.registerInventoryExit.mockReturnValueOnce(sending.promise);
  const view = render(catalog());
  fireEvent.click(await openExit('2'));
  await waitFor(() => expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1));

  view.rerender(catalog('other-actor'));
  await openExit('4');
  const draft = screen.getByRole('dialog');
  await act(async () => { sending.resolve('confirmed'); });

  expect(screen.getByRole('dialog')).toBe(draft);
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('4');
  expect(screen.queryByText('Movimiento confirmado.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
});

const retry = () => screen.findByRole('button', { name: 'Reintentar movimiento' });
const reconciled = () => screen.getByRole('button', { name: 'Ya revisé el Kardex y las existencias' });

it('recovers an unchanged zero-stock exit after remount and actor change', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  const first = render(catalog());
  fireEvent.click(await openExit('8'));
  const pending = await retry();
  await waitFor(() => expect(pending.closest('section')).toBe(document.activeElement));
  expect(screen.getByText(/No recargues la página hasta resolverlo/)).toBeTruthy();
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  first.unmount();
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 0 }]);
  const view = render(catalog('actor-b'));
  await screen.findByText('0 unidades');
  expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  view.rerender(catalog());
  fireEvent.click(await retry());
  await screen.findByText('Movimiento confirmado.');
  const [original, replay] = mocks.registerInventoryExit.mock.calls;
  expect(replay[0]).toEqual(original[0]);
  expect(replay[1].key).toBe(original[1].key);
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(true);

  mocks.getProducts.mockResolvedValue([product]);
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar catálogo' }));
  await screen.findByText('8 unidades');
  fireEvent.click(await openExit('3'));
  await waitFor(() => expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(3));
  expect(mocks.registerInventoryExit.mock.calls[2][1].key).not.toBe(original[1].key);
});

it.each(['rejected', 'conflict', 'expired'] as const)(
  'retains an earlier uncertain write after %s until explicit reconciliation',
  async (outcome) => {
    mocks.registerInventoryExit.mockResolvedValueOnce('uncertain').mockResolvedValueOnce(outcome);
    render(catalog());
    fireEvent.click(await openExit('3'));
    const button = await retry();
    if (outcome === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_340_000);
    fireEvent.click(button);
    const status = await screen.findByText('Movimiento por conciliar: salida de 3 unidades del producto #8.');
    expect(status.getAttribute('role')).toBe('status');
    expect(screen.getByText('Revisa el Kardex y las existencias antes de registrar el movimiento de nuevo.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
    expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(outcome === 'expired' ? 1 : 2);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Kardex para conciliar' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/productos/8/kardex');
    expect(reconciled()).not.toBeNull();
    fireEvent.click(reconciled());
    expect(screen.queryByRole('button', { name: 'Ya revisé el Kardex y las existencias' })).toBeNull();
    expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(outcome === 'expired' ? 1 : 2);
  }
);

it('explains a retry without a usable session and keeps the same pending key', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain').mockResolvedValueOnce('actor');
  render(catalog());
  fireEvent.click(await openExit('3'));
  fireEvent.click(await retry());
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se pudo comprobar tu sesión. El movimiento sigue pendiente: revisa tu conexión o vuelve a iniciar sesión y reintenta.');
  expect(screen.getByText('Movimiento sin confirmar: salida de 3 unidades del producto #8.')).toBeTruthy();

  fireEvent.click(await retry());
  await screen.findByText('Movimiento confirmado.');
  expect(screen.queryByRole('alert')).toBeNull();
  const keys = mocks.registerInventoryExit.mock.calls.map(([, intent]) => intent.key);
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
});

it('blames the connection or the session when a first send never leaves', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('actor');
  render(catalog());
  fireEvent.click(await openExit('3'));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se envió el movimiento. Comprueba tu conexión y tu sesión.');
  expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
});

it('keeps an open draft when the tab returns with the same token', async () => {
  const view = render(catalog());
  await openExit('5');
  const draft = screen.getByRole('dialog');
  view.rerender(catalog());
  expect(screen.getByRole('dialog')).toBe(draft);
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('5');
  await act(async () => {});
  expect(mocks.getProducts).toHaveBeenCalledTimes(1);
});

it('hides uncertain recovery during renewal, then preserves exact actor, payload and key without auto-send', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  const view = render(catalog());
  fireEvent.click(await openExit('3'));
  await retry();
  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);

  view.rerender(catalog(undefined, 2));
  expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  await act(async () => { renewed.resolve([product]); });
  const action = await retry();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);

  fireEvent.click(action);
  await screen.findByText('Movimiento confirmado.');
  const [before, after] = mocks.registerInventoryExit.mock.calls;
  expect(after[0]).toEqual(before[0]);
  expect(after[1].key).toBe(before[1].key);
  expect(after[1].actor).toBe(before[1].actor);
});

it.each([
  ['Aumentar', 'Reposicion'],
  ['Disminuir', 'merma'],
] as const)('preserves the unsent %s draft only after same-actor renewal succeeds', async (action, reason) => {
  const view = render(catalog());
  fireEvent.click(await screen.findByRole('button', { name: action + ' stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: reason } });
  fireEvent.change(screen.getByLabelText(/Notas/), { target: { value: 'Borrador privado' } });

  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);
  view.rerender(catalog(undefined, 2));
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(screen.queryByText(/Camiseta/)).toBeNull();
  expect(screen.queryByDisplayValue('Borrador privado')).toBeNull();
  await act(async () => { renewed.resolve([{ ...product, stock_actual: 4 }]); });

  expect((await screen.findByRole('dialog')).textContent).toContain('Stock actual: 4');
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('5');
  expect(screen.getByLabelText<HTMLInputElement>('Motivo').value).toBe(reason);
  expect(screen.getByDisplayValue('Borrador privado')).toBeTruthy();
  if (action === 'Disminuir') {
    fireEvent.click(screen.getByRole('button', { name: 'Disminuir stock' }));
    expect(screen.getByRole('alert').textContent).toContain('Solo hay 4 unidades disponibles.');
  }
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it('never transfers a suspended draft to a replacement actor or a late read', async () => {
  const view = render(catalog());
  await openExit('5');
  fireEvent.change(screen.getByLabelText(/Notas/), { target: { value: 'Solo actor A' } });
  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);
  view.rerender(catalog(undefined, 2));
  view.rerender(catalog('replacement-actor'));
  await openExit('2');
  await act(async () => { renewed.resolve([product]); });
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('2');
  expect(screen.getByLabelText<HTMLTextAreaElement>(/Notas/).value).toBe('');
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it('does not carry feedback derived from obsolete stock into a renewed draft', async () => {
  const view = render(catalog());
  fireEvent.click(await openExit('9'));
  expect(screen.getByRole('alert').textContent).toContain('Solo hay 8 unidades disponibles.');
  mocks.getProducts.mockResolvedValueOnce([{ ...product, stock_actual: 12 }]);
  view.rerender(catalog(undefined, 2));
  expect((await screen.findByRole('dialog')).textContent).toContain('Stock actual: 12');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('9');
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it.each(['Aumentar', 'Disminuir'] as const)('starts in Cantidad and returns to the %s button on cancel', async (action) => {
  render(catalog());
  const opener = await screen.findByRole('button', { name: action + ' stock de Camiseta' });
  for (const close of ['Cancelar', 'Cerrar']) {
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByLabelText('Cantidad'));
    screen.getByRole('button', { name: close }).focus();
    fireEvent.click(screen.getByRole('button', { name: close }));
    expect(document.activeElement).toBe(opener);
  }
});

it('returns to the reloaded button after a confirmed movement', async () => {
  render(catalog());
  const submit = await openExit('3');
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 5 }]);
  submit.focus();
  fireEvent.click(submit);
  await screen.findByText('5 unidades');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Disminuir stock de Camiseta' })));
});

it('returns to the product row when the exit leaves its button disabled', async () => {
  render(catalog());
  const submit = await openExit('8');
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 0 }]);
  submit.focus();
  fireEvent.click(submit);
  const stock = await screen.findByText('0 unidades');
  await waitFor(() => expect(document.activeElement).toBe(stock.closest('tr')));
});

it('does not take the focus from another control while the catalog reloads', async () => {
  render(catalog());
  const submit = await openExit('3');
  const reloaded = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValue(reloaded.promise);
  fireEvent.click(submit);
  await waitFor(() => expect(mocks.getProducts).toHaveBeenCalledTimes(2));
  const search = screen.getByLabelText('Buscar productos por ID o nombre');
  search.focus();
  await act(async () => { reloaded.resolve([product]); });
  await screen.findByText('8 unidades');
  await act(async () => {});
  expect(document.activeElement).toBe(search);
});

it.each([
  ['2147483640', 'Puedes agregar como máximo 2147483639 unidades.'],
  ['99999999999', 'Puedes agregar como máximo 2147483639 unidades.'],
])('rejects an entry of %s units before sending it', async (quantity, message) => {
  render(catalog());
  fireEvent.click(await screen.findByRole('button', { name: 'Aumentar stock de Camiseta' }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: quantity } });
  fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Compra' } });
  fireEvent.click(screen.getByRole('button', { name: 'Aumentar stock' }));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '2147483639' } });
  fireEvent.click(screen.getByRole('button', { name: 'Aumentar stock' }));
  await waitFor(() => expect(mocks.registerInventoryEntry).toHaveBeenCalledTimes(1));
});

it('blocks every Entrada and Salida button while a movement is pending', async () => {
  mocks.getProducts.mockResolvedValue([product, { ...product, id: 9, nombre: 'Gorra' }]);
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  render(catalog());
  fireEvent.click(await openExit('3'));
  await retry();

  const buttons = () => screen.getAllByRole<HTMLButtonElement>('button', { name: /^(Aumentar|Disminuir) stock de / });
  expect(buttons().map((button) => button.disabled)).toEqual([true, true, true, true]);
  buttons().forEach((button) => fireEvent.click(button));
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(reconciled());
  await screen.findByText('Gorra');
  expect(buttons().map((button) => button.disabled)).toEqual([false, false, false, false]);
});

it('remembers a button clicked as soon as the reloaded table appears', async () => {
  const reloaded = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValue(reloaded.promise);
  // Outside act, the click can arrive before React runs the passive effects of the reload.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  let clicked: Element | undefined;
  const observer = new MutationObserver(() => {
    const opener = document.getElementById('salida-8');
    if (!opener || clicked) return;
    clicked = opener;
    opener.click();
  });
  try {
    render(catalog());
    observer.observe(document.body, { childList: true, subtree: true });
    reloaded.resolve([product]);
    const cancel = await screen.findByRole('button', { name: 'Cancelar' });
    cancel.focus();
    cancel.click();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(clicked));
  } finally {
    observer.disconnect();
    vi.unstubAllGlobals();
  }
});
