import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { isAxiosError } from 'axios'
import { supabase, supabaseConfigurationError } from '../utils/supabase'
import { loginWithBackend, type LoginResponse } from '../services/auth'
import { classifyLoginError, getLoginErrorMessage } from '../utils/loginErrors'
import { AuthContext } from './AuthStore'

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(() => Boolean(supabase))

  useEffect(() => {
    if (!supabase) {
      return
    }

    let mounted = true
    let hasAuthEvent = false

    const { data } = supabase.auth.onAuthStateChange((event, nextSession) => {
      // A late startup snapshot cannot replace an auth event we already handled.
      if (!mounted || (event === 'INITIAL_SESSION' && hasAuthEvent)) return
      hasAuthEvent = true
      setSession(nextSession)
      setLoading(false)
    })

    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted || hasAuthEvent) return
      setSession(error ? null : data.session)
      setLoading(false)
    }).catch(() => {
      if (mounted && !hasAuthEvent) setLoading(false)
    })

    return () => {
      mounted = false
      data.subscription.unsubscribe()
    }
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const fallback = getLoginErrorMessage('unexpected', 'es')
    if (!supabase) {
      return { error: supabaseConfigurationError ?? fallback }
    }
    let result: LoginResponse

    try {
      result = await loginWithBackend(email, password)
    } catch (error) {
      if (!isAxiosError(error)) return { error: fallback }
      const status = error.response?.status
      return {
        error: getLoginErrorMessage(classifyLoginError(status, error.code), 'es'),
        unanswered: status === undefined || status === 502 || status === 504,
      }
    }

    if (
      typeof result?.access_token !== 'string' || !result.access_token ||
      typeof result?.refresh_token !== 'string' || !result.refresh_token
    ) {
      return { error: fallback }
    }

    try {
      const { error } = await supabase.auth.setSession({
        access_token: result.access_token,
        refresh_token: result.refresh_token,
      })
      return { error: error ? fallback : null }
    } catch {
      return { error: fallback }
    }
  }, [])

  const logout = useCallback(async () => {
    if (!supabase) return { error: supabaseConfigurationError ?? null }
    const { error } = await supabase.auth.signOut()
    if (!error) setSession(null)
    return { error: error?.message ?? null }
  }, [])

  const value = useMemo(() => ({
    session,
    user: session?.user ?? null,
    loading,
    configurationError: supabaseConfigurationError,
    login,
    logout,
  }), [session, loading, login, logout])

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  )
}