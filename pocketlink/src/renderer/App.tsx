import React, { useEffect, useState } from 'react';
import type { AppStateSnapshot } from '../shared/types';
import { InboxPanel } from './components/InboxPanel';
import { PairPanel } from './components/PairPanel';
import { SendPanel } from './components/SendPanel';
import { SettingsPanel } from './components/SettingsPanel';

type TabKey = 'pair' | 'send' | 'inbox' | 'settings';

export default function App(): React.ReactElement {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('pair');

  useEffect(() => {
    let mounted = true;
    void window.pocketlink.getState().then((snapshot) => {
      if (mounted) setState(snapshot);
    });
    const unsubscribe = window.pocketlink.onStateChange((snapshot) => {
      if (mounted) setState(snapshot);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  // Prevent Electron window from navigating if a file is dropped outside the dropzone
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  if (!state) {
    return (
      <div className="app-shell">
        <div className="empty-state">Starting PocketLink…</div>
      </div>
    );
  }

  const approvedCount = state.devices.filter((d) => d.status === 'approved').length;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-dot" />
          <h1>PocketLink</h1>
        </div>
        <div className="status-pills">
          <span className={`pill ${approvedCount > 0 ? 'ok' : ''}`}>
            {approvedCount === 0
              ? 'No phones connected'
              : `${approvedCount} phone${approvedCount === 1 ? '' : 's'} connected`}
          </span>
          <span className={`pill ${state.settings.controlEnabled ? 'ok' : 'warn'}`}>
            Remote {state.settings.controlEnabled ? 'ON' : 'OFF'}
          </span>
          <span className={`pill ${state.settings.clipboardSync ? 'ok' : ''}`}>
            Clipboard sync {state.settings.clipboardSync ? 'ON' : 'OFF'}
          </span>
        </div>
      </header>

      <nav className="nav-tabs">
        <button
          type="button"
          className={`nav-tab ${activeTab === 'pair' ? 'active' : ''}`}
          onClick={() => setActiveTab('pair')}
        >
          Pair &amp; Devices
          {state.devices.length > 0 && <span className="tab-badge">{state.devices.length}</span>}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'send' ? 'active' : ''}`}
          onClick={() => setActiveTab('send')}
        >
          Send to Phone
          {state.sharedFiles.length > 0 && (
            <span className="tab-badge">{state.sharedFiles.length}</span>
          )}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'inbox' ? 'active' : ''}`}
          onClick={() => setActiveTab('inbox')}
        >
          From Phone
          {state.inbox.length > 0 && <span className="tab-badge">{state.inbox.length}</span>}
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'settings' ? 'active' : ''}`}
          onClick={() => setActiveTab('settings')}
        >
          Settings
          {!state.inputAvailable && <span className="tab-badge">!</span>}
        </button>
      </nav>

      <main className="app-content">
        {activeTab === 'pair' && (
          <PairPanel pairing={state.pairing} devices={state.devices} />
        )}
        {activeTab === 'send' && <SendPanel sharedFiles={state.sharedFiles} />}
        {activeTab === 'inbox' && <InboxPanel items={state.inbox} />}
        {activeTab === 'settings' && (
          <SettingsPanel
            settings={state.settings}
            inputAvailable={state.inputAvailable}
            inputError={state.inputError}
            isPackaged={state.isPackaged}
          />
        )}
      </main>
    </div>
  );
}
