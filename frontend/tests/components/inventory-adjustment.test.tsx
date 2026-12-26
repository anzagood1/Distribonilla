import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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

let fixture = 0;
const open = () => openWorkspace('/productos/8', 'fixture-' + fixture);
/** The large number of the panel. */
const stock = () => screen.queryByRole('region', { name: 'Producto elegido' })?.querySelector('.stock-number')?.textContent;

async function openForm(type: 'entrada' | 'salida', quantity: string, reason?: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Registrar ' + type }));
  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: quantity } });
  if (reason) fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: reason } });
  return screen.getByRole('button', { name: 'Guardar ' + type });
}
const openExit = (quantity: string) => openForm('salida', quantity);
const form = () => screen.queryByRole('form');

beforeEach(() => {
  fixture++;
  vi.resetAllMocks();
  mocks.getProducts.mockResolvedValue([product]);
  mocks.getRecentMovements.mockResolvedValue([]);
  mocks.registerInventoryEntry.mockResolvedValue('confirmed');
  mocks.registerInventoryExit.mockResolvedValue('confirmed');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('increases stock from the panel and reloads the product list', async () => {
  open();
  const submit = await openForm('entrada', '5', 'Compra');
  expect(screen.getByText('El stock pasará de 8 a 13.')).toBeTruthy();
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 13 }]);
  fireEvent.click(submit);

  await waitFor(() => {
    expect(mocks.registerInventoryEntry.mock.calls[0]?.[0]).toEqual({
      producto_id: 8,
      cantidad: 5,
      motivo: 'Compra',
      notas: null,
    });
  });
  await waitFor(() => expect(mocks.getProducts).toHaveBeenCalledTimes(2));
  expect(form()).toBeNull();
  expect((await screen.findByText('Entrada guardada. Camiseta, talla M tiene ahora 13 unidades.')).getAttribute('role')).toBe('status');
  // The last movements are read again too.
  expect(mocks.getRecentMovements).toHaveBeenCalledTimes(2);
});

