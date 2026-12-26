import { useEffect, useRef, useState } from 'react';
import { explainChange } from '../services/productEdit';
import { updateProduct } from '../services/productService';
import type { Product } from '../types/product';
import { productCount, productTitle } from '../utils/products';
import { LeaveDialog } from './LeaveDialog';

interface ActiveSwitchProps {
  readonly actor: string;
  readonly product: Product;
  /** It has a movement that nobody has confirmed. */
  readonly pending: boolean;
  readonly onChange: (product: Product, notice: string) => void;
}

/** Deactivates a product or activates it again. Nothing is deleted. */
export function ActiveSwitch({ actor, product, pending, onChange }: ActiveSwitchProps) {
  const { activo, stock_actual } = product;
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  // The question had the focus and is gone.
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (sending && document.activeElement === document.body) button.current?.focus(); }, [sending]);

  const send = async () => {
    if (sending) return;
    setAsking(false);
    setFailure(undefined);
    setSending(true);
    try {
      const saved = await updateProduct(product.id, { activo: !activo, esperado: { activo, stock_actual } }, actor);
      onChange(saved, activo ? 'Producto desactivado.' : 'Producto reactivado.');
    } catch (error) {
      const { message, current } = explainChange(error);
      if (current) onChange(current, '');
      setFailure(message ?? 'No se guardó: este producto cambió. Revisa cómo está ahora e inténtalo de nuevo.');
    } finally {
      setSending(false);
    }
  };

  const verb = activo ? 'Desactivar' : 'Reactivar';
  const left = stock_actual > 0 ? `Todavía ${stock_actual === 1 ? 'queda' : 'quedan'} ${productCount(stock_actual)} en bodega. ` : '';
  return (
    <div className="active-switch">
      {/* The same button for both: it keeps the focus. */}
      <button ref={button} type="button" className="plain-button" disabled={pending} onClick={() => activo ? setAsking(true) : void send()}>
        {sending ? 'Guardando…' : `${verb} producto`}
      </button>
      {failure && <p className="form-error" role="alert">{failure}</p>}
      {asking && (
        <LeaveDialog title={`¿Desactivar ${productTitle(product)}?`}
          text={`${left}No se podrán registrar entradas ni salidas. Su historial se conserva y puedes reactivarlo cuando quieras.`}
          stay="Cancelar" onStay={() => setAsking(false)} discard="Desactivar" onDiscard={() => void send()} />
      )}
    </div>
  );
}
