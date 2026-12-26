import { useLayoutEffect, useRef, useState, type SubmitEvent } from 'react'
import { Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import logo from '../assets/logo.svg'
import { useAuth } from '../auth/useAuth'
import { Field } from '../components/Field'
import { usePage } from '../hooks/usePage'
import { useServerWake } from '../services/serverWake'
import { getLoginErrorMessage } from '../utils/loginErrors'
import { validateLogin, type LoginValidationResult } from '../utils/loginValidation'
import { returnPath } from '../utils/returnPath'

const waitMessages = {
  waking: 'El servidor está despertando. Puede tardar cerca de un minuto.',
  offline: 'No tienes internet. Revisa tu conexión.',
  ready: 'El servidor ya está listo. Presiona Ingresar.',
}

export function LoginPage() {
  const { login, configurationError, ended } = useAuth()
  const navigate = useNavigate()
  const { state } = useLocation()
  const heading = usePage('Iniciar sesión')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Sign-ins without an answer, and whether the last one was so.
  const [unanswered, setUnanswered] = useState(0)
  const [lost, setLost] = useState(false)
  const wait = useServerWake(unanswered, submitting)
  const [fieldErrors, setFieldErrors] = useState<LoginValidationResult['errors']>({})
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)

    const { elements } = event.currentTarget
    const emailInput = elements.namedItem('email')
    const validated = validateLogin({ email, password }, {
      locale: 'es',
      emailValidity: emailInput instanceof HTMLInputElement ? emailInput.validity : undefined,
    })
    setFieldErrors(validated.errors)
    const invalid = validated.errors.email ? emailInput : validated.errors.password && elements.namedItem('password')
    if (invalid) {
      if (invalid instanceof HTMLElement) invalid.focus()
      return
    }

    setSubmitting(true)
    setLost(false)
    try {
      const result = await login(validated.email, validated.password)
      if (!mounted.current) return

      if (result.error) {
        setError(result.error)
        if (result.unanswered) {
          setLost(true)
          setUnanswered((count) => count + 1)
        }
        return
      }

      await navigate(returnPath(state), { replace: true })
    } catch {
      if (mounted.current) setError(getLoginErrorMessage('unexpected', 'es'))
    } finally {
      if (mounted.current) setSubmitting(false)
    }
  }

  // One message at a time. What the server answered comes first, then the wait, then the lost connection.
  const answered = error !== null && !lost
  const notice = wait === null || answered || (wait === 'ready' && !lost) ? null : waitMessages[wait]

  // Without internet the session may still be good: the notice of the connection explains it.
  const sessionEnded = ended && wait !== 'offline'

  return (
    <div className="login-page">
      <div className="login-brand" aria-hidden="true"><img src={logo} alt="" /></div>
      <main className="login-main">
        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <header>
            <h1 ref={heading} tabIndex={-1} aria-describedby="login-reason">Iniciar sesión</h1>
            <p id="login-reason" className={sessionEnded ? 'session-ended' : undefined}>
              {sessionEnded ? 'Tu sesión terminó. Ingresa para continuar.' : 'Entra a DistriBonilla con tu correo.'}
            </p>
          </header>
          {configurationError && (
            <div className="form-error" role="alert">{configurationError}</div>
          )}

          <Field id="login-email" label="Correo electrónico" error={fieldErrors.email}>
            {(control) => (
              <input {...control} name="email" type="email" autoComplete="email" value={email}
                onChange={(event) => {
                  setEmail(event.target.value)
                  setFieldErrors((current) => ({ ...current, email: undefined }))
                  setError(null)
                }}
                placeholder="nombre@ejemplo.com" required disabled={submitting} />
            )}
          </Field>

          <Field id="login-password" label="Contraseña" error={fieldErrors.password}>
            {(control) => (
              <div className="password-field">
                <input {...control} name="password" type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password" value={password}
                  onChange={(event) => {
                    setPassword(event.target.value)
                    setFieldErrors((current) => ({ ...current, password: undefined }))
                    setError(null)
                  }}
                  placeholder="Ingresa tu contraseña" required disabled={submitting} />
                <button type="button" className="password-toggle"
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  onClick={() => setShowPassword((visible) => !visible)}
                  disabled={submitting}>
                  {showPassword ? <EyeOff size={22} aria-hidden="true" /> : <Eye size={22} aria-hidden="true" />}
                </button>
              </div>
            )}
          </Field>

          {error && !notice && <div className="form-error" role="alert">{error}</div>}

          <button type="submit" className="primary-button login-submit" disabled={submitting}>
            {submitting ? <><LoaderCircle className="spin" size={20} aria-hidden="true" />Ingresando...</> : 'Ingresar'}
          </button>
          <p className="login-wait" aria-live="polite">{notice}</p>
        </form>
      </main>
    </div>
  )
}
