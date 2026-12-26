import { AxiosError } from 'axios';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  isInventoryMovementSending,
  retryInventoryMovement,
  startInventoryMovement,
} from '../../src/services/inventoryMovementIntent';
import {
  createProduct,
  getCategories,
  getMe,
  getProductMovements,
  getProducts,
  getRecentMovements,
  registerInventoryEntry,
  registerInventoryExit,
  updateProduct,
} from '../../src/services/productService';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  requestUse: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('axios', async (original) => ({
  ...await original<typeof import('axios')>(),
  default: {
    create: () => ({
      get: mocks.get,
      post: mocks.post,
      put: mocks.put,
      interceptors: { request: { use: mocks.requestUse } },
    }),
  },
}));
vi.mock('../../src/utils/supabase', () => ({
  supabase: { auth: { getSession: mocks.getSession } },
}));

const entry = { producto_id: 8, cantidad: 4, motivo: 'compra', notas: null };
const exit = { ...entry, cantidad: 2, motivo: 'merma' as const };
const intent = { actor: 'actor-a', key: 'fixture-key', isWithinWindow: () => true };
const actor = (id: string) => ({ data: { session: { user: { id }, access_token: 'fixture-token-' + id } }, error: null });
const receipt = (body: typeof entry, tipo: 'entrada' | 'salida') => ({
  status: 201,
  data: { id: 88, ...body, tipo, fecha: '2026-11-22T00:00:00Z', usuario_id: 1, stock_anterior: 5, stock_resultante: tipo === 'entrada' ? 9 : 3 },
});
const interceptor = mocks.requestUse.mock.calls[0][0] as (config: { headers: Record<string, string> }) => Promise<{ headers: Record<string, string> }>;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue({ data: [] });
  mocks.getSession.mockResolvedValue(actor(intent.actor));
  mocks.post.mockResolvedValue({ data: { id: 8 } });
});

it('uses catalog and Kardex routes with date filters', async () => {
  const scope = { actor: intent.actor, signal: new AbortController().signal };
  const config = { signal: scope.signal, headers: { Authorization: 'Bearer fixture-token-actor-a' }, timeout: 90_000 };
  expect(await getProducts(scope)).toEqual([]);
  expect(await getProductMovements(scope, 8, '2026-11-01', '2026-11-22')).toEqual([]);
  expect(mocks.get).toHaveBeenCalledWith('/api/v1/inventory/items/', config);
  expect(mocks.get).toHaveBeenCalledWith('/api/v1/inventory/items/8/movements', {
    ...config,
    params: { from_date: '2026-11-01', to_date: '2026-11-22' },
  });
});

it('reads the categories, and an older server without them is the same as none', async () => {
  const scope = { actor: intent.actor, signal: new AbortController().signal };
  mocks.get.mockResolvedValueOnce({ data: [{ id: 3, nombre: 'Escolar' }] });
  expect(await getCategories(scope)).toEqual([{ id: 3, nombre: 'Escolar' }]);
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith('/api/v1/inventory/categories',
    { signal: scope.signal, headers: { Authorization: 'Bearer fixture-token-actor-a' }, timeout: 90_000 });
  const failure = (status: number) => Object.assign(new AxiosError('PRIVATE_FIXTURE'), { response: { status } });
  mocks.get.mockRejectedValueOnce(failure(404)).mockRejectedValueOnce(failure(500));
  expect(await getCategories(scope)).toEqual([]);
  await expect(getCategories(scope)).rejects.toThrow('PRIVATE_FIXTURE');
});

it('asks only for the three newest movements', async () => {
  expect(await getRecentMovements({ actor: intent.actor, signal: new AbortController().signal }, 8)).toEqual([]);
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith('/api/v1/inventory/items/8/movements',
    expect.objectContaining({ params: { order: 'desc', limit: 3 } }));
});

it('posts product creation and preserves the entry route, payload and key on replay', async () => {
  const product = { nombre: 'Camiseta', precio_unitario: 20, stock_actual: 0, stock_minimo: 0, aplica_iva: true };
  await createProduct(product, 'creation-key', intent.actor);
  mocks.post.mockResolvedValueOnce(receipt(entry, 'entrada')).mockResolvedValueOnce(receipt(entry, 'entrada'))
    .mockResolvedValueOnce(receipt(exit, 'salida'));
  await registerInventoryEntry(entry, intent);
  await registerInventoryEntry(entry, intent);
  await registerInventoryExit(exit, { ...intent, key: 'independent-key' });
  expect(mocks.post).toHaveBeenNthCalledWith(1, '/api/v1/inventory/items/', product,
    { headers: { Authorization: 'Bearer fixture-token-actor-a', 'Idempotency-Key': 'creation-key' }, timeout: 30_000 });
  expect(mocks.post).toHaveBeenNthCalledWith(2, '/api/v1/inventory/entries', entry, expect.objectContaining({
    headers: { Authorization: 'Bearer fixture-token-actor-a', 'Idempotency-Key': intent.key },
  }));
  expect(mocks.post.mock.calls[2]).toEqual(mocks.post.mock.calls[1]);
  expect(mocks.post).toHaveBeenNthCalledWith(4, '/api/v1/inventory/exits', exit, expect.objectContaining({
    headers: { Authorization: 'Bearer fixture-token-actor-a', 'Idempotency-Key': 'independent-key' },
  }));
});

it('does not dispatch under a different or missing actor or overwrite a bound bearer', async () => {
  mocks.getSession.mockResolvedValueOnce(actor('actor-b')).mockResolvedValueOnce({ data: { session: null }, error: null });
  await registerInventoryEntry(entry, intent);
  await registerInventoryExit(exit, intent);
  expect.soft(mocks.post).not.toHaveBeenCalled();
  mocks.getSession.mockResolvedValueOnce(actor('actor-b'));
  expect((await interceptor({ headers: { Authorization: 'Bearer fixture-token-actor-a' } })).headers.Authorization)
    .toBe('Bearer fixture-token-actor-a');
  expect(mocks.getSession).toHaveBeenCalledTimes(2);
});

