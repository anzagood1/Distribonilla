import { createContext } from 'react'
import type { Session, User } from '@supabase/supabase-js'

export interface AuthContextValue {
  session: Session | null
  user: User | null
  loading: boolean
  configurationError: string | null
  /** There was a session in this browser and nobody closed it on purpose. */
  ended: boolean
  /** Unanswered: the server did not say anything about the sign-in, it may be waking up. */
  login: (email: string, password: string) => Promise<{ error: string | null; unanswered?: boolean }>
  logout: () => Promise<{ error: string | null }>
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined)