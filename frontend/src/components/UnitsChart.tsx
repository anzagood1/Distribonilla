import type { CSSProperties } from 'react';
import type { InventorySummary } from '../types/product';
import { formatDay } from '../utils/format';

function Units({ value, most, kind }: Readonly<{ value: number; most: number; kind: 'entries' | 'exits' }>) {
  return (
    <td>
      <span className="units-value">{value}</span>
      <span className={`units-bar units-${kind}`} style={{ '--share': value / most } as CSSProperties} />
    </td>
  );
}

/** A table whose cells also draw their value. Every bar uses the same scale. */
export function UnitsChart({ days, labelledBy }: Readonly<{ days: InventorySummary['dias']; labelledBy: string }>) {
  const most = Math.max(...days.flatMap(({ entradas, salidas }) => [entradas, salidas]));
  if (most === 0) return <p className="muted">No hubo entradas ni salidas en estos 7 días.</p>;
  const names = ['Hoy', 'Ayer'];

  return (
    <table className="units-chart" aria-labelledby={labelledBy}>
      <thead>
        <tr><th scope="col">Día</th><th scope="col">Entradas</th><th scope="col">Salidas</th></tr>
      </thead>
      <tbody>
        {days.toReversed().map(({ fecha, entradas, salidas }, index) => (
          <tr key={fecha}>
            <th scope="row">{names[index] ?? formatDay(fecha)}</th>
            <Units value={entradas} most={most} kind="entries" />
            <Units value={salidas} most={most} kind="exits" />
          </tr>
        ))}
      </tbody>
    </table>
  );
}
