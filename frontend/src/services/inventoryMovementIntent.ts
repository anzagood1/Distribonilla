import { useSyncExternalStore } from 'react';
import type { InventoryEntryCreate, InventoryExitCreate } from '../types/product';
import { registerInventoryEntry, registerInventoryExit, type InventoryDispatch } from './productService';

type Draft =
  | { type: 'entrada'; payload: InventoryEntryCreate }
  | { type: 'salida'; payload: InventoryExitCreate };
/** How the person knows the product. It is never sent. */
type Label = Readonly<{ name: string; code: string }>;
export type MovementIntent = Readonly<Draft & InventoryDispatch & {
  product: Label;
  phase: 'sending' | 'uncertain' | 'reconcile';
  replay: boolean;
}>;
type Activity = { pending?: MovementIntent; confirmed?: MovementIntent; revision: number };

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

/** A new revision makes the pages read the stock again. */
function update(actor: string, pending?: MovementIntent, confirmed?: MovementIntent, changed = Boolean(confirmed)) {
  const revision = (activities.get(actor)?.revision ?? 0) + Number(changed);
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

async function send(intent: MovementIntent) {
  const { actor } = intent;
  const replay = intent.phase === 'uncertain';
  if (!intent.isWithinWindow()) {
    update(actor, { ...intent, phase: 'reconcile' });
    return 'expired';
  }

  update(actor, { ...intent, phase: 'sending', replay });
  const outcome = intent.type === 'entrada'
    ? await registerInventoryEntry(intent.payload, intent)
    : await registerInventoryExit(intent.payload, intent);

  if (outcome === 'confirmed') update(actor, undefined, intent);
  else if (!replay && (outcome === 'actor' || outcome === 'rejected' || outcome === 'stock')) {
    update(actor, undefined, undefined, outcome !== 'actor');
  }
  else {
    const reconcile = outcome === 'expired' || outcome === 'conflict' || outcome === 'rejected' || outcome === 'stock';
    update(actor, { ...intent, phase: reconcile ? 'reconcile' : 'uncertain' });
  }
  return outcome;
}

export async function startInventoryMovement(actor: string, product: Label, draft: Draft) {
  if (activities.get(actor)?.pending) return 'busy';
  const wallDeadline = Date.now() + REPLAY_WINDOW_MS;
  const elapsedDeadline = performance.now() + REPLAY_WINDOW_MS;
  const copy = structuredClone(draft);
  Object.freeze(copy.payload);
  return send({
    ...copy, actor, product, key: crypto.randomUUID(), phase: 'sending', replay: false,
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
  if (pending?.key === key && pending.phase !== 'sending') update(actor, undefined, undefined, true);
}

export function forgetConfirmedMovement(actor: string) {
  const activity = activities.get(actor);
  if (activity?.confirmed) update(actor, activity.pending);
}