it('decreases stock with a valid exit reason', async () => {
  open();
  const submit = await openForm('salida', '3', 'merma');
  expect(screen.getByText('El stock pasará de 8 a 5.')).toBeTruthy();
  fireEvent.click(submit);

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
  open();
  fireEvent.click(await openExit('9'));

  expect((await screen.findByRole('alert')).textContent).toContain(
    'Solo hay 8 unidades disponibles.'
  );
  expect(document.activeElement).toBe(screen.getByLabelText('Cantidad'));
  expect(screen.queryByText(/El stock pasará/)).toBeNull();
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it.each(['', '0', '-1', '1.5', '1e2', 'dos'])('asks for a whole quantity instead of "%s"', async (quantity) => {
  open();
  fireEvent.click(await openForm('entrada', quantity, 'Compra'));
  expect(screen.getByRole('alert').textContent).toBe('Escribe una cantidad entera mayor que cero.');
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();
});

it('asks for the reason of an entry and moves the focus to it', async () => {
  open();
  fireEvent.click(await openForm('entrada', '1', '   '));
  expect(screen.getByRole('alert').textContent).toBe('Indica el motivo de la entrada.');
  expect(document.activeElement).toBe(screen.getByLabelText('Motivo'));
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();
});

it('TC-INV-13 transitions the low-stock alert after a 4 -> 3 -> 4 stock cycle', async () => {
  const initial = { ...product, stock_actual: 4, stock_minimo: 3 };
  const low = { ...initial, stock_actual: 3, stock_bajo: true };
  const recovered = { ...initial, stock_actual: 4 };

  mocks.getProducts
    .mockResolvedValueOnce([initial])
    .mockResolvedValueOnce([low])
    .mockResolvedValueOnce([recovered]);

  open();

  const initialBadge = await screen.findByText('Disponible');
  expect(initialBadge.classList.contains('stock-ok')).toBe(true);
  expect(stock()).toBe('4');

  fireEvent.click(await openForm('salida', '1', 'merma'));

  const lowBadge = await screen.findByText('Stock bajo');
  expect(lowBadge.classList.contains('stock-low')).toBe(true);
  expect(stock()).toBe('3');
  expect(screen.getByRole('button', { name: 'Stock bajo, 1' })).toBeTruthy();

  fireEvent.click(await openForm('entrada', '1', 'Compra'));

  const recoveredBadge = await screen.findByText('Disponible');
  expect(recoveredBadge.classList.contains('stock-ok')).toBe(true);
  expect(stock()).toBe('4');
  expect(screen.getByRole('button', { name: 'Stock bajo, 0' })).toBeTruthy();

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

it('locks duplicate submits and the whole form while the write is in flight', async () => {
  const sending = Promise.withResolvers<string>();
  mocks.registerInventoryExit.mockReturnValueOnce(sending.promise);
  open();
  const submit = await openExit('3');
  act(() => {
    fireEvent.submit(submit.closest('form')!);
    fireEvent.submit(submit.closest('form')!);
  });
  expect.soft(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  expect.soft(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancelar' }).disabled).toBe(true);
  expect.soft(screen.getByRole<HTMLButtonElement>('button', { name: 'Guardando…' }).disabled).toBe(true);
  expect.soft(screen.getByLabelText<HTMLInputElement>('Cantidad').disabled).toBe(true);
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  sending.resolve('confirmed');
  await waitFor(() => expect(form()).toBeNull());
});

it('keeps another actor\'s draft open when an earlier write settles', async () => {
  const sending = Promise.withResolvers<'confirmed'>();
  mocks.registerInventoryExit.mockReturnValueOnce(sending.promise);
  const view = open();
  fireEvent.click(await openExit('2'));
  await waitFor(() => expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1));

  view.signIn('other-actor');
  await openExit('4');
  const draft = form();
  await act(async () => { sending.resolve('confirmed'); });

  expect(form()).toBe(draft);
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('4');
  expect(screen.queryByText(/guardada/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(form()).toBeNull();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
});

const retry = () => screen.findByRole('button', { name: 'Reintentar movimiento' });
const reviewed = () => screen.getByRole('button', { name: 'Ya lo revisé' });

it('recovers an unchanged zero-stock exit after remount and actor change', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  const first = open();
  fireEvent.click(await openExit('8'));
  const pending = await retry();
  await waitFor(() => expect(pending.closest('section')).toBe(document.activeElement));
  expect(screen.getByText(/No recargues la página hasta resolverlo/)).toBeTruthy();
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
  first.unmount();
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 0 }]);
  const view = openWorkspace('/productos/8', 'actor-b');
  await waitFor(() => expect(stock()).toBe('0'));
  expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  view.signIn('fixture-' + fixture);
  fireEvent.click(await retry());
  await screen.findByText('Salida guardada. Camiseta, talla M tiene ahora 0 unidades.');
  const [original, replay] = mocks.registerInventoryExit.mock.calls;
  expect(replay[0]).toEqual(original[0]);
  expect(replay[1].key).toBe(original[1].key);
  expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(true);

  mocks.getProducts.mockResolvedValue([product]);
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar lista' }));
  await waitFor(() => expect(stock()).toBe('8'));
  fireEvent.click(await openExit('3'));
  await waitFor(() => expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(3));
  expect(mocks.registerInventoryExit.mock.calls[2][1].key).not.toBe(original[1].key);
});

it.each(['rejected', 'conflict', 'expired'] as const)(
  'retains an earlier uncertain write after %s until explicit reconciliation',
  async (outcome) => {
    mocks.registerInventoryExit.mockResolvedValueOnce('uncertain').mockResolvedValueOnce(outcome);
    open();
    fireEvent.click(await openExit('3'));
    const button = await retry();
    if (outcome === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_340_000);
    fireEvent.click(button);
    const status = await screen.findByText('Movimiento por revisar: salida de 3 unidades de Camiseta, talla M (PRD-00008).');
    expect(status.getAttribute('role')).toBe('status');
    expect(screen.getByText(/Mira en su historial si la salida aparece/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
    expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(outcome === 'expired' ? 1 : 2);
    expect(screen.getByRole('link', { name: 'Ver historial' }).getAttribute('href')).toBe('/productos/8/kardex');
    const reads = mocks.getProducts.mock.calls.length;
    fireEvent.click(reviewed());
    expect(screen.queryByRole('button', { name: 'Ya lo revisé' })).toBeNull();
    // Whatever was reviewed, the stock on screen may be old.
    await waitFor(() => expect(mocks.getProducts).toHaveBeenCalledTimes(reads + 1));
    expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(outcome === 'expired' ? 1 : 2);
  }
);

it('explains a retry without a usable session and keeps the same pending key', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain').mockResolvedValueOnce('actor');
  open();
  fireEvent.click(await openExit('3'));
  fireEvent.click(await retry());
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se pudo comprobar tu sesión. El movimiento sigue pendiente: revisa tu conexión o vuelve a iniciar sesión y reintenta.');
  expect(screen.getByText('Movimiento sin confirmar: salida de 3 unidades de Camiseta, talla M (PRD-00008).')).toBeTruthy();

  fireEvent.click(await retry());
  await screen.findByText(/^Salida guardada\./);
  expect(screen.queryByRole('alert')).toBeNull();
  const keys = mocks.registerInventoryExit.mock.calls.map(([, intent]) => intent.key);
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
});

it('blames the connection or the session when a first send never leaves', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('actor');
  open();
  fireEvent.click(await openExit('3'));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No se envió el movimiento. Comprueba tu conexión y tu sesión.');
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('3');
  expect(screen.queryByRole('button', { name: 'Reintentar movimiento' })).toBeNull();
});

it('reads the stock again when somebody else took the units first', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('stock');
  open();
  const submit = await openExit('3');
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 2, stock_bajo: true }]);
  fireEvent.click(submit);
  await waitFor(() => expect(stock()).toBe('2'));
  expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
    'Solo hay 2 unidades disponibles.', 'No se guardó: el stock cambió mientras escribías. Revisa la cantidad.']);
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('3');
});

