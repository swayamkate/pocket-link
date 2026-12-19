import React, { useState } from 'react';
import type { ConnectedDevice, PairingInfo } from '../../shared/types';

interface PairPanelProps {
  pairing: PairingInfo;
  devices: ConnectedDevice[];
}

export function PairPanel({ pairing, devices }: PairPanelProps): React.ReactElement {
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);

  const handleCopyUrl = async () => {
    await window.pocketlink.copyText(pairing.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRotate = async () => {
    setRotating(true);
    try {
      await window.pocketlink.rotateToken();
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="panel-grid">
      <section className="card">
        <div className="card-header">
          <h2>Scan to Connect</h2>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleRotate()}
            disabled={rotating}
          >
            {rotating ? 'Rotating…' : 'New code'}
          </button>
        </div>

        <div className="qr-wrap">
          {pairing.qrDataUrl && (
            <img
              className="qr-img"
              src={pairing.qrDataUrl}
              alt="QR code to open PocketLink on your phone"
            />
          )}
          <div className="muted">
            Make sure your phone is on the same Wi-Fi network, then scan this QR code with your
            camera. No app install needed.
          </div>
          <div className="url-box">{pairing.url}</div>
          <div className="row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void handleCopyUrl()}
            >
              {copied ? 'Copied URL' : 'Copy URL'}
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Connected Devices</h2>
          <span className="muted">{devices.length} online</span>
        </div>

        {devices.length === 0 ? (
          <div className="empty-state">
            No phones connected yet. Scan the QR code on the left to pair a device.
          </div>
        ) : (
          <div className="list">
            {devices.map((device) => (
              <div key={device.id} className="list-item">
                <div className="list-item-main">
                  <div className="list-item-title">{device.name}</div>
                  <div className="list-item-meta">
                    IP: {device.ip} &middot;{' '}
                    <span className={`pill ${device.status === 'approved' ? 'ok' : 'warn'}`}>
                      {device.status === 'approved' ? 'Approved' : 'Pending approval'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => void window.pocketlink.disconnectDevice(device.id)}
                >
                  Disconnect
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
