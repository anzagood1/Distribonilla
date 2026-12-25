import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { X } from 'lucide-react';
import {
  isInventoryMovementSending,
  startInventoryMovement,
} from '../services/inventoryMovementIntent';
import type {
  InventoryExitCreate,
  Product,
} from '../types/product';

export type InventoryAdjustmentType = 'entrada' | 'salida';

interface InventoryAdjustmentDialogProps {
  readonly product: Product | undefined;
  readonly type: InventoryAdjustmentType;
  readonly onClose: () => void;
  readonly actor: string;
  readonly saving: boolean;
}

// PostgreSQL stores quantities and stock as 32-bit integers.
const MAX_STOCK = 2_147_483_647;

function isExitReason(reason: string): reason is InventoryExitCreate['motivo'] {
  return reason === 'merma' || reason === 'daño' || reason === 'ajuste';
}

function getValidationError(
  type: InventoryAdjustmentType,
  amount: number,
  stock: number,
  reason: string
): string | null {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return 'Ingresa una cantidad entera mayor que cero.';
  }
  if (type === 'salida' && amount > stock) {
    return `Solo hay ${stock} unidades disponibles.`;
  }
  if (type === 'entrada' && amount > MAX_STOCK - stock) {
    return `Puedes agregar como máximo ${MAX_STOCK - stock} unidades.`;
  }
  if (type === 'entrada' && !reason.trim()) {
    return 'Indica el motivo de la entrada.';
  }
  return null;
}

function InventoryAdjustmentDialog({
  product,
  type,
  onClose,
  actor,
  saving,
}: InventoryAdjustmentDialogProps) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState(type === 'salida' ? 'ajuste' : '');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);

  const ready = product !== undefined;
  useEffect(() => {
    dialogRef.current?.showModal();
    // showModal() moves the focus to the first control, the close button.
    quantityRef.current?.focus();
  }, [ready]);

  // Keep the draft, never the old stock or its validation feedback, during revalidation.
  if (!product) {
    if (error) setError('');
    return null;
  }

  const submitAdjustment = async (): Promise<void> => {
    const amount = Number(quantity);
    const validationError = getValidationError(
      type,
      amount,
      product.stock_actual,
      reason
    );
    if (validationError) {
      setError(validationError);
      return;
    }

    const movement = { producto_id: product.id, cantidad: amount, notas: notes.trim() || null };
    const draft = type === 'entrada'
      ? { type, payload: { ...movement, motivo: reason.trim() } }
      : isExitReason(reason) ? { type, payload: { ...movement, motivo: reason } } : null;
    if (!draft) {
      setError('Selecciona un motivo válido para la salida.');
      return;
    }

    setError('');
    const outcome = await startInventoryMovement(actor, draft);
    if (outcome === 'busy') return;
    if (outcome === 'stock') setError('Stock insuficiente.');
    else if (outcome === 'actor') setError('No se envió el movimiento. Comprueba tu conexión y tu sesión.');
    else if (outcome === 'rejected') setError('No se pudo registrar el movimiento. Revisa los datos.');
    else onClose();
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitAdjustment();
  };

  const title = type === 'entrada' ? 'Aumentar stock' : 'Disminuir stock';

  return (
    <dialog
      ref={dialogRef}
      className="inventory-adjustment-dialog"
      aria-labelledby="inventory-adjustment-title"
      onClose={onClose}
      onCancel={(event) => { if (isInventoryMovementSending(actor)) event.preventDefault(); }}
    >
      <header className="inventory-adjustment-header">
        <div>
          <span className="eyebrow">Inventario</span>
          <h2 id="inventory-adjustment-title">{title}</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Cerrar"
          onClick={onClose}
          disabled={saving}
        >
          <X size={18} />
        </button>
      </header>

      <p className="inventory-adjustment-product">
        {product.nombre} · Stock actual: <strong>{product.stock_actual}</strong>
      </p>

      <div role="status">{saving ? 'Guardando movimiento…' : null}</div>
      <form className="inventory-adjustment-form" onSubmit={handleSubmit} noValidate>
        <label htmlFor="inventory-adjustment-quantity">
          <span className="inventory-adjustment-label">Cantidad</span>
          <input
            ref={quantityRef}
            id="inventory-adjustment-quantity"
            type="number"
            min="1"
            max={type === 'salida' ? product.stock_actual : MAX_STOCK - product.stock_actual}
            step="1"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            required
            disabled={saving}
          />
        </label>

        {type === 'entrada' ? (
          <label htmlFor="inventory-adjustment-reason">
            <span className="inventory-adjustment-label">Motivo</span>
            <input
              id="inventory-adjustment-reason"
              type="text"
              maxLength={500}
              disabled={saving}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ej. Compra o devolución"
              required
            />
          </label>
        ) : (
          <label htmlFor="inventory-adjustment-reason">
            <span className="inventory-adjustment-label">Motivo</span>
            <select
              id="inventory-adjustment-reason"
              disabled={saving}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            >
              <option value="ajuste">Ajuste</option>
              <option value="merma">Merma</option>
              <option value="daño">Daño</option>
            </select>
          </label>
        )}

        <label htmlFor="inventory-adjustment-notes">
          <span className="inventory-adjustment-label">Notas (opcional)</span>
          <textarea
            id="inventory-adjustment-notes"
            maxLength={2000}
            disabled={saving}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={3}
          />
        </label>

        {error && <p className="inventory-adjustment-error" role="alert">{error}</p>}

        <div className="inventory-adjustment-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onClose}
            disabled={saving}
          >
            Cancelar
          </button>
          <button type="submit" className="primary-button" disabled={saving}>
            {saving ? 'Guardando…' : title}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export default InventoryAdjustmentDialog;
