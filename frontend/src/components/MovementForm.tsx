import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useLeaveWarning } from '../hooks/useLeaveWarning';
import { startInventoryMovement } from '../services/inventoryMovementIntent';
import { isWritten, movementDrafts, type MovementDraft } from '../services/movementDraft';
import type { InventoryExitCreate, Product } from '../types/product';
import { productTitle } from '../utils/products';
import { Field } from './Field';

interface MovementFormProps {
  readonly actor: string;
  readonly draft: MovementDraft;
  readonly product: Product;
  readonly saving: boolean;
}

// PostgreSQL stores quantities and stock as 32-bit integers.
const MAX_STOCK = 2_147_483_647;
const exitReasons: Record<InventoryExitCreate['motivo'], string> = { merma: 'Merma', daño: 'Daño', ajuste: 'Ajuste' };
const failures: Partial<Record<string, string>> = {
  stock: 'No se guardó: el stock cambió mientras escribías. Revisa la cantidad.',
  actor: 'No se envió el movimiento. Comprueba tu conexión y tu sesión.',
  rejected: 'No se guardó el movimiento. Revisa los datos y que el producto siga activo.',
};

function quantityError({ type, quantity }: MovementDraft, stock: number) {
  const amount = Number(quantity);
  if (!/^\s*\d+\s*$/.test(quantity) || amount === 0) return 'Escribe una cantidad entera mayor que cero.';
  if (type === 'salida' && amount > stock) {
    return stock === 1 ? 'Solo hay 1 unidad disponible.' : `Solo hay ${stock} unidades disponibles.`;
  }
  if (type === 'entrada' && amount > MAX_STOCK - stock) return `Puedes agregar como máximo ${MAX_STOCK - stock} unidades.`;
}

export function MovementForm({ actor, draft, product, saving }: MovementFormProps) {
  const { type, quantity, reason, notes } = draft;
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<string>();
  const formRef = useRef<HTMLFormElement>(null);
  const isEntry = type === 'entrada';
  const amount = Number(quantity);
  const invalidQuantity = quantityError(draft, product.stock_actual);
  const invalidReason = reason.trim() ? undefined : 'Indica el motivo de la entrada.';

  useLeaveWarning(isWritten(draft));
  // It starts in the quantity, and returns there when it could not be saved.
  useEffect(() => { formRef.current?.querySelector('input')?.focus(); }, [failure]);

  const change = (field: Partial<MovementDraft>) => {
    setFailure(undefined);
    movementDrafts.set(actor, { ...draft, ...field });
  };

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (invalidQuantity || invalidReason) {
      event.currentTarget.querySelector<HTMLElement>(invalidQuantity ? 'input' : '[name="reason"]')?.focus();
      return;
    }

    setFailure(undefined);
    const movement = { producto_id: product.id, cantidad: amount, notas: notes.trim() || null };
    const outcome = await startInventoryMovement(
      actor, { name: productTitle(product), code: product.codigo },
      isEntry ? { type, payload: { ...movement, motivo: reason.trim() } }
        : { type, payload: { ...movement, motivo: reason as InventoryExitCreate['motivo'] } },
    );
    if (outcome === 'busy') return;
    // Without a failure it was saved, or the notice of the pending movement takes over.
    if (failures[outcome]) setFailure(failures[outcome]);
    else movementDrafts.set(actor, undefined);
  };

  return (
    <form ref={formRef} className="movement-form" aria-labelledby="movement-title" onSubmit={save} noValidate>
      <h3 id="movement-title">Registrar {type}</h3>
      <Field id="movement-quantity" label="Cantidad" error={submitted || quantity ? invalidQuantity : undefined}>
        {(control) => (
          <input {...control} inputMode="numeric" autoComplete="off" value={quantity} disabled={saving} required
            onChange={(event) => change({ quantity: event.target.value })} />
        )}
      </Field>
      <Field id="movement-reason" label="Motivo" error={submitted ? invalidReason : undefined}>
        {(control) => isEntry ? (
          <input {...control} name="reason" maxLength={500} placeholder="Ej. Compra o devolución" value={reason}
            disabled={saving} required onChange={(event) => change({ reason: event.target.value })} />
        ) : (
          <select {...control} name="reason" value={reason} disabled={saving}
            onChange={(event) => change({ reason: event.target.value })}>
            {Object.entries(exitReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}
      </Field>
      <Field id="movement-notes" label="Notas (opcional)">
        {(control) => (
          <textarea {...control} rows={2} maxLength={2000} value={notes} disabled={saving}
            onChange={(event) => change({ notes: event.target.value })} />
        )}
      </Field>
      <p className="movement-result" aria-live="polite">
        {!invalidQuantity && `El stock pasará de ${product.stock_actual} a ${product.stock_actual + (isEntry ? amount : -amount)}.`}
      </p>
      {failure && <p className="form-error" role="alert">{failure}</p>}
      <div className="actions">
        <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Guardando…' : `Guardar ${type}`}</button>
        <button type="button" className="plain-button" disabled={saving}
          onClick={() => movementDrafts.set(actor, undefined)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
