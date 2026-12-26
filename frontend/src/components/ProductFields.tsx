import type { ComponentProps } from 'react';
import type { ProductErrors, ProductValues } from '../services/productDraft';
import type { Category } from '../types/product';
import { Field } from './Field';

type TextValues = Omit<ProductValues, 'stock_actual'> & { readonly stock_actual?: string };

interface ProductFieldsProps {
  /** Without stock_actual its field is not shown. */
  readonly values: TextValues;
  /** Without categories to choose from, its field is not shown. */
  readonly categories: Category[];
  readonly errors: ProductErrors;
  readonly saving: boolean;
  readonly onChange: (change: Partial<ProductValues>) => void;
}

/** The data of a product, the same for a new one and for one that is being edited. */
export function ProductFields({ values, categories, errors, saving, onChange }: ProductFieldsProps) {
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
      {categories.length > 0 && (
        <Field id="categoria_id" label="Categoría (opcional)" error={errors.categoria_id}>
          {(control) => (
            <select {...control} value={values.categoria_id} disabled={saving}
              onChange={(event) => onChange({ categoria_id: event.target.value })}>
              <option value="">Sin categoría</option>
              {categories.map(({ id, nombre }) => <option key={id} value={id}>{nombre}</option>)}
              {/* Otherwise the browser would show "Sin categoría". */}
              {values.categoria_id && !categories.some(({ id }) => String(id) === values.categoria_id) && (
                <option value={values.categoria_id}>Otra categoría</option>
              )}
            </select>
          )}
        </Field>
      )}
      <label className="checkbox">
        <input type="checkbox" checked={values.aplica_iva} disabled={saving}
          onChange={(event) => onChange({ aplica_iva: event.target.checked })} />
        Aplica IVA
      </label>
    </>
  );
}
