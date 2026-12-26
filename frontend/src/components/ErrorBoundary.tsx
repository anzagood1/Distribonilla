import { Component, type ReactNode } from 'react';
import logo from '../assets/logo.svg';

/** Last resort when a page breaks. Its exits load the web again, so nothing broken is reused. */
export class ErrorBoundary extends Component<Readonly<{ children: ReactNode }>, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app-shell">
        <header className="app-header">
          <span className="app-brand"><img src={logo} alt="" width={32} height={32} />DistriBonilla</span>
        </header>
        <main className="app-main">
          <div className="card message-card" role="alert">
            <h1>Algo falló en esta página</h1>
            <p>Lo que ya guardaste está a salvo. Recarga la página o vuelve a Inicio.</p>
            <div className="actions">
              <button type="button" className="primary-button" onClick={() => window.location.reload()}>
                Recargar la página
              </button>
              <a className="secondary-button" href="/home">Ir a Inicio</a>
            </div>
          </div>
        </main>
      </div>
    );
  }
}
