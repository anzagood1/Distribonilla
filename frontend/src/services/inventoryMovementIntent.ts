import { useSyncExternalStore } from 'react';
import type { InventoryEntryCreate, InventoryExitCreate } from '../types/product';
import { registerInventoryEntry, registerInventoryExit, type InventoryDispatch } from './productService';

type Draft =
  | { type: 'entrada'; payload: InventoryEntryCreate }
  | { type: 'salida'; payload: InventoryExitCreate };
type Pending = Readonly<Draft & InventoryDispatch & { phase: 'sending' | 'uncertain' | 'reconcile' }>;
type Activity = { pending?: Pending; revision: number; confirmed: boolean };

// Leave more time than the HTTP timeout before the server can reuse the key.
const REPLAY_WINDOW_MS = (24 * 60 - 1) * 60_000;
const activities = new Map<string, Activity>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

function update(actor: string, pending?: Pending, confirmed = false) {
  const revision = (activities.get(actor)?.revision ?? 0) + Number(confirmed);
  activities.set(actor, { pending, confirmed, revision });
  if (pending) window.addEventListener('beforeunload', warnBeforeUnload);
  else if (![...activities.values()].some((activity) => activity.pending)) {
    window.removeEventListener('beforeunload', warnBeforeUnload);
  }
  listeners.forEach((notify) => notify());
}

export function useInventoryMovement(actor: string | undefined) {
  return useSyncExternalStore(subscribe, () => actor ? activities.get(actor) : undefined);
}

export function isInventoryMovementSending(actor: string) {
  return activities.get(actor)?.pending?.phase === 'sending';
}

async function send(intent: Pending) {
  const { actor } = intent;
  const replay = intent.phase === 'uncertain';
  if (!intent.isWithinWindow()) {
    update(actor, { ...intent, phase: 'reconcile' });
    return 'expired';
  }

  update(actor, { ...intent, phase: 'sending' });
  const outcome = intent.type === 'entrada'
    ? await registerInventoryEntry(intent.payload, intent)
    : await registerInventoryExit(intent.payload, intent);

  if (outcome === 'confirmed') update(actor, undefined, true);
  else if (!replay && (outcome === 'actor' || outcome === 'rejected' || outcome === 'stock')) update(actor);
  else {
    const reconcile = outcome === 'expired' || outcome === 'conflict' || outcome === 'rejected' || outcome === 'stock';
    update(actor, { ...intent, phase: reconcile ? 'reconcile' : 'uncertain' });
  }
  return outcome;
}

export async function startInventoryMovement(actor: string, draft: Draft) {
  if (activities.get(actor)?.pending) return 'busy';
  const wallDeadline = Date.now() + REPLAY_WINDOW_MS;
  const elapsedDeadline = performance.now() + REPLAY_WINDOW_MS;
  const copy = structuredClone(draft);
  Object.freeze(copy.payload);
  return send({
    ...copy, actor, key: crypto.randomUUID(), phase: 'sending',
    isWithinWindow: () => Date.now() < wallDeadline && performance.now() < elapsedDeadline,
  });
}

export function retryInventoryMovement(actor: string, key: string) {
  const pending = activities.get(actor)?.pending;
  if (pending?.key === key && pending.phase === 'uncertain') return send(pending);
}

export function expireInventoryMovement(actor: string, key: string) {
  const pending = activities.get(actor)?.pending;
  if (pending?.key === key && pending.phase === 'uncertain' && !pending.isWithinWindow()) {
    update(actor, { ...pending, phase: 'reconcile' });
  }
}

export function reconcileInventoryMovement(actor: string, key: string) {
  const pending = activities.get(actor)?.pending;
  if (pending?.key === key && pending.phase !== 'sending') update(actor);
}
