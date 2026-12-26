import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { LoaderCircle } from 'lucide-react'
import { returnPath } from '../utils/returnPath'
import { useAuth } from './useAuth'

function CheckingSession() {
  return (
    <div className="auth-loading" role="status">
      <LoaderCircle className="spin" size={28} aria-hidden="true" />Comprobando sesión...
    </div>
  )
}

export function ProtectedRoute() {
  const { session, loading } = useAuth()
  const location = useLocation()

  if (loading) return <CheckingSession />

  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }

  return <Outlet />
}

export function PublicOnlyRoute() {
  const { session, loading } = useAuth()
  const { state } = useLocation()

  if (loading) return <CheckingSession />

  return session ? <Navigate to={returnPath(state)} replace /> : <Outlet />
}
