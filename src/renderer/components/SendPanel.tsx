import React, { useState } from 'react';
import type { SharedFile } from '../../shared/types';

interface SendPanelProps {
  sharedFiles: SharedFile[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SendPanel({ sharedFiles }: SendPanelProps): React.ReactElement {
  const [text, setText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const showTempStatus = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 2200);
  };

  const handleSendText = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await window.pocketlink.sendText(trimmed);
    setText('');
    showTempStatus('Sent text to connected phones.');
  };

  const handleSendClipboard = async () => {
    const res = await window.pocketlink.sendClipboard();
    if (res.ok) {
      showTempStatus('Sent PC clipboard to connected phones.');
    } else {
      showTempStatus(res.error || 'Could not send clipboard.');
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);

    const files = Array.from(e.dataTransfer.files);
    const paths = files
      .map((file) => window.pocketlink.getPathForFile(file))
      .filter((p) => typeof p === 'string' && p.length > 0);

    if (paths.length > 0) {
      await window.pocketlink.shareFiles(paths);
    }
  };

  return (
    <div className="panel-stack">
      <section className="card">
        <div className="card-header">
          <h2>Send Text or Clipboard</h2>
          {statusMsg && <span className="pill ok">{statusMsg}</span>}
        </div>
        <textarea
          className="textarea"
          placeholder="Type a message, link, or snippet to send to your phone…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row" style={{ marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSendText()}
            disabled={text.trim().length === 0}
          >
            Send
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleSendClipboard()}
          >
            Send my clipboard to phone
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Share Files with Phone</h2>
          <span className="muted">{sharedFiles.length} shared</span>
        </div>

        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => void window.pocketlink.pickAndShareFiles()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void window.pocketlink.pickAndShareFiles();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => void handleDrop(e)}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            Drop files here or click to browse
          </div>
          <div className="muted">
            Shared files appear in the Files tab on approved phones for direct download.
          </div>
        </div>

        {sharedFiles.length > 0 && (
          <div className="list">
            {sharedFiles.map((file) => (
              <div key={file.id} className="list-item">
                <div className="list-item-main">
                  <div className="list-item-title">{file.name}</div>
                  <div className="list-item-meta">{formatBytes(file.size)}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => void window.pocketlink.unshareFile(file.id)}
                >
                  Un-share
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
