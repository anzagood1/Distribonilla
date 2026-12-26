import { useEffect, useRef } from 'react';

interface LeaveDialogProps {
  readonly title: string;
  readonly text: string;
  readonly stay: string;
  readonly onStay: () => void;
  readonly discard: string;
  /** Without it the person can only wait. */
  readonly onDiscard: (() => void) | undefined;
}

/** Asks before losing something that was written or sent, or before deactivating a product. */
export function LeaveDialog({ title, text, stay, onStay, discard, onDiscard }: LeaveDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);

  return (
    <dialog ref={dialog} className="leave-dialog" aria-labelledby="leave-title" onClose={onStay}>
      <h2 id="leave-title">{title}</h2>
      <p>{text}</p>
      <div className="actions">
        <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>{stay}</button>
        {onDiscard && <button type="button" className="danger-button" onClick={onDiscard}>{discard}</button>}
      </div>
    </dialog>
  );
}
