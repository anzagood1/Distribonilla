import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import axios, { AxiosError, isAxiosError } from 'axios';
import type {
  Category,
  InventoryEntryCreate,
  InventoryExitCreate,
  InventoryMovement,
  InventorySummary,
  Product,
  ProductChange,
  ProductCreate,
} from '../types/product';
import { supabase } from '../utils/supabase';
import { apiBaseUrl } from './api';
import { SESSION_CHANGED, SESSION_NETWORK_ERROR, WAKE_LIMIT_MS } from './serverWake';

const api = axios.create({
  baseURL: apiBaseUrl,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use(async (config) => {
  if (supabase && !config.headers.Authorization) {
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
  }
  return config;
});

export type InventoryRead = Readonly<{ actor: string; signal: AbortSignal }>;

async function authorizeRead({ actor, signal }: InventoryRead) {
  const auth = await supabase?.auth.getSession();
  const session = auth?.data.session;
  // An expired token that could not be renewed offline is a connection problem, not a denial.
  if (isAuthRetryableFetchError(auth?.error)) throw new AxiosError('Network Error', SESSION_NETWORK_ERROR);
  if (!actor || auth?.error || session?.user?.id !== actor || !session.access_token?.trim() ||
      (session.expires_at !== undefined && session.expires_at <= Date.now() / 1000)) {
    throw new AxiosError('Inventory session unavailable', SESSION_CHANGED);
  }

  // As for movements, the interceptor skips lookup when the validated bearer is supplied.
  // A server that is waking up may leave the request without an answer, hence the timeout.
  return { signal, headers: { Authorization: 'Bearer ' + session.access_token }, timeout: WAKE_LIMIT_MS };
}

export async function getProducts(
  read: InventoryRead, scope: 'all' | 'low-stock' = 'all',
): Promise<Product[]> {
  const path = scope === 'low-stock' ? '/api/v1/inventory/items/low-stock/' : '/api/v1/inventory/items/';
  const request = await authorizeRead(read);
  const products = (await api.get<Product[]>(path, request)).data;
  // The API returns 100 rows per page.
  for (let page = products; page.length === 100;) {
    page = (await api.get<Product[]>(path, { ...request, params: { skip: products.length } })).data;
    products.push(...page);
  }
  return products;
}

/** The role decides what is shown. The permission is always of the server. */
export async function getMe(read: InventoryRead): Promise<{ nombre: string | null; rol: string | null }> {
  return (await api.get('/api/v1/users/me', await authorizeRead(read))).data;
}

export async function getSummary(read: InventoryRead): Promise<InventorySummary> {
  return (await api.get<InventorySummary>('/api/v1/inventory/summary', await authorizeRead(read))).data;
}

/** An older server does not have this address: it is the same as having no categories. */
export async function getCategories(read: InventoryRead): Promise<Category[]> {
  const request = await authorizeRead(read);
  try {
    return (await api.get<Category[]>('/api/v1/inventory/categories', request)).data;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return [];
    throw error;
  }
}

export async function getProduct(read: InventoryRead, productId: number): Promise<Product> {
  return (await api.get<Product>(`/api/v1/inventory/items/${productId}`, await authorizeRead(read))).data;
}

/**
 * The token to write with, only while the session is of who wrote the data: another tab may have changed it.
 * A session that takes more than 5 seconds to answer does not count.
 */
async function tokenToWrite(actor: string) {
  if (!supabase) return;
  const lookup = supabase.auth.getSession();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The HTTP timeout starts only after a usable session has been found.
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 5_000);
  });
  const auth = await Promise.race([lookup, deadline])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  const session = auth?.data.session;
  if (!auth?.error && session?.user?.id === actor && session.access_token) return session.access_token;
}

/** Sending the same product with the same key again never creates it twice. */
export async function createProduct(product: ProductCreate, key: string, actor: string): Promise<Product> {
  const token = await tokenToWrite(actor);
  if (!token) throw new AxiosError('Inventory session unavailable', SESSION_CHANGED);
  const response = await api.post<Product>('/api/v1/inventory/items/', product, {
    headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': key }, timeout: 30_000,
  });

  return response.data;
}

/** Sending the same change again is safe: the server recognizes that it is already there. */
export async function updateProduct(productId: number, change: ProductChange, actor: string): Promise<Product> {
  const token = await tokenToWrite(actor);
  if (!token) throw new AxiosError('Inventory session unavailable', SESSION_CHANGED);
  return (await api.put<Product>(`/api/v1/inventory/items/${productId}`, change, {
    headers: { Authorization: 'Bearer ' + token }, timeout: 30_000,
  })).data;
}

export type InventoryDispatch = Readonly<{
  actor: string;
  key: string;
  isWithinWindow: () => boolean;
}>;

async function postMovement(
  route: 'entries' | 'exits', payload: InventoryEntryCreate, intent: InventoryDispatch
) {
  const token = await tokenToWrite(intent.actor);
  if (!token) return 'actor';
  if (!intent.isWithinWindow()) return 'expired';

  try {
    const { status, data } = await api.post<InventoryMovement>('/api/v1/inventory/' + route, payload, {
      headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': intent.key },
      timeout: 15_000,
    });
    const kind = route === 'entries' ? 'entrada' : 'salida';
    const receiptMatches = status === 201 && Number.isSafeInteger(data?.id) && data.id > 0 &&
      data.tipo === kind && data.producto_id === payload.producto_id &&
      data.cantidad === payload.cantidad && data.motivo === payload.motivo &&
      data.notas === (payload.notas ?? null);
    return receiptMatches ? 'confirmed' : 'uncertain';
  } catch (error) {
    const response = isAxiosError(error) ? error.response : undefined;
    if (response?.status === 409) {
      return response.data?.detail === 'Stock insuficiente' ? 'stock' : 'conflict';
    }
    if (response?.status === 401 || response?.status === 403) return 'actor';
    if (response?.status === 404 || response?.status === 422) return 'rejected';
    return 'uncertain';
  }
}

export function registerInventoryEntry(entry: InventoryEntryCreate, intent: InventoryDispatch) {
  return postMovement('entries', entry, intent);
}

export function registerInventoryExit(exit: InventoryExitCreate, intent: InventoryDispatch) {
  return postMovement('exits', exit, intent);
}

export async function getRecentMovements(read: InventoryRead, productId: number): Promise<InventoryMovement[]> {
  const response = await api.get<InventoryMovement[]>(`/api/v1/inventory/items/${productId}/movements`, {
    ...await authorizeRead(read), params: { order: 'desc', limit: 3 },
  });
  return response.data;
}

export async function getProductMovements(
  read: InventoryRead,
  productId: number,
  fromDate?: string,
  toDate?: string
): Promise<InventoryMovement[]> {
  const response = await api.get<InventoryMovement[]>(
    `/api/v1/inventory/items/${productId}/movements`,
    {
      ...await authorizeRead(read),
      params: {
        from_date: fromDate || undefined,
        to_date: toDate || undefined,
      },
    }
  );
  return response.data;
}
