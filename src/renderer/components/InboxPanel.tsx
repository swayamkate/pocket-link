import React, { useState } from 'react';
import type { InboxItem } from '../../shared/types';

interface InboxPanelProps {
  items: InboxItem[];
}

function isHttpUrl(value?: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number') return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function InboxPanel({ items }: InboxPanelProps): React.ReactElement {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, text: string) => {
    await window.pocketlink.copyText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  return (
    <div className="panel-stack">
      <section className="card">
        <div className="card-header">
          <h2>From Phone</h2>
          <button
            type="button"
            className="btn btn-sm"
            disabled={items.length === 0}
            onClick={() => void window.pocketlink.clearInbox()}
          >
            Clear
          </button>
        </div>

        {items.length === 0 ? (
          <div className="empty-state">
            Notes, clipboard snippets, and files sent from your phone will appear here (newest
            first, up to 100 items).
          </div>
        ) : (
          <div className="list">
            {items.map((item) => {
              const kindLabel =
                item.kind === 'file'
                  ? 'File'
                  : item.kind === 'clipboard'
                    ? 'Clipboard'
                    : 'Text';
              const linkable =
                (item.kind === 'text' || item.kind === 'clipboard') && isHttpUrl(item.text);

              return (
                <div key={item.id} className="list-item">
                  <div className="list-item-main">
                    <div className="list-item-meta" style={{ marginTop: 0 }}>
                      <strong>{kindLabel}</strong> &middot; {item.deviceName} &middot;{' '}
                      {formatTime(item.timestamp)}
                    </div>
                    {item.kind === 'file' ? (
                      <div className="list-item-title" style={{ marginTop: 4 }}>
                        {item.fileName}
                        {typeof item.fileSize === 'number' && (
                          <span className="muted"> ({formatBytes(item.fileSize)})</span>
                        )}
                      </div>
                    ) : (
                      <div className="list-item-text">{item.text}</div>
                    )}
                  </div>

                  <div className="row">
                    {(item.kind === 'text' || item.kind === 'clipboard') && item.text && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handleCopy(item.id, item.text!)}
                        >
                          {copiedId === item.id ? 'Copied' : 'Copy'}
                        </button>
                        {linkable && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void window.pocketlink.openExternalUrl(item.text!)}
                          >
                            Open link
                          </button>
                        )}
                      </>
                    )}

                    {item.kind === 'file' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void window.pocketlink.revealInboxFile(item.id)}
                      >
                        Show in folder
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
