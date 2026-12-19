import React from 'react';
import type { AppSettings } from '../../shared/types';

interface SettingsPanelProps {
  settings: AppSettings;
  inputAvailable: boolean;
  inputError: string | null;
  isPackaged: boolean;
}

export function SettingsPanel({
  settings,
  inputAvailable,
  inputError,
  isPackaged
}: SettingsPanelProps): React.ReactElement {
  return (
    <div className="panel-stack">
      {!inputAvailable && (
        <div className="alert-warn">
          <strong>Remote input module unavailable:</strong> Mouse and keyboard control could not be
          initialized on this system ({inputError || 'native module failed to load'}). File
          transfer and clipboard/text features continue to work normally.
        </div>
      )}

      <section className="card">
        <div className="card-header">
          <h2>Controls &amp; Privacy</h2>
        </div>

        <div className="setting-row">
          <div>
            <div className="list-item-title">Allow phone to control mouse and keyboard</div>
            <div className="muted">
              When turned off, all remote cursor, click, scroll, keyboard, and media events are
              dropped.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.controlEnabled}
            className={`toggle ${settings.controlEnabled ? 'on' : ''}`}
            onClick={() =>
              void window.pocketlink.updateSettings({
                controlEnabled: !settings.controlEnabled
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <div className="list-item-title">Automatically send copied text to phone</div>
            <div className="muted">
              Off by default so copied passwords or secrets are never sent to your phone silently.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.clipboardSync}
            className={`toggle ${settings.clipboardSync ? 'on' : ''}`}
            onClick={() =>
              void window.pocketlink.updateSettings({
                clipboardSync: !settings.clipboardSync
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <div className="list-item-title">Launch at login</div>
            <div className="muted">
              Starts PocketLink hidden in the system tray when you sign in.
              {!isPackaged && ' (Active in packaged builds only.)'}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.launchAtLogin}
            className={`toggle ${settings.launchAtLogin ? 'on' : ''}`}
            onClick={() =>
              void window.pocketlink.updateSettings({
                launchAtLogin: !settings.launchAtLogin
              })
            }
          />
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Received Files Folder</h2>
        </div>
        <div className="url-box" style={{ color: 'var(--text)', marginBottom: 12 }}>
          {settings.downloadDir}
        </div>
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() => void window.pocketlink.chooseDownloadDir()}
          >
            Change
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void window.pocketlink.openDownloadDir()}
          >
            Open
          </button>
        </div>
      </section>
    </div>
  );
}
