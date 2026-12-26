import { useEffect, useRef } from 'react';
import type { Blocker } from 'react-router-dom';

interface LeaveDialogProps {
  readonly blocker: Extract<Blocker, { state: 'blocked' }>;
  readonly saving: boolean;
  /** Without anything written, ProductCatalog continues to the chosen page. */
  readonly onDiscard: () => void;
}

/** Asks before leaving a product with something written. While it is being saved, only waits. */
export function LeaveDialog({ blocker, saving, onDiscard }: LeaveDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);

  return (
    <dialog ref={dialog} className="leave-dialog" aria-labelledby="leave-title" onClose={() => blocker.reset()}>
      <h2 id="leave-title">{saving ? 'Se está guardando el movimiento' : '¿Descartar lo que escribiste?'}</h2>
      <p>{saving ? 'Al terminar irás a la página que elegiste.' : 'El movimiento todavía no se guardó.'}</p>
      <div className="actions">
        <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>
          {saving ? 'Quedarme aquí' : 'Seguir editando'}
        </button>
        {!saving && (
          <button type="button" className="danger-button" onClick={onDiscard}>Descartar</button>
        )}
      </div>
    </dialog>
  );
}
