import { useEffect, useRef, useState } from 'react';
import { LogOut, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';

const LOGOUT_ERROR = 'No fue posible cerrar sesión. Intenta nuevamente.';

/** On a wide screen, a button to sign out. On a phone, the account opens and shows it. */
export function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', closeWithEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('keydown', closeWithEscape);
    };
  }, [open]);

  if (!user) return null;

  const handleLogout = async () => {
    setError(null);
    setSigningOut(true);
    try {
      const result = await logout();
      if (result.error) {
        setError(LOGOUT_ERROR);
        return;
      }
      await navigate('/login', { replace: true });
      setOpen(false);
    } catch {
      setError(LOGOUT_ERROR);
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="account" ref={menuRef}>
      <button type="button" className="account-toggle" aria-label="Cuenta" aria-expanded={open}
        aria-controls="account-panel" ref={toggleRef} onClick={() => setOpen((value) => !value)}>
        <UserRound size={24} aria-hidden="true" />
      </button>
      <div id="account-panel" className={open ? 'account-panel account-open' : 'account-panel'}>
        <span className="account-email">{user.email}</span>
        <button type="button" className="account-logout" onClick={handleLogout} disabled={signingOut}>
          <LogOut size={20} aria-hidden="true" />{signingOut ? 'Cerrando sesión...' : 'Cerrar sesión'}
        </button>
      </div>
      {error && <div className="account-error" role="alert">{error}</div>}
    </div>
  );
}
