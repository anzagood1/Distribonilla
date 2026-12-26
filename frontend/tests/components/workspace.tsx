import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { AuthContext } from '../../src/auth/AuthStore';
import { AppShell } from '../../src/components/AppShell';
import ProductCatalog from '../../src/pages/ProductCatalog';

// jsdom does not open dialogs. Browsers focus their first control.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    this.querySelector('button')?.focus();
  },
  close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  },
});

export const product = {
  id: 8, codigo: 'PRD-00008', nombre: 'Camiseta', descripcion: null, categoria_id: null, precio_unitario: 20,
  talla: 'M', stock_actual: 8, stock_minimo: 2, stock_bajo: false, activo: true, aplica_iva: true,
};

/** The products page inside the shell, as a signed-in person sees it. */
export function openWorkspace(path = '/productos/8', actor = 'fixture-actor') {
  const router = createMemoryRouter([{
    element: <AppShell />,
    children: [
      { path: '/productos/:productId?', element: <ProductCatalog /> },
      { path: '*', element: <h1>Otra página</h1> },
    ],
  }], { initialEntries: [path] });
  const page = (id: string, generation: number) => {
    const user = { id, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' };
    return (
      <AuthContext.Provider value={{
        user, session: { user, access_token: 'fixture-access-' + generation, refresh_token: 'fixture-refresh',
          token_type: 'bearer', expires_in: 3600 },
        loading: false, configurationError: null,
        login: async () => ({ error: null }), logout: async () => ({ error: null }),
      }}>
        <RouterProvider router={router} />
      </AuthContext.Provider>
    );
  };
  const view = render(page(actor, 1));
  return { router, unmount: view.unmount, signIn: (id: string, generation = 1) => view.rerender(page(id, generation)) };
}
