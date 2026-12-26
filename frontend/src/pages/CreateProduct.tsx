import { isAxiosError } from 'axios';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { inventoryServiceUnavailable, useInventoryAuthorization } from '../auth/useAuthorizedInventoryRead';
import { Field } from '../components/Field';
import { LeaveDialog } from '../components/LeaveDialog';
import { useLeaveWarning } from '../hooks/useLeaveWarning';
import { usePage } from '../hooks/usePage';
import {
  newProductDraft, productDrafts, toProduct, validateProduct, wholeNumberError, type ProductDraft, type ProductErrors,
} from '../services/productDraft';
import { createProduct } from '../services/productService';
import { SESSION_CHANGED } from '../services/serverWake';

// The server forgets a key after 24 hours. Leave more time than the request may take.
const KEY_WINDOW_MS = (24 * 60 - 1) * 60_000;

const rejectedFields: Required<ProductErrors> = {
  nombre: 'Usa un nombre de hasta 150 caracteres.',
  descripcion: 'Usa una descripción más corta.',
  precio_unitario: 'Escribe un precio mayor que cero, con hasta dos decimales.',
  talla: 'Usa una talla de hasta 10 caracteres.',
  stock_actual: wholeNumberError,
  stock_minimo: wholeNumberError,
};

type Failure = {
  fields?: ProductErrors;
  message?: string;
  unanswered?: boolean;
  /** The server looked for the key: it is known whether an earlier attempt created the product. */
  resolved?: boolean;
  renewKey?: boolean;
};

/** Unconfirmed: an earlier attempt had no answer. */
function explain(error: unknown, unconfirmed: boolean): Failure {
  const invalid = { message: 'No se pudo crear el producto. Revisa los datos e inténtalo de nuevo.' };
  if (!isAxiosError<{ detail?: unknown }>(error)) return invalid;
  if (error.code === SESSION_CHANGED) {
    const sent = 'No se envió: tu sesión terminó o en este navegador entró otra persona.';
    return {
      message: unconfirmed
        ? `${sent} Todavía no sabemos si el primer envío creó el producto. Vuelve a iniciar sesión con tu cuenta y presiona Reintentar: no se creará dos veces.`
        : `${sent} Vuelve a iniciar sesión con tu cuenta, lo que escribiste seguirá aquí.`,
    };
  }
  const { status, data } = error.response ?? {};
  if (status === 401 || status === 403) {
    return unconfirmed ? {
      message: 'Tu sesión terminó o no tiene permiso, y todavía no sabemos si el primer envío creó el producto. Vuelve a iniciar sesión y presiona Reintentar: no se creará dos veces.',
    } : { message: 'No se guardó: tu sesión terminó o no tiene permiso. Vuelve a iniciar sesión, lo que escribiste seguirá aquí.' };
  }
  if (status === 409) {
    return data?.detail === 'Ya existe un producto con ese código'
      ? { message: 'No se guardó: el código que tocaba ya estaba en uso. Presiona Crear producto otra vez y se usará el siguiente.', resolved: true }
      : { message: 'El producto ya se había creado con los datos del primer envío. Búscalo en la lista antes de crear otro.', resolved: true, renewKey: true };
  }
  if (status === 422) {
    const rejected: { loc?: unknown[] }[] = Array.isArray(data?.detail) ? data.detail : [];
    const fields = Object.fromEntries(Object.entries(rejectedFields).filter(
      ([field]) => rejected.some(({ loc }) => loc?.[1] === field)));
    return Object.keys(fields).length > 0 ? { fields } : invalid;
  }
  if (status === 503) {
    return {
      message: unconfirmed
        ? 'El servicio no está disponible en este momento, y todavía no sabemos si el primer envío creó el producto. Reintenta en unos minutos: no se creará dos veces.'
        : inventoryServiceUnavailable,
    };
  }
  return {
    message: 'El servidor no respondió y no sabemos si se creó. Puedes reintentar: no se creará dos veces.', unanswered: true,
  };
}

