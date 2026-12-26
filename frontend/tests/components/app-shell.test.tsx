import type { Session } from '@supabase/supabase-js';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../../src/App';
import { ErrorBoundary } from '../../src/components/ErrorBoundary';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  setSession: vi.fn(),
  signOut: vi.fn(),
  loginWithBackend: vi.fn(),
  getProducts: vi.fn(),
  getSummary: vi.fn(),
}));

vi.mock('../../src/utils/supabase', () => ({
  supabase: { auth: mocks },
  supabaseConfigurationError: null,
}));
vi.mock('../../src/services/auth', () => ({ loginWithBackend: mocks.loginWithBackend }));
vi.mock('../../src/services/serverWake', () => ({
  useServerWake: () => null,
  retryWhileAsleep: (read: () => unknown) => read(),
}));
vi.mock('../../src/services/productService', () => ({
  getProducts: mocks.getProducts, getSummary: mocks.getSummary, getCategories: async () => [],
}));

const session = {
  access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 3600,
  user: { id: 'fixture-user', email: 'user@example.com' },
} as Session;
let onAuthChange: (event: string, value: Session | null) => void;

function open(...entries: string[]) {
  const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: entries });
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue({ data: { session }, error: null });
  mocks.onAuthStateChange.mockImplementation((callback: typeof onAuthChange) => {
    onAuthChange = callback;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
  mocks.setSession.mockImplementation(async () => {
    onAuthChange('SIGNED_IN', session);
    return { error: null };
  });
  mocks.signOut.mockImplementation(async () => {
    onAuthChange('SIGNED_OUT', null);
    return { error: null };
  });
  mocks.getProducts.mockResolvedValue([]);
  mocks.getSummary.mockReturnValue(new Promise(() => {}));
});
afterEach(cleanup);

it('offers the sections as links and marks the current one', async () => {
  const router = open('/home');
  const nav = within(await screen.findByRole('navigation', { name: 'Principal' }));
  expect(nav.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Inicio', '/home'], ['Productos', '/productos'],
  ]);
  expect(nav.getByRole('link', { current: 'page' }).textContent).toBe('Inicio');

  fireEvent.click(nav.getByRole('link', { name: 'Productos' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy();
  expect(router.state.location.pathname).toBe('/productos');
  expect(nav.getByRole('link', { current: 'page' }).textContent).toBe('Productos');
});

it('has one main region that the first link of the page skips to', async () => {
  open('/home');
  const main = await screen.findByRole('main');
  const first = document.querySelector('a, button');
  expect(first?.textContent).toBe('Saltar al contenido');
  expect(first?.getAttribute('href')).toBe('#' + main.id);
  expect(main.tabIndex).toBe(-1);
});

it('names every page in the tab and moves the focus to the heading only after navigating', async () => {
  open('/home');
  await screen.findByRole('heading', { level: 1 });
  await waitFor(() => expect(document.title).toBe('Inicio | DistriBonilla'));
  expect(document.activeElement).toBe(document.body);

  fireEvent.click(screen.getByRole('link', { name: 'Productos' }));
  const heading = await screen.findByRole('heading', { level: 1, name: 'Productos' });
  await waitFor(() => expect(document.title).toBe('Productos | DistriBonilla'));
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

it('explains an unknown address and offers a way out', async () => {
  open('/no-existe');
  expect(await screen.findByRole('heading', { level: 1, name: 'Esta página no existe' })).toBeTruthy();
  await waitFor(() => expect(document.title).toBe('Página no encontrada | DistriBonilla'));
  fireEvent.click(screen.getByRole('link', { name: 'Ir a Productos' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Productos' })).toBeTruthy();
});

it('replaces a broken page with a message and a way out', () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const Broken = () => { throw new Error('PRIVATE_FIXTURE'); };
    render(<ErrorBoundary><Broken /></ErrorBoundary>);
    expect(screen.getByRole('alert').textContent).toContain('Algo falló en esta página');
    expect(document.body.textContent).not.toContain('PRIVATE_FIXTURE');
    expect(screen.getByRole('link', { name: 'Ir a Inicio' }).getAttribute('href')).toBe('/home');
    expect(screen.getByRole('button', { name: 'Recargar la página' })).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});

async function signIn() {
  mocks.loginWithBackend.mockResolvedValue({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' });
  fireEvent.change(await screen.findByLabelText('Correo electrónico'), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText('Contraseña', { selector: 'input' }), { target: { value: 'fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }));
}

it('returns to the requested address, with its search, after signing in', async () => {
  mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
  const router = open('/productos?q=polo&filtro=bajo');
  await signIn();
  await screen.findByRole('heading', { level: 1, name: 'Productos' });
  expect(router.state.location.pathname + router.state.location.search).toBe('/productos?q=polo&filtro=bajo');
});

it.each([
  'https://example.com/robo', '//example.com', '//[', String.raw`/\example.com`, 'javascript:alert(1)', 'productos', '/login', 8, null,
])('goes to Inicio when the requested address is %j', async (from) => {
  mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], {
    initialEntries: [{ pathname: '/login', state: { from } }],
  });
  render(<RouterProvider router={router} />);
  await signIn();
  await screen.findByRole('heading', { name: 'Inicio' });
  expect(router.state.location.pathname).toBe('/home');
});

it('does not remember the page after signing out on purpose', async () => {
  const router = open('/productos');
  fireEvent.click(await screen.findByRole('button', { name: 'Cerrar sesión' }));
  await screen.findByRole('heading', { name: 'Iniciar sesión' });
  await waitFor(() => expect(router.state.location.state).toBeNull());
});
