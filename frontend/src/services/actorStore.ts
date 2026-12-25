import { useSyncExternalStore } from 'react';

/** Keeps in memory something that each person was writing. It outlives the page and a new sign-in, not a reload. */
export function createActorStore<T>() {
  const values = new Map<string, T>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  return {
    use: (actor: string | undefined) => useSyncExternalStore(subscribe, () => actor ? values.get(actor) : undefined),
    set(actor: string, value: T | undefined) {
      if (value === undefined) values.delete(actor);
      else values.set(actor, value);
      listeners.forEach((notify) => notify());
    },
  };
}
