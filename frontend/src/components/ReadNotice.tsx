import { Link } from 'react-router-dom';
import {
  inventoryAccessDenied, inventoryConnectionHelp, inventoryServiceUnavailable, inventorySessionRequired,
  type ReadStatus,
} from '../auth/useAuthorizedInventoryRead';

interface ReadNoticeProps {
  readonly status: ReadStatus;
  /** What could not be read, for a failure without a better explanation. */
  readonly failure: string;
  readonly onRetry: () => void;
}

/** Explains why there is nothing to show yet and what to do. */
export function ReadNotice({ status, failure, onRetry }: ReadNoticeProps) {
  const notices: Partial<Record<ReadStatus, readonly [title: string, help?: string]>> = {
    waking: ['El servidor está despertando.', 'Puede tardar cerca de un minuto. Los datos aparecerán solos.'],
    offline: ['No tienes internet.', 'Revisa tu conexión. Los datos aparecerán cuando vuelva.'],
    missing: ['Este producto no existe.', 'Búscalo en la lista por su código o su nombre.'],
    denied: [inventoryAccessDenied],
    unavailable: [inventoryServiceUnavailable],
    'no-session': [inventorySessionRequired],
    error: [failure, inventoryConnectionHelp],
  };
  const notice = notices[status];
  if (!notice) return null;
  const [title, help] = notice;

  return (
    <div className="notice" role="alert">
      <strong>{title}</strong>
      {help && <p>{help}</p>}
      {status === 'waking' && <div className="waiting-bar" />}
      {status === 'missing' && <Link className="secondary-button" to="/productos">Ver los productos</Link>}
      {status !== 'waking' && status !== 'missing' && (
        <button type="button" className="secondary-button" onClick={onRetry}>Reintentar</button>
      )}
    </div>
  );
}
