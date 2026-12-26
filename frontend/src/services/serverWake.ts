import axios, { isAxiosError } from 'axios';
import { useEffect, useState } from 'react';
import { apiBaseUrl } from './api';

export type ServerWait = 'waking' | 'offline';

/** The session could not be renewed because Supabase did not answer. */
export const SESSION_NETWORK_ERROR = 'ERR_SESSION_NETWORK';
/** The session of the browser ended or is of another person: nothing was sent. */
export const SESSION_CHANGED = 'ERR_INVENTORY_SESSION';

/** How long a read may wait for its answer: a host that holds it while the server starts still delivers it. */
export const WAKE_LIMIT_MS = 90_000;
const SLOW_AFTER_MS = 5_000;
const RETRY_EVERY_MS = 4_000;
const NO_ANSWER = new Set(['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT']);

// While the server starts, its host answers 502 without CORS: the browser only sees a network error.
function isServerAsleep(error: unknown) {
  if (!isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === undefined ? NO_ANSWER.has(error.code ?? '') : status === 502 || status === 504;
}

function isSessionUnreachable(error: unknown) {
  return isAxiosError(error) && error.code === SESSION_NETWORK_ERROR;
}

/** This website is on another host. If it does not answer either, the connection is the problem. */
async function hasInternet() {
  if (!navigator.onLine) return false;
  try {
    await fetch('/favicon.svg', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    return true;
  } catch {
    return false;
  }
}

/** Explains the wait when an answer takes long. The request goes on; call the result when it ends. */
function explainIfSlow(onWait: (wait: ServerWait) => void) {
  let ended = false;
  const explain = async () => {
    const online = await hasInternet();
    if (!ended) onWait(online ? 'waking' : 'offline');
  };
  const timer = setTimeout(() => void explain(), SLOW_AFTER_MS);
  return () => {
    ended = true;
    clearTimeout(timer);
  };
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, RETRY_EVERY_MS);
    window.addEventListener('online', done);
    signal.addEventListener('abort', done);
  });
}

/** Repeats a read while the server wakes up. Never use it for a request that writes. */
export async function retryWhileAsleep<T>(
  read: () => Promise<T>, signal: AbortSignal, onWait: (wait: ServerWait) => void,
): Promise<T> {
  let deadline = performance.now() + WAKE_LIMIT_MS;
  for (;;) {
    const answered = explainIfSlow((wait) => { if (!signal.aborted) onWait(wait); });
    try {
      return await read().finally(answered);
    } catch (error) {
      const asleep = isServerAsleep(error);
      if (signal.aborted || !(asleep || isSessionUnreachable(error))) throw error;
      const online = await hasInternet();
      if (signal.aborted || (online && (!asleep || performance.now() >= deadline))) throw error;
      // The limit counts from the moment there is internet.
      if (!online) deadline = performance.now() + WAKE_LIMIT_MS;
      onWait(online ? 'waking' : 'offline');
      await pause(signal);
      if (signal.aborted) throw error;
    }
  }
}

/**
 * Starts waking the server up and says why it is not ready yet.
 * After each sign-in without an answer it checks again, and says when the server is ready for another one.
 */
export function useServerWake(unanswered = 0, sending = false) {
  const [wait, setWait] = useState<ServerWait | 'ready' | null>(null);
  const [slow, setSlow] = useState<ServerWait | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (result: 'ready' | null) => { if (!signal.aborted) setWait(result); };
    const ping = () => axios.get(apiBaseUrl + '/health', { signal, timeout: WAKE_LIMIT_MS });
    void retryWhileAsleep(ping, signal, setWait).then(() => finish(unanswered > 0 ? 'ready' : null), () => finish(null));
    return () => controller.abort();
  }, [unanswered]);

  useEffect(() => {
    if (!sending) return;
    const answered = explainIfSlow(setSlow);
    return () => {
      answered();
      setSlow(null);
    };
  }, [sending]);

  return slow ?? wait;
}