it.each([
  ['belongs to another person', actor('actor-b')],
  ['ended', { data: { session: null }, error: null }],
  ['cannot be checked', { ...actor(intent.actor), error: new Error('unusable') }],
])('does not create a product when the session %s', async (_, session) => {
  mocks.getSession.mockResolvedValue(session);
  const product = { nombre: 'Camiseta', precio_unitario: 20, stock_actual: 0, stock_minimo: 0, aplica_iva: true };
  await expect(createProduct(product, 'creation-key', intent.actor)).rejects.toMatchObject({ code: 'ERR_INVENTORY_SESSION' });
  expect(mocks.post).not.toHaveBeenCalled();
});

it('does not dispatch if the replay window expires during session lookup', async () => {
  const lookup = Promise.withResolvers<ReturnType<typeof actor>>();
  mocks.getSession.mockReturnValueOnce(lookup.promise);
  let eligible = true;
  const sending = registerInventoryEntry(entry, { ...intent, isWithinWindow: () => eligible });
  eligible = false;
  lookup.resolve(actor(intent.actor));
  await sending;
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each([
  [{ isAxiosError: true, code: 'ECONNABORTED' }, 'uncertain'],
  [{ isAxiosError: true, response: { status: 503 } }, 'uncertain'],
  [{ isAxiosError: true, response: { status: 409, data: { detail: 'Stock insuficiente' } } }, 'stock'],
  [{ isAxiosError: true, response: { status: 409, data: { detail: 'La clave de idempotencia ya fue utilizada con otro contenido' } } }, 'conflict'],
])('classifies a movement error without returning raw server details (%#)', async (error, result) => {
  mocks.post.mockRejectedValueOnce(error);
  await expect(registerInventoryExit(exit, intent)).resolves.toBe(result);
});

it('releases a first movement when session lookup stalls, without a late POST', async () => {
  vi.useFakeTimers();
  try {
    const slow = Promise.withResolvers<ReturnType<typeof actor>>();
    mocks.getSession.mockReturnValueOnce(slow.promise);
    let outcome: string | undefined;
    const pending = registerInventoryEntry(entry, intent).then((result) => { outcome = result; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outcome).toBe('actor');
    expect(mocks.post).not.toHaveBeenCalled();
    slow.resolve(actor(intent.actor));
    await pending;
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.post).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('releases a stalled replay but preserves its original key, payload and actor', async () => {
  vi.useFakeTimers();
  try {
    mocks.post.mockRejectedValueOnce(new Error('response lost'));
    expect(await startInventoryMovement(intent.actor, { name: 'Camiseta', code: 'PRD-00008' }, { type: 'entrada', payload: entry })).toBe('uncertain');
    const original = mocks.post.mock.calls[0];
    const key = original[2].headers['Idempotency-Key'] as string;
    const slow = Promise.withResolvers<ReturnType<typeof actor>>();
    mocks.getSession.mockReturnValueOnce(slow.promise);
    const pending = retryInventoryMovement(intent.actor, key);
    expect(isInventoryMovementSending(intent.actor)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isInventoryMovementSending(intent.actor)).toBe(false);
    expect(await pending).toBe('actor');
    slow.resolve(actor(intent.actor));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    mocks.post.mockResolvedValueOnce(receipt(entry, 'entrada'));
    expect(await retryInventoryMovement(intent.actor, key)).toBe('confirmed');
    expect(mocks.post.mock.calls[1]).toEqual(original);
  } finally {
    vi.useRealTimers();
  }
});

it('does not confirm an unrelated or malformed receipt', async () => {
  mocks.post.mockResolvedValueOnce({ ...receipt(entry, 'entrada'), data: { id: 99 } });
  expect(await registerInventoryEntry(entry, intent)).toBe('uncertain');
});

it('attaches an access token only when a session exists', async () => {
  mocks.getSession.mockResolvedValueOnce({ data: { session: null } });
  expect((await interceptor({ headers: {} })).headers.Authorization).toBeUndefined();
  mocks.getSession.mockResolvedValueOnce({ data: { session: { access_token: 'fixture-token' } } });
  expect((await interceptor({ headers: {} })).headers.Authorization).toBe('Bearer fixture-token');
});

it('changes a product only with the session of who wrote the change', async () => {
  mocks.put.mockResolvedValue({ data: { id: 8, talla: 'L' } });
  const change = { talla: 'L', esperado: { talla: 'M' } };
  expect(await updateProduct(8, change, 'actor-a')).toEqual({ id: 8, talla: 'L' });
  expect(mocks.put.mock.calls).toEqual([['/api/v1/inventory/items/8', change,
    { headers: { Authorization: 'Bearer fixture-token-actor-a' }, timeout: 30_000 }]]);

  mocks.getSession.mockResolvedValue(actor('actor-b'));
  await expect(updateProduct(8, change, 'actor-a')).rejects.toMatchObject({ code: 'ERR_INVENTORY_SESSION' });
  expect(mocks.put).toHaveBeenCalledTimes(1);
});

it('reads the name and the role of the person', async () => {
  mocks.get.mockResolvedValue({ data: { nombre: 'Rosa', rol: 'Empleado' } });
  expect(await getMe({ actor: 'actor-a', signal: new AbortController().signal })).toEqual({ nombre: 'Rosa', rol: 'Empleado' });
  expect(mocks.get.mock.calls[0][0]).toBe('/api/v1/users/me');
});
