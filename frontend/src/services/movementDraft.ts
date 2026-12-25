import type { InventoryMovement } from '../types/product';
import { createActorStore } from './actorStore';

export type MovementDraft = Readonly<{
  productId: number;
  type: InventoryMovement['tipo'];
  quantity: string;
  reason: string;
  notes: string;
}>;

export function newMovementDraft(productId: number, type: MovementDraft['type']): MovementDraft {
  return { productId, type, quantity: '1', reason: type === 'salida' ? 'merma' : '', notes: '' };
}

export function isWritten(draft: MovementDraft) {
  const { quantity, reason, notes } = newMovementDraft(draft.productId, draft.type);
  return draft.quantity !== quantity || draft.reason !== reason || draft.notes !== notes;
}

export const movementDrafts = createActorStore<MovementDraft>();
