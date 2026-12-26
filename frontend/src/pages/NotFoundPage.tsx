import { Link } from 'react-router-dom';
import { usePage } from '../hooks/usePage';

export function NotFoundPage() {
  const heading = usePage('Página no encontrada');
  return (
    <div className="card message-card">
      <h1 ref={heading} tabIndex={-1}>Esta página no existe</h1>
      <p>Puede que la dirección esté mal escrita o que la página haya cambiado de lugar.</p>
      <div className="actions">
        <Link className="primary-button" to="/productos">Ir a Productos</Link>
        <Link className="secondary-button" to="/home">Ir a Inicio</Link>
      </div>
    </div>
  );
}
