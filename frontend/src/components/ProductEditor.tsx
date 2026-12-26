import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useLeaveWarning } from '../hooks/useLeaveWarning';
import {
  differences, explainChange, isEdited, productEdits, rebase, toChange, validateEdit, whatWasSeen, type ProductEdit,
} from '../services/productEdit';
import type { ProductErrors, ProductValues } from '../services/productDraft';
import { updateProduct } from '../services/productService';
import type { Category, Product } from '../types/product';
import { LeaveDialog } from './LeaveDialog';
import { ProductFields } from './ProductFields';

interface ProductEditorProps {
  readonly actor: string;
  readonly edit: ProductEdit;
  readonly categories: Category[];
  /** Without a product, there was nothing to save. */
  readonly onSaved: (product?: Product) => void;
  readonly onDiscard: () => void;
}

type Failure = { message?: string; changes?: string[]; fields?: ProductErrors };

export function ProductEditor({ actor, edit, categories, onSaved, onDiscard }: ProductEditorProps) {
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [cancelling, setCancelling] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const saving = Boolean(edit.saving);
  const withCategory = categories.length > 0;
  const errors = { ...failure?.fields, ...(submitted ? validateEdit(edit) : {}) };

  useLeaveWarning(saving || isEdited(edit));
  // It starts in the name. After a failure, in the first field to correct or in the explanation.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>(failure ? '[aria-invalid="true"], .form-error' : 'input')?.focus();
  }, [failure]);

  const change = (values: Partial<ProductValues>) => {
    productEdits.set(actor, { ...edit, values: { ...edit.values, ...values } });
    // What the server rejected was the previous value.
    const [field] = Object.keys(values) as (keyof ProductErrors)[];
    if (failure?.fields?.[field]) setFailure({ ...failure, fields: { ...failure.fields, [field]: undefined } });
  };

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setSubmitted(true);
    if (Object.keys(validateEdit(edit)).length > 0) return setFailure({});
    const changes = toChange(edit, withCategory);
    if (Object.keys(changes).length === 0) {
      productEdits.set(actor, undefined);
      return onSaved();
    }

    productEdits.set(actor, { ...edit, saving: true });
    try {
      const product = await updateProduct(edit.original.id, { ...changes, esperado: whatWasSeen(edit.original, withCategory) }, actor);
      productEdits.set(actor, undefined);
      onSaved(product);
    } catch (error) {
      const { current, unanswered, ...reason } = explainChange(error);
      productEdits.set(actor, current ? rebase(edit, current) : { ...edit, unanswered: unanswered ?? edit.unanswered });
      setFailure(current ? {
        message: 'No se guardó: este producto cambió mientras lo editabas. Ahora tiene:', changes: differences(edit.original, current, categories),
      } : reason);
    }
  };

  return (
    <>
      <form ref={form} className="product-form" aria-labelledby="edit-title" onSubmit={save} noValidate>
        <div>
          <h3 id="edit-title">Editar producto</h3>
          <p className="muted">El código no se puede cambiar. El stock cambia con las entradas y salidas.</p>
        </div>
        <ProductFields values={edit.values} categories={categories} errors={errors} saving={saving} onChange={change} />
        {failure?.message && (
          <div className="form-error" role="alert" tabIndex={-1}>
            <p>{failure.message}</p>
            {failure.changes && (
              <>
                <ul>{failure.changes.map((line) => <li key={line}>{line}</li>)}</ul>
                <p>Lo que escribiste sigue aquí. Revísalo y guarda otra vez.</p>
              </>
            )}
          </div>
        )}
        <div className="actions">
          <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
          <button type="button" className="plain-button" disabled={saving}
            onClick={() => { if (isEdited(edit)) setCancelling(true); else onDiscard(); }}>
            Cancelar
          </button>
        </div>
      </form>
      {cancelling && (
        <LeaveDialog title="¿Descartar lo que escribiste?" text="Los cambios del producto todavía no se guardaron."
          stay="Seguir editando" onStay={() => setCancelling(false)} discard="Descartar" onDiscard={onDiscard} />
      )}
    </>
  );
}
