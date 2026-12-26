import type { ComponentProps } from 'react';
import type { ProductErrors, ProductValues } from '../services/productDraft';
import { Field } from './Field';

type TextValues = Omit<ProductValues, 'stock_actual'> & { readonly stock_actual?: string };

interface ProductFieldsProps {
  /** Without stock_actual its field is not shown. */
  readonly values: TextValues;
  readonly errors: ProductErrors;
  readonly saving: boolean;
  readonly onChange: (change: Partial<ProductValues>) => void;
}

/** The data of a product, the same for a new one and for one that is being edited. */
export function ProductFields({ values, errors, saving, onChange }: ProductFieldsProps) {
  const input = (field: keyof ProductErrors, label: string, props: ComponentProps<'input'> = {}) => (
    <Field id={field} label={label} error={errors[field]}>
      {(control) => (
        <input {...props} {...control} autoComplete="off" value={values[field]} disabled={saving}
          onChange={(event) => onChange({ [field]: event.target.value })} />
      )}
    </Field>
  );

  return (
    <>
      <div className="name-and-size">
        {input('nombre', 'Nombre', { maxLength: 150, required: true })}
        {input('talla', 'Talla (opcional)', { maxLength: 10, placeholder: 'Ej. M o 32' })}
      </div>
      <Field id="descripcion" label="Descripción (opcional)" error={errors.descripcion}>
        {(control) => (
          <textarea {...control} rows={3} maxLength={300} value={values.descripcion} disabled={saving}
            onChange={(event) => onChange({ descripcion: event.target.value })} />
        )}
      </Field>
      <div className="price-and-stock">
        {input('precio_unitario', 'Precio', { inputMode: 'decimal', placeholder: '0.00', required: true })}
        {values.stock_actual !== undefined && input('stock_actual', 'Stock inicial', { inputMode: 'numeric', placeholder: '0' })}
        {input('stock_minimo', 'Stock mínimo', { inputMode: 'numeric', placeholder: '0' })}
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={values.aplica_iva} disabled={saving}
          onChange={(event) => onChange({ aplica_iva: event.target.checked })} />
        Aplica IVA
      </label>
    </>
  );
}