it('keeps an open draft when the tab returns with the same token', async () => {
  const view = open();
  await openExit('5');
  const draft = form();
  view.signIn('fixture-' + fixture);
  expect(form()).toBe(draft);
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('5');
  await act(async () => {});
  expect(mocks.getProducts).toHaveBeenCalledTimes(1);
});

it('keeps uncertain recovery for its actor during renewal, with exact payload and key and without auto-send', async () => {
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  const view = open();
  fireEvent.click(await openExit('3'));
  await retry();
  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);

  view.signIn('fixture-' + fixture, 2);
  expect(stock()).toBeUndefined();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);
  await act(async () => { renewed.resolve([product]); });
  const action = await retry();
  expect(mocks.registerInventoryExit).toHaveBeenCalledTimes(1);

  fireEvent.click(action);
  await screen.findByText(/^Salida guardada\./);
  const [before, after] = mocks.registerInventoryExit.mock.calls;
  expect(after[0]).toEqual(before[0]);
  expect(after[1].key).toBe(before[1].key);
  expect(after[1].actor).toBe(before[1].actor);
});

it.each([
  ['entrada', 'Reposicion'],
  ['salida', 'daño'],
] as const)('preserves the unsent %s draft only after same-actor renewal succeeds', async (type, reason) => {
  const view = open();
  await openForm(type, '5', reason);
  fireEvent.change(screen.getByLabelText(/Notas/), { target: { value: 'Borrador privado' } });

  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);
  view.signIn('fixture-' + fixture, 2);
  expect(form()).toBeNull();
  expect(screen.queryByText(/Camiseta/)).toBeNull();
  expect(screen.queryByDisplayValue('Borrador privado')).toBeNull();
  await act(async () => { renewed.resolve([{ ...product, stock_actual: 4 }]); });

  await screen.findByRole('form', { name: 'Registrar ' + type });
  expect(stock()).toBe('4');
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('5');
  expect(screen.getByLabelText<HTMLInputElement>('Motivo').value).toBe(reason);
  expect(screen.getByDisplayValue('Borrador privado')).toBeTruthy();
  if (type === 'salida') {
    fireEvent.click(screen.getByRole('button', { name: 'Guardar salida' }));
    expect(screen.getByRole('alert').textContent).toContain('Solo hay 4 unidades disponibles.');
  }
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it('never transfers a suspended draft to a replacement actor or a late read', async () => {
  const view = open();
  await openExit('5');
  fireEvent.change(screen.getByLabelText(/Notas/), { target: { value: 'Solo actor A' } });
  const renewed = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValueOnce(renewed.promise);
  view.signIn('fixture-' + fixture, 2);
  view.signIn('replacement-actor');
  await openExit('2');
  await act(async () => { renewed.resolve([product]); });
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('2');
  expect(screen.getByLabelText<HTMLTextAreaElement>(/Notas/).value).toBe('');
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it('does not carry feedback derived from obsolete stock into a renewed draft', async () => {
  const view = open();
  fireEvent.click(await openExit('9'));
  expect(screen.getByRole('alert').textContent).toContain('Solo hay 8 unidades disponibles.');
  mocks.getProducts.mockResolvedValueOnce([{ ...product, stock_actual: 12 }]);
  view.signIn('fixture-' + fixture, 2);
  await screen.findByRole('form');
  expect(stock()).toBe('12');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>('Cantidad').value).toBe('9');
  expect(mocks.registerInventoryExit).not.toHaveBeenCalled();
});

it.each(['entrada', 'salida'] as const)('starts in Cantidad and returns to the %s button on cancel', async (type) => {
  open();
  const opener = () => screen.findByRole('button', { name: 'Registrar ' + type });
  fireEvent.click(await opener());
  expect(document.activeElement).toBe(screen.getByLabelText('Cantidad'));
  screen.getByRole('button', { name: 'Cancelar' }).focus();
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(document.activeElement).toBe(await opener());
});

it('returns to the button after a confirmed movement', async () => {
  open();
  const submit = await openExit('3');
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 5 }]);
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(stock()).toBe('5'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Registrar salida' })));
});

