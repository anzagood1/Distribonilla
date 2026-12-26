import type { Session } from '@supabase/supabase-js'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AxiosError } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '../../src/App'

const mocks = vi.hoisted(() => ({ health: vi.fn(), loginWithBackend: vi.fn(), setSession: vi.fn() }))
vi.mock('axios', async (original) => {
  const axios = await original<typeof import('axios')>()
  return { ...axios, default: { ...axios.default, get: mocks.health } }
})
vi.mock('../../src/services/auth', () => ({ loginWithBackend: mocks.loginWithBackend }))
vi.mock('../../src/utils/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: (callback: typeof onAuthChange) => {
        onAuthChange = callback
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
      setSession: mocks.setSession,
    },
  },
  supabaseConfigurationError: null,
}))

let onAuthChange: (event: string, session: Session) => void
const tokens = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600 }
const waking = 'El servidor está despertando. Puede tardar cerca de un minuto.'
const ready = 'El servidor ya está listo. Presiona Ingresar.'
const lost = 'No se pudo conectar. Inténtalo de nuevo.'
const wrong = 'Correo o contraseña incorrectos.'
const asleep = () => new AxiosError('Network Error', 'ERR_NETWORK')
const answered = (status: number) => Object.assign(new AxiosError('Rejected'), { response: { status } })
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
/** Every message about the connection or the sign-in that is on the screen. */
const messages = () => [waking, ready, lost, wrong, 'No fue posible iniciar sesión.'].filter((text) => screen.queryByText(text))

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.stubGlobal('fetch', async () => new Response())
  mocks.health.mockRejectedValue(asleep())
  mocks.loginWithBackend.mockRejectedValue(asleep())
  mocks.setSession.mockImplementation(async () => {
    onAuthChange('SIGNED_IN', { ...tokens, user: { id: 'fixture', email: 'user@example.com' } } as Session)
    return { error: null }
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function open() {
  render(<MemoryRouter initialEntries={['/login']}><App /></MemoryRouter>)
  await wait(0)
  fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'user@example.com' } })
  fireEvent.change(screen.getByLabelText('Contraseña', { selector: 'input' }), { target: { value: 'fixture' } })
}
async function press() {
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }))
  await wait(0)
}

it.each([
  ['the browser sees no answer', asleep],
  ['the host answers 502', () => answered(502)],
])('shows one message while the server wakes up when %s, says when it is ready and never sends the password by itself', async (_, error) => {
  mocks.loginWithBackend.mockRejectedValue(error())
  await open()
  await press()
  expect(messages()).toEqual([waking])
  await wait(30_000)
  expect(messages()).toEqual([waking])

  mocks.health.mockResolvedValue({})
  await wait(5_000)
  expect(messages()).toEqual([ready])
  await wait(60_000)
  expect(mocks.loginWithBackend).toHaveBeenCalledTimes(1)

  mocks.loginWithBackend.mockResolvedValue(tokens)
  await press()
  expect(screen.getByRole('heading', { name: /bienvenido/i })).toBeTruthy()
  expect(mocks.loginWithBackend).toHaveBeenCalledTimes(2)
})

it('checks the server again when it fell asleep with the page open', async () => {
  mocks.health.mockResolvedValue({})
  await open()
  await wait(60_000)
  expect(messages()).toEqual([])
  mocks.health.mockRejectedValue(asleep())
  await press()
  expect(messages()).toEqual([waking])
  mocks.health.mockResolvedValue({})
  await wait(5_000)
  expect(messages()).toEqual([ready])
})

it('says it after 5 seconds when the sign-in has no answer, and enters with that same request', async () => {
  mocks.health.mockResolvedValue({})
  const held = Promise.withResolvers<typeof tokens>()
  mocks.loginWithBackend.mockReturnValue(held.promise)
  await open()
  await press()
  await wait(4_900)
  expect(messages()).toEqual([])
  await wait(200)
  expect(messages()).toEqual([waking])
  await wait(25_000)
  expect(mocks.loginWithBackend).toHaveBeenCalledTimes(1)
  await act(async () => held.resolve(tokens))
  await wait(0)
  expect(screen.getByRole('heading', { name: /bienvenido/i })).toBeTruthy()
})

it('forgets the notice of a sign-in that ended while the connection was being checked', async () => {
  mocks.health.mockResolvedValue({})
  const checking = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', () => checking.promise)
  const held = Promise.withResolvers<typeof tokens>()
  mocks.loginWithBackend.mockReturnValue(held.promise)
  await open()
  await press()
  await wait(5_100)
  await act(async () => held.reject(answered(401)))
  await act(async () => checking.resolve(new Response()))
  await wait(0)
  expect(messages()).toEqual([wrong])
  fireEvent.change(screen.getByLabelText('Contraseña', { selector: 'input' }), { target: { value: 'other' } })
  expect(messages()).toEqual([])
})

it('shows only what the server answered, also when it had just woken up', async () => {
  await open()
  mocks.loginWithBackend.mockRejectedValue(answered(401))
  await press()
  expect(messages()).toEqual([wrong])

  mocks.loginWithBackend.mockRejectedValue(asleep())
  mocks.health.mockResolvedValue({})
  await press()
  expect(messages()).toEqual([ready])
  mocks.loginWithBackend.mockRejectedValue(answered(401))
  await press()
  expect(messages()).toEqual([wrong])
  fireEvent.change(screen.getByLabelText('Contraseña', { selector: 'input' }), { target: { value: 'other' } })
  expect(messages()).toEqual([])
})

it('does not say that it is ready when it never answered', async () => {
  await open()
  await press()
  await wait(100_000)
  expect(messages()).toEqual([lost])
})
