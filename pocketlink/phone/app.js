(() => {
  'use strict';

  const STORAGE_DEVICE_ID = 'pocketlink_device_id';
  const CLOSE_TOKEN_ROTATED = 4001;
  const CLOSE_DEVICE_REMOVED = 4002;
  const CLOSE_DEVICE_DENIED = 4005;

  const params = new URLSearchParams(window.location.search);
  const token = params.get('t') || '';

  // Generate a random device ID using crypto.getRandomValues (never crypto.randomUUID, which requires HTTPS)
  function getOrCreateDeviceId() {
    let id = '';
    try {
      id = window.localStorage.getItem(STORAGE_DEVICE_ID) || '';
    } catch {
      id = '';
    }
    if (/^[a-zA-Z0-9-]{8,64}$/.test(id)) {
      return id;
    }

    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      window.localStorage.setItem(STORAGE_DEVICE_ID, id);
    } catch {
      // Ignore storage failures in private browsing modes
    }
    return id;
  }

  function detectDeviceName() {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) {
      const match = ua.match(/Android[^;]*;\s*([^)]+)\)/);
      if (match && match[1]) {
        const model = match[1].replace(/\s*Build\/.*$/i, '').trim();
        if (model) return model.slice(0, 48);
      }
      return 'Android Phone';
    }
    return 'Phone Browser';
  }

  const deviceId = getOrCreateDeviceId();
  const deviceName = detectDeviceName();

  // DOM elements
  const statusDot = document.getElementById('status-dot');
  const statusBadge = document.getElementById('status-badge');
  const pcNameEl = document.getElementById('pc-name');
  const fatalBanner = document.getElementById('fatal-banner');
  const controlDisabledBanner = document.getElementById('control-disabled-banner');
  const trackpad = document.getElementById('trackpad');
  const btnLeftClick = document.getElementById('btn-left-click');
  const btnRightClick = document.getElementById('btn-right-click');
  const btnDragToggle = document.getElementById('btn-drag-toggle');
  const typeInput = document.getElementById('type-input');
  const btnTypeSend = document.getElementById('btn-type-send');
  const textInput = document.getElementById('text-input');
  const btnSendNote = document.getElementById('btn-send-note');
  const btnSetClip = document.getElementById('btn-set-clip');
  const btnGetClip = document.getElementById('btn-get-clip');
  const receivedList = document.getElementById('received-list');
  const receivedEmpty = document.getElementById('received-empty');
  const filePicker = document.getElementById('file-picker');
  const uploadList = document.getElementById('upload-list');
  const sharedList = document.getElementById('shared-list');
  const sharedEmpty = document.getElementById('shared-empty');
  const toastEl = document.getElementById('toast');

  let ws = null;
  let approved = false;
  let controlEnabled = true;
  let dragActive = false;
  let stopReconnecting = false;
  let reconnectDelay = 1000;
  let reconnectTimer = null;
  let toastTimer = null;

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 1800);
  }

  function setStatus(label, state) {
    statusBadge.textContent = label;
    statusBadge.className = 'status-badge' + (state ? ' ' + state : '');
    statusDot.className = 'dot' + (state ? ' ' + state : '');
  }

  function showFatalBanner(message) {
    fatalBanner.textContent = message;
    fatalBanner.classList.remove('hidden');
  }

  function hideFatalBanner() {
    fatalBanner.classList.add('hidden');
  }

  function updateControlBanner() {
    if (controlEnabled) {
      controlDisabledBanner.classList.add('hidden');
    } else {
      controlDisabledBanner.classList.remove('hidden');
    }
  }

  function sendMessage(obj) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(obj));
    return true;
  }

  function sendControl(payload) {
    if (!approved || !controlEnabled) return;
    sendMessage({ type: 'control', payload });
  }

  // Copy text with fallback to hidden textarea execCommand('copy') for plain HTTP
  async function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied');
        return;
      } catch {
        // Fall through to execCommand fallback
      }
    }

    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      document.execCommand('copy');
      showToast('Copied');
    } catch {
      showToast('Copy failed');
    }
    document.body.removeChild(ta);
  }

  function isHttpUrl(value) {
    try {
      const u = new URL(value.trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function addReceivedItem(kind, text) {
    receivedEmpty.classList.add('hidden');

    const card = document.createElement('div');
    card.className = 'item-card';

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.textContent = (kind === 'clip' ? 'PC Clipboard' : 'From PC') + ' · ' + timeStr;

    const body = document.createElement('div');
    body.className = 'item-body';
    // Strictly render with textContent, never innerHTML
    body.textContent = text;

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-sm';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      void copyToClipboard(text);
    });
    actions.appendChild(copyBtn);

    if (isHttpUrl(text)) {
      const link = document.createElement('a');
      link.className = 'btn btn-primary btn-sm';
      link.href = text.trim();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open link';
      actions.appendChild(link);
    }

    card.appendChild(meta);
    card.appendChild(body);
    card.appendChild(actions);

    receivedList.insertBefore(card, receivedList.firstChild);
    while (receivedList.children.length > 50) {
      receivedList.removeChild(receivedList.lastChild);
    }
  }

  function renderSharedFiles(files) {
    while (sharedList.firstChild) {
      sharedList.removeChild(sharedList.firstChild);
    }

    if (!Array.isArray(files) || files.length === 0) {
      sharedEmpty.classList.remove('hidden');
      return;
    }

    sharedEmpty.classList.add('hidden');
    for (const file of files) {
      const card = document.createElement('div');
      card.className = 'item-card';

      const title = document.createElement('div');
      title.className = 'item-body';
      title.textContent = file.name;

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      meta.textContent = formatBytes(file.size || 0);

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const dl = document.createElement('a');
      dl.className = 'btn btn-primary btn-sm';
      dl.href = '/api/files/' + encodeURIComponent(file.id) + '?t=' + encodeURIComponent(token);
      dl.setAttribute('download', file.name);
      dl.textContent = 'Download';
      actions.appendChild(dl);

      card.appendChild(title);
      card.appendChild(meta);
      card.appendChild(actions);
      sharedList.appendChild(card);
    }
  }

  // WebSocket connection with backoff
  function connect() {
    if (stopReconnecting) return;

    if (!token) {
      setStatus('Missing token', 'error');
      showFatalBanner('Missing pairing token in URL. Scan the QR code on your PC.');
      return;
    }

    hideFatalBanner();
    setStatus('Connecting…', '');
    approved = false;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = proto + '//' + window.location.host + '/ws?t=' + encodeURIComponent(token);

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.addEventListener('open', () => {
      reconnectDelay = 1000;
      setStatus('Waiting…', '');
      sendMessage({ type: 'hello', id: deviceId, name: deviceName });
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'pending':
          approved = false;
          setStatus('Awaiting approval', '');
          pcNameEl.textContent = 'Approve this phone on your PC';
          break;

        case 'denied':
          approved = false;
          stopReconnecting = true;
          setStatus('Denied', 'error');
          showFatalBanner('Connection was denied on the PC.');
          break;

        case 'ready':
          approved = true;
          controlEnabled = Boolean(msg.controlEnabled);
          pcNameEl.textContent = msg.pcName || 'Connected PC';
          setStatus('Connected', 'connected');
          updateControlBanner();
          renderSharedFiles(msg.files || []);
          break;

        case 'flags':
          if (typeof msg.controlEnabled === 'boolean') {
            controlEnabled = msg.controlEnabled;
            updateControlBanner();
          }
          break;

        case 'files':
          renderSharedFiles(msg.files || []);
          break;

        case 'text':
          if (typeof msg.text === 'string') {
            addReceivedItem('text', msg.text);
            showToast('Received text from PC');
          }
          break;

        case 'clip':
          if (typeof msg.text === 'string') {
            addReceivedItem('clip', msg.text);
            showToast('Received PC clipboard');
          }
          break;

        default:
          break;
      }
    });

    ws.addEventListener('close', (event) => {
      approved = false;
      ws = null;

      if (dragActive) {
        dragActive = false;
        btnDragToggle.textContent = 'Drag: Off';
        btnDragToggle.classList.remove('btn-active');
        btnDragToggle.setAttribute('aria-pressed', 'false');
      }

      if (event.code === CLOSE_TOKEN_ROTATED) {
        stopReconnecting = true;
        setStatus('Code rotated', 'error');
        showFatalBanner('The pairing code was rotated on your PC. Scan the new QR code.');
        return;
      }

      if (event.code === CLOSE_DEVICE_REMOVED) {
        stopReconnecting = true;
        setStatus('Disconnected', 'error');
        showFatalBanner('This device was disconnected from the PC. Reload or scan again to reconnect.');
        return;
      }

      if (event.code === CLOSE_DEVICE_DENIED) {
        stopReconnecting = true;
        setStatus('Denied', 'error');
        showFatalBanner('This device was denied on the PC.');
        return;
      }

      if (!stopReconnecting) {
        setStatus('Reconnecting…', '');
        scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close handler will trigger backoff reconnect
    });
  }

  function scheduleReconnect() {
    if (stopReconnecting || reconnectTimer) return;
    const wait = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, wait);
  }

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const panel = document.getElementById('panel-' + target);
      if (panel) panel.classList.add('active');
    });
  });

  // Trackpad with gentle acceleration + requestAnimationFrame batching
  let moveAccumX = 0;
  let moveAccumY = 0;
  let moveRafId = null;

  function queueMove(dx, dy) {
    moveAccumX += dx;
    moveAccumY += dy;
    if (moveRafId === null) {
      moveRafId = window.requestAnimationFrame(() => {
        moveRafId = null;
        const rx = Math.round(moveAccumX);
        const ry = Math.round(moveAccumY);
        moveAccumX = 0;
        moveAccumY = 0;
        if (rx !== 0 || ry !== 0) {
          sendControl({ action: 'move', dx: rx, dy: ry });
        }
      });
    }
  }

  function applyAcceleration(delta) {
    const abs = Math.abs(delta);
    const boosted = Math.pow(abs, 1.15) * 1.3;
    return delta < 0 ? -boosted : boosted;
  }

  let touchState = null;
  let scrollResidX = 0;
  let scrollResidY = 0;

  trackpad.addEventListener(
    'touchstart',
    (e) => {
      e.preventDefault();
      const count = e.touches.length;
      if (count === 1) {
        const t = e.touches[0];
        touchState = {
          mode: 'one',
          maxFingers: 1,
          startTime: Date.now(),
          startX: t.clientX,
          startY: t.clientY,
          lastX: t.clientX,
          lastY: t.clientY,
          movedDist: 0
        };
      } else if (count >= 2) {
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        touchState = {
          mode: 'two',
          maxFingers: count,
          startTime: Date.now(),
          startX: midX,
          startY: midY,
          lastX: midX,
          lastY: midY,
          movedDist: 0
        };
        scrollResidX = 0;
        scrollResidY = 0;
      }
    },
    { passive: false }
  );

  trackpad.addEventListener(
    'touchmove',
    (e) => {
      e.preventDefault();
      if (!touchState) return;

      if (e.touches.length === 1 && touchState.mode === 'one') {
        const t = e.touches[0];
        const rawDx = t.clientX - touchState.lastX;
        const rawDy = t.clientY - touchState.lastY;
        touchState.lastX = t.clientX;
        touchState.lastY = t.clientY;
        touchState.movedDist += Math.hypot(rawDx, rawDy);

        queueMove(applyAcceleration(rawDx), applyAcceleration(rawDy));
      } else if (e.touches.length >= 2) {
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;

        if (touchState.mode !== 'two') {
          touchState.mode = 'two';
          touchState.maxFingers = Math.max(touchState.maxFingers, e.touches.length);
          touchState.lastX = midX;
          touchState.lastY = midY;
          return;
        }

        const rawDx = midX - touchState.lastX;
        const rawDy = midY - touchState.lastY;
        touchState.lastX = midX;
        touchState.lastY = midY;
        touchState.movedDist += Math.hypot(rawDx, rawDy);

        // Natural scroll direction: drag fingers up -> scroll down (positive dy)
        scrollResidX += -rawDx / 12;
        scrollResidY += -rawDy / 12;

        const stepX = Math.trunc(scrollResidX);
        const stepY = Math.trunc(scrollResidY);
        if (stepX !== 0 || stepY !== 0) {
          scrollResidX -= stepX;
          scrollResidY -= stepY;
          sendControl({ action: 'scroll', dx: stepX, dy: stepY });
        }
      }
    },
    { passive: false }
  );

  trackpad.addEventListener(
    'touchend',
    (e) => {
      e.preventDefault();
      if (!touchState) return;

      if (e.touches.length === 0) {
        const elapsed = Date.now() - touchState.startTime;
        if (touchState.maxFingers === 1 && elapsed < 250 && touchState.movedDist < 10) {
          sendControl({ action: 'click', button: 'left' });
        } else if (touchState.maxFingers === 2 && elapsed < 300 && touchState.movedDist < 16) {
          sendControl({ action: 'click', button: 'right' });
        }
        touchState = null;
      }
    },
    { passive: false }
  );

  // Mouse buttons
  btnLeftClick.addEventListener('click', () => {
    sendControl({ action: 'click', button: 'left' });
  });

  btnRightClick.addEventListener('click', () => {
    sendControl({ action: 'click', button: 'right' });
  });

  btnDragToggle.addEventListener('click', () => {
    dragActive = !dragActive;
    btnDragToggle.textContent = dragActive ? 'Drag: On' : 'Drag: Off';
    btnDragToggle.classList.toggle('btn-active', dragActive);
    btnDragToggle.setAttribute('aria-pressed', String(dragActive));
    sendControl({ action: dragActive ? 'mouseDown' : 'mouseUp', button: 'left' });
  });

  // Type on PC
  function handleTypeSend() {
    const val = typeInput.value;
    if (!val) return;
    sendControl({ action: 'type', text: val });
    typeInput.value = '';
  }

  btnTypeSend.addEventListener('click', handleTypeSend);
  typeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleTypeSend();
    }
  });

  // Key pad & shortcuts
  document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-key');
      const mod = btn.getAttribute('data-mod');
      if (!key) return;
      const payload = mod ? { action: 'key', key, modifiers: [mod] } : { action: 'key', key };
      sendControl(payload);
    });
  });

  // Media buttons
  document.querySelectorAll('[data-media]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mediaAction = btn.getAttribute('data-media');
      if (!mediaAction) return;
      sendControl({ action: 'media', mediaAction });
    });
  });

  // Text & Clipboard actions
  btnSendNote.addEventListener('click', () => {
    const val = textInput.value.trim();
    if (!val) return;
    if (sendMessage({ type: 'text', text: val })) {
      textInput.value = '';
      showToast('Sent note to PC');
    }
  });

  btnSetClip.addEventListener('click', () => {
    const val = textInput.value;
    if (!val) return;
    if (sendMessage({ type: 'clip', text: val })) {
      showToast('Set PC clipboard');
    }
  });

  btnGetClip.addEventListener('click', () => {
    sendMessage({ type: 'getClip' });
  });

  // File uploads with per-file progress bar (XHR + upload.onprogress)
  function uploadSingleFile(file) {
    const card = document.createElement('div');
    card.className = 'item-card';

    const title = document.createElement('div');
    title.className = 'item-body';
    title.textContent = file.name;

    const status = document.createElement('div');
    status.className = 'item-meta';
    status.textContent = 'Uploading 0% (' + formatBytes(file.size) + ')';

    const track = document.createElement('div');
    track.className = 'progress-track';
    const bar = document.createElement('div');
    bar.className = 'progress-bar';
    track.appendChild(bar);

    card.appendChild(title);
    card.appendChild(status);
    card.appendChild(track);
    uploadList.insertBefore(card, uploadList.firstChild);

    const xhr = new XMLHttpRequest();
    const uploadUrl =
      '/api/upload?t=' +
      encodeURIComponent(token) +
      '&name=' +
      encodeURIComponent(file.name);

    xhr.open('POST', uploadUrl);
    xhr.setRequestHeader('X-Device-Id', deviceId);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        bar.style.width = pct + '%';
        status.textContent = 'Uploading ' + pct + '% (' + formatBytes(file.size) + ')';
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        bar.style.width = '100%';
        bar.classList.add('done');
        status.textContent = 'Uploaded (' + formatBytes(file.size) + ')';
      } else {
        bar.classList.add('err');
        status.textContent = 'Upload failed (HTTP ' + xhr.status + ')';
      }
    };

    xhr.onerror = () => {
      bar.classList.add('err');
      status.textContent = 'Upload failed (network error)';
    };

    xhr.send(file);
  }

  filePicker.addEventListener('change', () => {
    const files = Array.from(filePicker.files || []);
    for (const file of files) {
      uploadSingleFile(file);
    }
    filePicker.value = '';
  });

  connect();
})();
