import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import WebSocket from 'ws';
import {
  CLOSE_DEVICE_DENIED,
  CLOSE_TOKEN_ROTATED,
  PocketLinkServer,
  sanitizeFilename
} from '../src/main/server';
import type { ConnectedDevice, ControlPayload } from '../src/shared/types';

function httpRequest(
  port: number,
  method: string,
  reqPath: string,
  options?: { headers?: Record<string, string>; body?: string | Buffer }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: options?.headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
      }
    );
    req.on('error', reject);
    if (options?.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function expectWsRejected(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode || 0);
      ws.terminate();
    });
    ws.once('open', () => {
      ws.close();
      reject(new Error(`Expected WebSocket ${url} to be rejected, but it opened`));
    });
    ws.once('error', () => {
      // Handled by unexpected-response
    });
  });
}

function nextMessage(ws: WebSocket, timeoutMs = 2000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    ws.once('message', (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 2000): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for WebSocket close'));
    }, timeoutMs);
    ws.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketlink-smoke-'));
  const downloadDir = path.join(tmpDir, 'downloads');
  const phoneDir = path.resolve(__dirname, '../phone');

  const trustedDevices = new Set<string>();
  const receivedControls: Array<{ device: ConnectedDevice; payload: ControlPayload }> = [];
  const receivedTexts: Array<{ device: ConnectedDevice; text: string }> = [];
  let approvalHandler: (device: ConnectedDevice) => Promise<boolean> = async () => true;
  let approvalCalls = 0;

  const server = new PocketLinkServer({
    phoneDir,
    getDownloadDir: () => downloadDir,
    pcName: 'Test-PC',
    preferredPort: 0,
    isDeviceTrusted: (id) => trustedDevices.has(id),
    requestApproval: async (device) => {
      approvalCalls += 1;
      return approvalHandler(device);
    },
    getClipboardText: () => 'pc-clipboard-value',
    onControl: (device, payload) => receivedControls.push({ device, payload }),
    onText: (device, text) => receivedTexts.push({ device, text })
  });

  try {
    // 1. Filename sanitizer unit checks
    assert.strictEqual(sanitizeFilename('../../etc/passwd'), 'passwd');
    assert.strictEqual(sanitizeFilename('..\\..\\windows\\system32\\cmd.exe'), 'cmd.exe');
    assert.strictEqual(sanitizeFilename('...hidden.txt'), 'hidden.txt');
    assert.strictEqual(sanitizeFilename('bad:name*?<>|\x00\x07.png'), 'bad_name_______.png');
    assert.strictEqual(sanitizeFilename('a'.repeat(250) + '.txt').length, 180);
    assert.ok(sanitizeFilename('a'.repeat(250) + '.txt').endsWith('.txt'));
    assert.strictEqual(sanitizeFilename('...'), 'file');
    console.log('✓ Filename sanitizer handles traversal, forbidden chars, dots, and length cap');

    const { port, token } = await server.start();

    // 2. Static page needs no token; API & WebSocket reject missing or wrong token
    const indexRes = await httpRequest(port, 'GET', '/');
    assert.strictEqual(indexRes.status, 200);
    assert.strictEqual(indexRes.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(indexRes.headers['cache-control'], 'no-store');
    assert.ok(indexRes.body.toString('utf8').includes('PocketLink'));

    const missingTokApi = await httpRequest(port, 'GET', '/api/files/anything');
    assert.strictEqual(missingTokApi.status, 401);

    const wrongTokApi = await httpRequest(port, 'GET', '/api/files/anything?t=wrongtoken');
    assert.strictEqual(wrongTokApi.status, 401);

    const missingTokWs = await expectWsRejected(`ws://127.0.0.1:${port}/ws`);
    assert.strictEqual(missingTokWs, 401);

    const wrongTokWs = await expectWsRejected(`ws://127.0.0.1:${port}/ws?t=wrongtoken`);
    assert.strictEqual(wrongTokWs, 401);
    console.log('✓ Static routes open without token; API and WS reject missing/wrong token');

    // 3. New device needs approval, name is sanitized, and messages before approval are ignored
    let resolveApproval!: (approved: boolean) => void;
    let promptedDevice: ConnectedDevice | null = null;
    approvalHandler = (device) => {
      promptedDevice = device;
      return new Promise<boolean>((resolve) => {
        resolveApproval = resolve;
      });
    };

    const ws1 = await connectWs(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(token)}`);
    const pendingPromise = nextMessage(ws1);
    ws1.send(JSON.stringify({ type: 'hello', id: 'device-00000001', name: 'My\x00Phone\n\t1' }));
    const pendingMsg = await pendingPromise;
    assert.strictEqual(pendingMsg.type, 'pending');
    assert.ok(promptedDevice !== null);
    assert.strictEqual((promptedDevice as ConnectedDevice).name, 'MyPhone1');

    // Send messages BEFORE approval — they must be ignored
    ws1.send(JSON.stringify({ type: 'text', text: 'should-be-ignored' }));
    ws1.send(
      JSON.stringify({ type: 'control', payload: { action: 'click', button: 'left' } })
    );
    await sleep(60);
    assert.strictEqual(receivedTexts.length, 0);
    assert.strictEqual(receivedControls.length, 0);

    // Upload BEFORE approval must be refused with 403
    const unapprovedUpload = await httpRequest(
      port,
      'POST',
      `/api/upload?t=${encodeURIComponent(token)}&name=blocked.txt`,
      {
        headers: { 'X-Device-Id': 'device-00000001' },
        body: 'nope'
      }
    );
    assert.strictEqual(unapprovedUpload.status, 403);

    // Now approve the device
    const readyPromise = nextMessage(ws1);
    trustedDevices.add('device-00000001');
    resolveApproval(true);
    const readyMsg = await readyPromise;
    assert.strictEqual(readyMsg.type, 'ready');
    assert.strictEqual(readyMsg.pcName, 'Test-PC');
    console.log('✓ New device requires approval, name sanitized, pre-approval messages/uploads blocked');

    // 4. Control messages forwarded when enabled, dropped when disabled
    ws1.send(
      JSON.stringify({ type: 'control', payload: { action: 'click', button: 'left' } })
    );
    await sleep(60);
    assert.strictEqual(receivedControls.length, 1);

    const flagsPromise = nextMessage(ws1);
    server.setFlags({ controlEnabled: false });
    const flagsMsg = await flagsPromise;
    assert.strictEqual(flagsMsg.type, 'flags');
    assert.strictEqual(flagsMsg.controlEnabled, false);

    ws1.send(
      JSON.stringify({ type: 'control', payload: { action: 'click', button: 'right' } })
    );
    await sleep(60);
    assert.strictEqual(receivedControls.length, 1);
    server.setFlags({ controlEnabled: true });
    console.log('✓ Control messages forwarded when enabled and dropped when disabled');

    // 5. Upload refused for unknown/unapproved device ID
    const unknownDeviceUpload = await httpRequest(
      port,
      'POST',
      `/api/upload?t=${encodeURIComponent(token)}&name=evil.txt`,
      {
        headers: { 'X-Device-Id': 'unknown-device-999' },
        body: 'bad'
      }
    );
    assert.strictEqual(unknownDeviceUpload.status, 403);
    console.log('✓ Uploads refused for unapproved device ID');

    // 6. Path traversal blocked & duplicate upload names renamed instead of overwritten
    const traversalUpload = await httpRequest(
      port,
      'POST',
      `/api/upload?t=${encodeURIComponent(token)}&name=${encodeURIComponent('../../escape.txt')}`,
      {
        headers: { 'X-Device-Id': 'device-00000001' },
        body: 'first-version'
      }
    );
    assert.strictEqual(traversalUpload.status, 200);
    const up1 = JSON.parse(traversalUpload.body.toString('utf8')) as { name: string };
    assert.strictEqual(up1.name, 'escape.txt');
    assert.strictEqual(fs.readFileSync(path.join(downloadDir, 'escape.txt'), 'utf8'), 'first-version');
    assert.strictEqual(fs.existsSync(path.join(tmpDir, 'escape.txt')), false);

    const dupUpload = await httpRequest(
      port,
      'POST',
      `/api/upload?t=${encodeURIComponent(token)}&name=escape.txt`,
      {
        headers: { 'X-Device-Id': 'device-00000001' },
        body: 'second-version'
      }
    );
    assert.strictEqual(dupUpload.status, 200);
    const up2 = JSON.parse(dupUpload.body.toString('utf8')) as { name: string };
    assert.strictEqual(up2.name, 'escape (1).txt');
    assert.strictEqual(fs.readFileSync(path.join(downloadDir, 'escape.txt'), 'utf8'), 'first-version');
    assert.strictEqual(
      fs.readFileSync(path.join(downloadDir, 'escape (1).txt'), 'utf8'),
      'second-version'
    );
    console.log('✓ Path traversal blocked and duplicate uploads renamed without overwriting');

    // 7. Shared file downloads correctly, unknown id -> 404, vanished -> 410
    const sampleFilePath = path.join(tmpDir, 'héllo world.txt');
    fs.writeFileSync(sampleFilePath, 'shared-file-payload', 'utf8');
    const shared = server.addSharedFile(sampleFilePath);
    assert.ok(shared !== null);

    const dlRes = await httpRequest(
      port,
      'GET',
      `/api/files/${encodeURIComponent(shared!.id)}?t=${encodeURIComponent(token)}`
    );
    assert.strictEqual(dlRes.status, 200);
    assert.strictEqual(dlRes.body.toString('utf8'), 'shared-file-payload');
    assert.ok(
      String(dlRes.headers['content-disposition'] || '').includes("filename*=UTF-8''")
    );

    const notFoundRes = await httpRequest(
      port,
      'GET',
      `/api/files/does-not-exist?t=${encodeURIComponent(token)}`
    );
    assert.strictEqual(notFoundRes.status, 404);

    fs.unlinkSync(sampleFilePath);
    const goneRes = await httpRequest(
      port,
      'GET',
      `/api/files/${encodeURIComponent(shared!.id)}?t=${encodeURIComponent(token)}`
    );
    assert.strictEqual(goneRes.status, 410);
    console.log('✓ Shared file downloads cleanly, unknown id returns 404, vanished file returns 410');

    // 8. Trusted device reconnects without a prompt
    const beforeCalls = approvalCalls;
    ws1.close();
    await sleep(50);

    const wsTrusted = await connectWs(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(token)}`);
    const trustedReadyPromise = nextMessage(wsTrusted);
    wsTrusted.send(JSON.stringify({ type: 'hello', id: 'device-00000001', name: 'MyPhone1' }));
    const trustedReady = await trustedReadyPromise;
    assert.strictEqual(trustedReady.type, 'ready');
    assert.strictEqual(approvalCalls, beforeCalls);
    console.log('✓ Trusted device reconnects without an approval prompt');

    // 9. Denied device is rejected with denied + close 4005
    approvalHandler = async () => false;
    const wsDenied = await connectWs(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(token)}`);
    const deniedMessages: Array<Record<string, unknown>> = [];
    wsDenied.on('message', (data) => {
      deniedMessages.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
    const deniedClosePromise = waitForClose(wsDenied);
    wsDenied.send(JSON.stringify({ type: 'hello', id: 'device-denied-01', name: 'Stranger' }));
    const deniedCloseCode = await deniedClosePromise;
    assert.strictEqual(deniedCloseCode, CLOSE_DEVICE_DENIED);
    assert.deepStrictEqual(
      deniedMessages.map((m) => m.type),
      ['pending', 'denied']
    );
    console.log('✓ Denied device receives denied message and closes with code 4005');

    // 10. Token rotation disconnects existing clients (4001) and invalidates old token
    const rotatedClosePromise = waitForClose(wsTrusted);
    const newToken = server.rotateToken();
    assert.notStrictEqual(newToken, token);
    const rotatedCode = await rotatedClosePromise;
    assert.strictEqual(rotatedCode, CLOSE_TOKEN_ROTATED);

    const oldTokenApi = await httpRequest(
      port,
      'GET',
      `/api/files/anything?t=${encodeURIComponent(token)}`
    );
    assert.strictEqual(oldTokenApi.status, 401);

    const oldTokenWs = await expectWsRejected(
      `ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(token)}`
    );
    assert.strictEqual(oldTokenWs, 401);
    console.log('✓ Old token is invalidated after rotation and active sockets close with 4001');

    console.log('\nAll PocketLink smoke tests passed!');
  } finally {
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
