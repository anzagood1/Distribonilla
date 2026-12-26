import { isAxiosError } from 'axios';
import { useContext, useEffect, useMemo, useState } from 'react';
import type { InventoryRead } from '../services/productService';
import { retryWhileAsleep, SESSION_CHANGED, type ServerWait } from '../services/serverWake';
import { AuthContext } from '../auth/AuthStore';

type Authorization = Readonly<{ actor: string }>;
type ReadResult<T> =
  | { status: 'ready'; data: T }
  | { status: 'idle' | 'no-session' | 'loading' | 'denied' | 'missing' | 'unavailable' | 'error' | ServerWait; data: null };
export type ReadStatus = ReadResult<unknown>['status'];

export const inventoryAccessDenied = 'Esta sesión no está autorizada para consultar el inventario.';
export const inventoryConnectionHelp = 'Comprueba la conexión con el servidor e inténtalo de nuevo.';
export const inventoryServiceUnavailable = 'El servicio no está disponible en este momento. Inténtalo de nuevo en unos minutos.';
export const inventorySessionRequired = 'Inicia sesión para consultar el inventario.';

export function useInventoryAuthorization(): Authorization | null {
  const auth = useContext(AuthContext);
  const session = auth?.session;
  const token = session?.access_token;
  const actor = !auth?.loading && token && session.user.id === auth?.user?.id
    ? auth?.user?.id : undefined;

  // Returning to the tab yields a new Session with the same token; only a new user or token revokes reads.
  // The opaque read authority retains the actor ID, never the session or its credentials.
  return useMemo(() => actor && token ? { actor } : null, [actor, token]);
}

type ReadRequest<T> = Readonly<{ authorization: Authorization; read: (scope: InventoryRead) => Promise<T>; actor: string }>;
type Settled<T> = { request: ReadRequest<T>; result: ReadResult<T> };

/** Reading the same thing again with the same session keeps the last data in view. */
function keepsData<T>(settled: Settled<T> | null, { authorization, read }: ReadRequest<T>) {
  return settled?.result.status === 'ready' && settled.request.authorization === authorization && settled.request.read === read;
}

export function useAuthorizedInventoryRead<T>(
  authorization: Authorization | null,
  read: ((scope: InventoryRead) => Promise<T>) | null,
  revision: string | number,
): ReadResult<T> & { refreshing: boolean } {
  const request = useMemo(
    () => authorization && read ? { authorization, read, revision, actor: authorization.actor } : null,
    [authorization, read, revision],
  );
  const [settled, setSettled] = useState<Settled<T> | null>(null);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    void retryWhileAsleep(
      () => request.read({ actor: request.actor, signal }), signal,
      (status) => setSettled((last) => status === 'waking' && keepsData(last, request)
        ? last : { request, result: { status, data: null } }),
    ).then(
      (data) => {
        if (!signal.aborted) setSettled({ request, result: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        controller.abort();
        const code = isAxiosError(error) ? error.response?.status : undefined;
        const denied = code === 401 || code === 403 ||
          (isAxiosError(error) && error.code === SESSION_CHANGED);
        const failures: Partial<Record<number, 'missing' | 'unavailable'>> = { 404: 'missing', 503: 'unavailable' };
        const failure = failures[code ?? 0] ?? 'error';
        setSettled({
          request,
          result: { status: denied ? 'denied' : failure, data: null },
        });
      },
    );
    return () => controller.abort();
  }, [request]);

  if (!authorization) return { status: 'no-session', data: null, refreshing: false };
  if (!request) return { status: 'idle', data: null, refreshing: false };
  // Render against the current request even before React runs effect cleanup.
  if (settled?.request === request) return { ...settled.result, refreshing: false };
  if (settled && keepsData(settled, request)) return { ...settled.result, refreshing: true };
  return { status: 'loading', data: null, refreshing: true };
}
