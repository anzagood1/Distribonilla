import { ChevronRight, Package, PackagePlus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { usePage } from '../hooks/usePage';

const tasks = [
  { to: '/productos', label: 'Ver productos', help: 'Busca un producto, revisa su stock y su historial.', Icon: Package },
  { to: '/productos/nuevo', label: 'Nuevo producto', help: 'Agrega un producto al inventario.', Icon: PackagePlus },
];

export function HomePage() {
  const { user } = useAuth();
  const heading = usePage('Inicio');

  return (
    <div className="home">
      <h1 ref={heading} tabIndex={-1}>¡Bienvenido al sistema!</h1>
      {user?.email && <p className="home-account">Sesión iniciada como <strong>{user.email}</strong></p>}
      <ul className="card home-tasks">
        {tasks.map(({ to, label, help, Icon }) => (
          <li key={to}>
            <Link to={to}>
              <Icon size={28} aria-hidden="true" />
              <span><strong>{label}</strong><span>{help}</span></span>
              <ChevronRight size={22} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