function CreateProduct() {
  const navigate = useNavigate();
  const heading = usePage('Nuevo producto');
  const actor = useInventoryAuthorization()?.actor;
  const [empty] = useState(newProductDraft);
  const stored = productDrafts.use(actor);
  const draft = stored ?? empty;
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const form = useRef<HTMLFormElement>(null);
  const errors = { ...failure?.fields, ...(submitted ? withoutEmpty(validateProduct(draft)) : {}) };

  useLeaveWarning(stored !== undefined);
  // After a failure, the focus goes to the first field to correct or to the explanation.
  useEffect(() => {
    if (failure) form.current?.querySelector<HTMLElement>('[aria-invalid="true"], .form-error')?.focus();
  }, [failure]);

  const store = (value: ProductDraft | undefined) => { if (actor) productDrafts.set(actor, value); };
  const change = (field: keyof ProductErrors, value: string) => {
    store({ ...draft, [field]: value });
    // What the server rejected was the previous value.
    if (failure?.fields?.[field]) setFailure({ fields: { ...failure.fields, [field]: undefined } });
  };

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current || !actor) return;
    setSubmitted(true);
    if (Object.keys(withoutEmpty(validateProduct(draft))).length > 0) {
      setFailure({});
      return;
    }
    if (draft.unansweredSince && Date.now() - draft.unansweredSince > KEY_WINDOW_MS) {
      store({ ...draft, key: crypto.randomUUID(), unansweredSince: undefined });
      setFailure({ message: 'Pasó más de un día desde el primer envío. Mira en la lista si el producto ya existe antes de crearlo otra vez.' });
      return;
    }

    sending.current = true;
    setSaving(true);
    setCancelling(false);
    setFailure(undefined);
    const unansweredSince = draft.unansweredSince ?? Date.now();
    store({ ...draft, unansweredSince });
    try {
      const { id } = await createProduct(toProduct(draft), draft.key, actor);
      store(undefined);
      await navigate(`/productos/${id}`, { replace: true, state: { created: id } });
    } catch (error) {
      const next = explain(error, draft.unansweredSince !== undefined);
      const before = next.resolved ? undefined : draft.unansweredSince;
      store({
        ...draft,
        key: next.renewKey ? crypto.randomUUID() : draft.key,
        unansweredSince: next.unanswered ? unansweredSince : before,
      });
      setFailure(next);
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };

  const input = (field: keyof ProductErrors, label: string, props: React.ComponentProps<'input'> = {}) => (
    <Field id={field} label={label} error={errors[field]}>
      {(control) => (
        <input {...props} {...control} autoComplete="off" value={draft[field]} disabled={saving}
          onChange={(event) => change(field, event.target.value)} />
      )}
    </Field>
  );

  return (
    <div className="card form-card">
      <Link className="back-link" to="/productos">Volver a productos</Link>
      <h1 ref={heading} tabIndex={-1}>Nuevo producto</h1>
      <form ref={form} className="product-form" onSubmit={save} noValidate>
        <div className="name-and-size">
          {input('nombre', 'Nombre', { maxLength: 150, required: true })}
          {input('talla', 'Talla (opcional)', { maxLength: 10, placeholder: 'Ej. M o 32' })}
        </div>
        <Field id="descripcion" label="Descripción (opcional)" error={errors.descripcion}>
          {(control) => (
            <textarea {...control} rows={3} maxLength={300} value={draft.descripcion} disabled={saving}
              onChange={(event) => change('descripcion', event.target.value)} />
          )}
        </Field>
        <div className="price-and-stock">
          {input('precio_unitario', 'Precio', { inputMode: 'decimal', placeholder: '0.00', required: true })}
          {input('stock_actual', 'Stock inicial', { inputMode: 'numeric', placeholder: '0' })}
          {input('stock_minimo', 'Stock mínimo', { inputMode: 'numeric', placeholder: '0' })}
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={draft.aplica_iva} disabled={saving}
            onChange={(event) => store({ ...draft, aplica_iva: event.target.checked })} />
          Aplica IVA
        </label>
        {failure?.message && <p className="form-error" role="alert" tabIndex={-1}>{failure.message}</p>}
        <div className="actions">
          <button type="submit" className="primary-button" disabled={saving}>
            {saving ? 'Guardando…' : draft.unansweredSince ? 'Reintentar' : 'Crear producto'}
          </button>
          <Link className="plain-button" to="/productos" onClick={(event) => {
            if (!draft.unansweredSince) return store(undefined);
            // Its key is what prevents a second product.
            event.preventDefault();
            setCancelling(true);
          }}>Cancelar</Link>
        </div>
      </form>
      {cancelling && draft.unansweredSince && (
        <LeaveDialog title={saving ? 'Se está guardando el producto' : 'Quizá este producto ya se creó'}
          text={saving ? 'Espera la respuesta del servidor para no crearlo dos veces.'
            : 'El servidor no respondió al primer envío. Si lo descartas y lo creas otra vez, podrías tener dos iguales. Sigue aquí para reintentar sin duplicarlo, o descártalo y búscalo en la lista.'}
          stay="Seguir aquí" onStay={() => setCancelling(false)} discard="Descartar e ir a la lista"
          onDiscard={saving ? undefined : () => {
            store(undefined);
            void navigate('/productos');
          }} />
      )}
    </div>
  );
}

const withoutEmpty = (errors: ProductErrors): ProductErrors =>
  Object.fromEntries(Object.entries(errors).filter(([, message]) => message));

export default CreateProduct;