it('returns to the product name when the exit leaves its button disabled', async () => {
  open();
  const submit = await openExit('8');
  mocks.getProducts.mockResolvedValue([{ ...product, stock_actual: 0 }]);
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(stock()).toBe('0'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Camiseta, talla M' })));
});

it('does not take the focus from another control while the catalog reloads', async () => {
  open();
  const submit = await openExit('3');
  const reloaded = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValue(reloaded.promise);
  fireEvent.click(submit);
  await waitFor(() => expect(mocks.getProducts).toHaveBeenCalledTimes(2));
  const search = screen.getByRole('searchbox');
  search.focus();
  await act(async () => { reloaded.resolve([{ ...product, stock_actual: 5 }]); });
  await waitFor(() => expect(stock()).toBe('5'));
  await act(async () => {});
  expect(document.activeElement).toBe(search);
});

it.each([
  ['2147483640', 'Puedes agregar como máximo 2147483639 unidades.'],
  ['99999999999', 'Puedes agregar como máximo 2147483639 unidades.'],
])('rejects an entry of %s units before sending it', async (quantity, message) => {
  open();
  fireEvent.click(await openForm('entrada', quantity, 'Compra'));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(mocks.registerInventoryEntry).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '2147483639' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar entrada' }));
  await waitFor(() => expect(mocks.registerInventoryEntry).toHaveBeenCalledTimes(1));
});

it('blocks the Entrada and Salida buttons of every product while a movement is pending', async () => {
  mocks.getProducts.mockResolvedValue([product, { ...product, id: 9, codigo: 'PRD-00009', nombre: 'Gorra' }]);
  mocks.registerInventoryExit.mockResolvedValueOnce('uncertain');
  const { router } = open();
  fireEvent.click(await openExit('3'));
  await retry();

  const buttons = () => screen.getAllByRole<HTMLButtonElement>('button', { name: /^Registrar (entrada|salida)$/ });
  for (const id of [8, 9]) {
    await act(() => router.navigate('/productos/' + id));
    expect(buttons().map((button) => button.disabled)).toEqual([true, true]);
    expect(screen.getByText('Resuelve primero el movimiento pendiente.')).toBeTruthy();
    buttons().forEach((button) => fireEvent.click(button));
    expect(form()).toBeNull();
  }

  fireEvent.click(reviewed());
  await screen.findByRole('heading', { name: 'Gorra, talla M' });
  expect(buttons().map((button) => button.disabled)).toEqual([false, false]);
});

it('remembers a button clicked as soon as the panel appears', async () => {
  const loaded = Promise.withResolvers<typeof product[]>();
  mocks.getProducts.mockReturnValue(loaded.promise);
  // Outside act, the click can arrive before React runs the passive effects of the load.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  let clicked = false;
  const opener = () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Registrar salida');
  const observer = new MutationObserver(() => {
    if (!opener() || clicked) return;
    clicked = true;
    opener()!.click();
  });
  try {
    open();
    observer.observe(document.body, { childList: true, subtree: true });
    loaded.resolve([product]);
    const cancel = await screen.findByRole('button', { name: 'Cancelar' });
    cancel.focus();
    cancel.click();
    await waitFor(() => expect(form()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  } finally {
    observer.disconnect();
    vi.unstubAllGlobals();
  }
});
