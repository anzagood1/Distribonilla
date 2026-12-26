import { useEffect } from 'react';
import { useAuthorizedInventoryRead, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { createActorStore } from '../services/actorStore';
import { getCategories } from '../services/productService';
import type { Category } from '../types/product';

const lists = createActorStore<Category[]>();
const none: Category[] = [];

/** Without a list to choose from it is empty: nothing about categories is shown or sent. */
export function useCategories(needed = true): Category[] {
  const authorization = useInventoryAuthorization();
  const actor = authorization?.actor;
  const { data } = useAuthorizedInventoryRead(authorization, needed ? getCategories : null, 0);
  const last = lists.use(actor);
  // If a later read fails, who already chose a category does not lose it.
  useEffect(() => { if (actor && data) lists.set(actor, data); }, [actor, data]);
  return data ?? last ?? none;
}
