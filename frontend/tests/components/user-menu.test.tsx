import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UserMenu } from '../../src/components/UserMenu'

const mocks = vi.hoisted(() => ({ logout: vi.fn(), navigate: vi.fn() }))

vi.mock('../../src/auth/useAuth', () => ({
  useAuth: () => ({ user: { email: 'user@example.com' }, logout: mocks.logout }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }))

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

async function signOut() {
  render(<UserMenu />)
  fireEvent.click(screen.getByRole('button', { name: 'Abrir menú de usuario' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar sesión' }))
  })
}

async function expectRetryableError() {
  expect((await screen.findByRole('alert')).textContent).toBe('No fue posible cerrar sesión. Intenta nuevamente.')
  expect((screen.getByRole('menuitem', { name: 'Cerrar sesión' }) as HTMLButtonElement).disabled).toBe(false)
  expect(document.body.textContent).not.toContain('INTERNAL_FIXTURE')
}

it('goes to the login page and closes the menu after signing out', async () => {
  mocks.logout.mockResolvedValue({ error: null })
  await signOut()

  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/login', { replace: true })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
})

it('stays on the page and reports a sign-out that returned an error', async () => {
  mocks.logout.mockResolvedValue({ error: 'INTERNAL_FIXTURE_LOGOUT' })
  await signOut()

  await expectRetryableError()
  expect(mocks.navigate).not.toHaveBeenCalled()
})

it('restores the button after a rejected sign-out and clears the error on retry', async () => {
  mocks.logout.mockRejectedValueOnce(new Error('INTERNAL_FIXTURE_LOGOUT')).mockResolvedValue({ error: null })
  await signOut()

  await expectRetryableError()
  expect(mocks.navigate).not.toHaveBeenCalled()

  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar sesión' }))
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(mocks.navigate).toHaveBeenCalledTimes(1)
})

it('handles a rejected navigation promise', async () => {
  mocks.logout.mockResolvedValue({ error: null })
  mocks.navigate.mockRejectedValue(new Error('INTERNAL_FIXTURE_NAVIGATION'))
  await signOut()

  await expectRetryableError()
})
