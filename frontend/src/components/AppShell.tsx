import { House, Package } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import logo from '../assets/logo.svg';
import { MovementNotice } from './MovementNotice';
import { UserMenu } from './UserMenu';

// A new section is one more line here. Five fit on the smallest phone.
const sections = [
  { to: '/home', label: 'Inicio', Icon: House },
  { to: '/productos', label: 'Productos', Icon: Package },
];

export function AppShell() {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#contenido">Saltar al contenido</a>
      <header className="app-header">
        <Link to="/home" className="app-brand">
          <img src={logo} alt="" width={32} height={32} />DistriBonilla
        </Link>
        <nav className="app-nav" aria-label="Principal">
          {sections.map(({ to, label, Icon }) => (
            <NavLink key={to} to={to}><Icon size={22} aria-hidden="true" />{label}</NavLink>
          ))}
        </nav>
        <UserMenu />
      </header>
      <main id="contenido" className="app-main" tabIndex={-1}>
        <MovementNotice />
        <Outlet />
      </main>
    </div>
  );
}
