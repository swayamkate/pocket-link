import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ConnectedDevice,
  ControlPayload,
  SharedFile,
  SharedFilePublic
} from '../shared/types';

export const DEFAULT_PORT = 47821;
export const CLOSE_TOKEN_ROTATED = 4001;
export const CLOSE_DEVICE_REMOVED = 4002;
export const CLOSE_DEVICE_DENIED = 4005;

const DEVICE_ID_REGEX = /^[a-zA-Z0-9-]{8,64}$/;
const MAX_WS_PAYLOAD = 2 * 1024 * 1024;
const MAX_TEXT_LENGTH = 100_000;
const HEARTBEAT_INTERVAL_MS = 20_000;

const STATIC_WHITELIST: Record<string, { file: string; contentType: string }> = {
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', contentType: 'application/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', contentType: 'text/css; charset=utf-8' }
};

export function generateToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeDeviceName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Phone';
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'Phone';
}

export function sanitizeFilename(rawName: string): string {
  const normalized = String(rawName || '').replace(/\\/g, '/');
  let base = path.posix.basename(normalized);
  // Replace forbidden path/Windows chars and ASCII control characters
  base = base.replace(/[\\/:*?"<>|\x00-\x1F\x7F]/g, '_');
  // Strip leading dots
  base = base.replace(/^\.+/, '');
  base = base.trim();

  if (base.length > 180) {
    const ext = path.posix.extname(base);
    if (ext && ext.length < 32 && ext.length < base.length) {
      const stem = base.slice(0, 180 - ext.length);
      base = `${stem}${ext}`;
    } else {
      base = base.slice(0, 180);
    }
  }

  return base.length > 0 ? base : 'file';
}

export interface ReceivedFileInfo {
  fileName: string;
  filePath: string;
  size: number;
}

export interface PocketLinkServerOptions {
  phoneDir: string;
  getDownloadDir: () => string;
  pcName?: string;
  preferredPort?: number;
  heartbeatIntervalMs?: number;
  isDeviceTrusted: (deviceId: string) => boolean;
  requestApproval: (device: ConnectedDevice) => Promise<boolean>;
  getClipboardText: () => string;
  onDevicesChanged?: (devices: ConnectedDevice[]) => void;
  onControl?: (device: ConnectedDevice, payload: ControlPayload) => void;
  onClip?: (device: ConnectedDevice, text: string) => void;
  onText?: (device: ConnectedDevice, text: string) => void;
  onFileReceived?: (device: ConnectedDevice, file: ReceivedFileInfo) => void;
}

interface ClientSession {
  ws: WebSocket;
  isAlive: boolean;
  device: ConnectedDevice | null;
}

export class PocketLinkServer {
  private readonly options: PocketLinkServerOptions;
  private readonly pcName: string;
  private readonly httpServer: http.Server;
  private readonly wss: WebSocketServer;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  private token: string;
  private port = 0;
  private controlEnabled = true;
  private clipboardSync = false;

  private readonly sessions = new Set<ClientSession>();
  private readonly devicesById = new Map<string, ClientSession>();
  private readonly sharedFiles = new Map<string, SharedFile>();

  constructor(options: PocketLinkServerOptions) {
    this.options = options;
    this.pcName = options.pcName || os.hostname();
    this.token = generateToken();

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_WS_PAYLOAD
    });

    this.wss.on('connection', (ws, req) => {
      this.handleWsConnection(ws, req);
    });

    this.httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  async start(): Promise<{ port: number; token: string }> {
    const preferred = this.options.preferredPort ?? DEFAULT_PORT;

    const listenOn = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          this.httpServer.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          this.httpServer.off('error', onError);
          const addr = this.httpServer.address();
          if (addr && typeof addr === 'object') {
            resolve(addr.port);
          } else {
            resolve(port);
          }
        };
        this.httpServer.once('error', onError);
        this.httpServer.once('listening', onListening);
        this.httpServer.listen(port, '0.0.0.0');
      });

    try {
      this.port = await listenOn(preferred);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (preferred !== 0 && (code === 'EADDRINUSE' || code === 'EACCES')) {
        this.port = await listenOn(0);
      } else {
        throw err;
      }
    }

    const interval = this.options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimer = setInterval(() => {
      for (const session of this.sessions) {
        if (!session.isAlive) {
          session.ws.terminate();
          continue;
        }
        session.isAlive = false;
        try {
          session.ws.ping();
        } catch {
          session.ws.terminate();
        }
      }
    }, interval);
    this.heartbeatTimer.unref();

    return { port: this.port, token: this.token };
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const session of this.sessions) {
      try {
        session.ws.close(1001, 'Server shutting down');
      } catch {
        session.ws.terminate();
      }
    }
    this.sessions.clear();
    this.devicesById.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => {
        this.httpServer.close(() => resolve());
      });
    });
  }

  getPort(): number {
    return this.port;
  }

  getToken(): string {
    return this.token;
  }

  rotateToken(): string {
    this.token = generateToken();
    for (const session of Array.from(this.sessions)) {
      try {
        session.ws.close(CLOSE_TOKEN_ROTATED, 'Token rotated');
      } catch {
        session.ws.terminate();
      }
    }
    this.sessions.clear();
    this.devicesById.clear();
    this.emitDevicesChanged();
    return this.token;
  }

  setFlags(flags: { controlEnabled?: boolean; clipboardSync?: boolean }): void {
    if (typeof flags.controlEnabled === 'boolean') {
      this.controlEnabled = flags.controlEnabled;
    }
    if (typeof flags.clipboardSync === 'boolean') {
      this.clipboardSync = flags.clipboardSync;
    }
    this.broadcastApproved({
      type: 'flags',
      controlEnabled: this.controlEnabled,
      clipboardSync: this.clipboardSync
    });
  }

  getConnectedDevices(): ConnectedDevice[] {
    const result: ConnectedDevice[] = [];
    for (const session of this.devicesById.values()) {
      if (session.device) {
        result.push({ ...session.device });
      }
    }
    return result;
  }

  disconnectDevice(deviceId: string): boolean {
    const session = this.devicesById.get(deviceId);
    if (!session) return false;

    this.devicesById.delete(deviceId);
    this.sessions.delete(session);
    try {
      session.ws.close(CLOSE_DEVICE_REMOVED, 'Disconnected by PC');
    } catch {
      session.ws.terminate();
    }
    this.emitDevicesChanged();
    return true;
  }

  getSharedFiles(): SharedFile[] {
    return Array.from(this.sharedFiles.values());
  }

  getPublicSharedFiles(): SharedFilePublic[] {
    return Array.from(this.sharedFiles.values()).map(({ id, name, size }) => ({
      id,
      name,
      size
    }));
  }

  addSharedFile(filePath: string): SharedFile | null {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return null;

      // Avoid duplicate entries for the same absolute path
      const resolved = path.resolve(filePath);
      for (const existing of this.sharedFiles.values()) {
        if (existing.path === resolved) {
          existing.size = stat.size;
          this.broadcastSharedFiles();
          return existing;
        }
      }

      const item: SharedFile = {
        id: crypto.randomBytes(12).toString('base64url'),
        name: path.basename(resolved),
        path: resolved,
        size: stat.size,
        addedAt: Date.now()
      };
      this.sharedFiles.set(item.id, item);
      this.broadcastSharedFiles();
      return item;
    } catch {
      return null;
    }
  }

  removeSharedFile(fileId: string): boolean {
    const removed = this.sharedFiles.delete(fileId);
    if (removed) {
      this.broadcastSharedFiles();
    }
    return removed;
  }

  broadcastText(text: string): void {
    const safe = text.slice(0, MAX_TEXT_LENGTH);
    this.broadcastApproved({ type: 'text', text: safe });
  }

  broadcastClipboard(text: string): void {
    const safe = text.slice(0, MAX_TEXT_LENGTH);
    this.broadcastApproved({ type: 'clip', text: safe });
  }

  private broadcastSharedFiles(): void {
    this.broadcastApproved({
      type: 'files',
      files: this.getPublicSharedFiles()
    });
  }

  private broadcastApproved(message: Record<string, unknown>): void {
    const encoded = JSON.stringify(message);
    for (const session of this.devicesById.values()) {
      if (session.device?.status === 'approved' && session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(encoded);
      }
    }
  }

  private sendJson(ws: WebSocket, message: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private emitDevicesChanged(): void {
    this.options.onDevicesChanged?.(this.getConnectedDevices());
  }

  private setSecurityHeaders(res: http.ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
  }

  private parseUrl(req: http.IncomingMessage): URL | null {
    try {
      return new URL(req.url || '/', 'http://localhost');
    } catch {
      return null;
    }
  }

  private isValidToken(url: URL): boolean {
    const supplied = url.searchParams.get('t') || '';
    return supplied.length > 0 && tokensEqual(supplied, this.token);
  }

  private handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = this.parseUrl(req);
    if (!url || url.pathname !== '/ws' || !this.isValidToken(url)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  private handleWsConnection(ws: WebSocket, req: http.IncomingMessage): void {
    const rawIp = req.socket.remoteAddress || 'unknown';
    const ip = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;

    const session: ClientSession = {
      ws,
      isAlive: true,
      device: null
    };
    this.sessions.add(session);

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('message', (data) => {
      void this.handleWsMessage(session, ip, data);
    });

    ws.on('close', () => {
      this.sessions.delete(session);
      if (session.device && this.devicesById.get(session.device.id) === session) {
        this.devicesById.delete(session.device.id);
        this.emitDevicesChanged();
      }
    });

    ws.on('error', () => {
      // Handled via close
    });
  }

  private async handleWsMessage(
    session: ClientSession,
    ip: string,
    rawData: WebSocket.RawData
  ): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== 'object') return;
      parsed = obj as Record<string, unknown>;
    } catch {
      return;
    }

    const type = parsed.type;

    if (type === 'hello') {
      // Ignore duplicate hello on an already registered session
      if (session.device) return;

      const rawId = typeof parsed.id === 'string' ? parsed.id : '';
      if (!DEVICE_ID_REGEX.test(rawId)) {
        this.sendJson(session.ws, { type: 'denied' });
        session.ws.close(CLOSE_DEVICE_DENIED, 'Invalid device ID');
        return;
      }

      const name = sanitizeDeviceName(parsed.name);

      // Replace any existing socket for the same device ID
      const previous = this.devicesById.get(rawId);
      if (previous && previous !== session) {
        this.devicesById.delete(rawId);
        this.sessions.delete(previous);
        try {
          previous.ws.close(1000, 'Replaced by new connection');
        } catch {
          previous.ws.terminate();
        }
      }

      const trusted = this.options.isDeviceTrusted(rawId);
      const device: ConnectedDevice = {
        id: rawId,
        name,
        ip,
        status: trusted ? 'approved' : 'pending',
        connectedAt: Date.now()
      };

      session.device = device;
      this.devicesById.set(rawId, session);
      this.emitDevicesChanged();

      if (trusted) {
        this.sendReady(session.ws);
        return;
      }

      this.sendJson(session.ws, { type: 'pending' });
      let approved = false;
      try {
        approved = await this.options.requestApproval({ ...device });
      } catch {
        approved = false;
      }

      // Check if this session is still active and current
      if (
        session.ws.readyState !== WebSocket.OPEN ||
        this.devicesById.get(rawId) !== session
      ) {
        return;
      }

      if (!approved) {
        this.devicesById.delete(rawId);
        this.sessions.delete(session);
        this.sendJson(session.ws, { type: 'denied' });
        session.ws.close(CLOSE_DEVICE_DENIED, 'Denied by user');
        this.emitDevicesChanged();
        return;
      }

      device.status = 'approved';
      this.emitDevicesChanged();
      this.sendReady(session.ws);
      return;
    }

    // Ignore ALL messages other than hello until the device is approved
    if (!session.device || session.device.status !== 'approved') {
      return;
    }

    switch (type) {
      case 'control': {
        if (!this.controlEnabled) return;
        const payload = parsed.payload as ControlPayload | undefined;
        if (payload && typeof payload === 'object' && typeof payload.action === 'string') {
          this.options.onControl?.({ ...session.device }, payload);
        }
        break;
      }

      case 'clip': {
        if (typeof parsed.text === 'string') {
          const text = parsed.text.slice(0, MAX_TEXT_LENGTH);
          this.options.onClip?.({ ...session.device }, text);
        }
        break;
      }

      case 'text': {
        if (typeof parsed.text === 'string') {
          const text = parsed.text.slice(0, MAX_TEXT_LENGTH);
          this.options.onText?.({ ...session.device }, text);
        }
        break;
      }

      case 'getClip': {
        const clipText = this.options.getClipboardText().slice(0, MAX_TEXT_LENGTH);
        this.sendJson(session.ws, { type: 'clip', text: clipText });
        break;
      }

      default:
        break;
    }
  }

  private sendReady(ws: WebSocket): void {
    this.sendJson(ws, {
      type: 'ready',
      pcName: this.pcName,
      controlEnabled: this.controlEnabled,
      clipboardSync: this.clipboardSync,
      files: this.getPublicSharedFiles()
    });
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    this.setSecurityHeaders(res);

    const url = this.parseUrl(req);
    if (!url) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const method = req.method || 'GET';

    // 1. Static whitelisted phone app routes (no token required)
    if (method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_WHITELIST, url.pathname)) {
      const entry = STATIC_WHITELIST[url.pathname];
      const filePath = path.join(this.options.phoneDir, entry.file);
      try {
        const content = await fs.promises.readFile(filePath);
        res.writeHead(200, { 'Content-Type': entry.contentType });
        res.end(content);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      }
      return;
    }

    // 2. Every other route requires a valid token
    if (!this.isValidToken(url)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Unauthorized');
      return;
    }

    // 3. Upload endpoint: POST /api/upload?t=<token>&name=<filename>
    if (method === 'POST' && url.pathname === '/api/upload') {
      await this.handleUpload(req, res, url);
      return;
    }

    // 4. Download endpoint: GET /api/files/:id?t=<token>
    if (method === 'GET' && url.pathname.startsWith('/api/files/')) {
      const fileId = decodeURIComponent(url.pathname.slice('/api/files/'.length));
      await this.handleDownload(res, fileId);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  private async openUniqueExclusiveFile(
    dir: string,
    sanitizedName: string
  ): Promise<{ handle: fs.promises.FileHandle; fileName: string; filePath: string }> {
    await fs.promises.mkdir(dir, { recursive: true });

    const ext = path.posix.extname(sanitizedName);
    const stem = ext ? sanitizedName.slice(0, -ext.length) : sanitizedName;

    for (let index = 0; index < 10_000; index++) {
      const candidateName = index === 0 ? sanitizedName : `${stem} (${index})${ext}`;
      const candidatePath = path.join(dir, candidateName);
      try {
        const handle = await fs.promises.open(candidatePath, 'wx');
        return { handle, fileName: candidateName, filePath: candidatePath };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Could not allocate a unique filename');
  }

  private async handleUpload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ): Promise<void> {
    const rawHeader = req.headers['x-device-id'];
    const deviceId = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || '';
    const session = this.devicesById.get(deviceId);

    if (!session || !session.device || session.device.status !== 'approved') {
      req.resume();
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Device not approved' }));
      return;
    }

    const rawName = url.searchParams.get('name') || 'file';
    const safeName = sanitizeFilename(rawName);
    const downloadDir = this.options.getDownloadDir();

    let handle: fs.promises.FileHandle;
    let savedName: string;
    let savedPath: string;

    try {
      const opened = await this.openUniqueExclusiveFile(downloadDir, safeName);
      handle = opened.handle;
      savedName = opened.fileName;
      savedPath = opened.filePath;
    } catch {
      req.resume();
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Failed to create file' }));
      return;
    }

    const writeStream = handle.createWriteStream({ autoClose: true });
    let bytesWritten = 0;
    let finished = false;
    let cleanedUp = false;

    const cleanupPartial = () => {
      if (cleanedUp || finished) return;
      cleanedUp = true;
      writeStream.destroy();
      fs.unlink(savedPath, () => {
        // Ignore cleanup errors
      });
    };

    req.on('data', (chunk: Buffer) => {
      bytesWritten += chunk.length;
    });

    req.on('aborted', () => {
      cleanupPartial();
    });

    req.on('error', () => {
      cleanupPartial();
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Upload interrupted' }));
      }
    });

    writeStream.on('error', () => {
      cleanupPartial();
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Failed to write file' }));
      }
    });

    writeStream.on('finish', () => {
      if (cleanedUp) return;
      finished = true;
      this.options.onFileReceived?.(
        { ...session.device! },
        {
          fileName: savedName,
          filePath: savedPath,
          size: bytesWritten
        }
      );
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, name: savedName, size: bytesWritten }));
      }
    });

    req.pipe(writeStream);
  }

  private async handleDownload(res: http.ServerResponse, fileId: string): Promise<void> {
    const file = this.sharedFiles.get(fileId);
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(file.path);
      if (!stat.isFile()) {
        res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Gone');
        return;
      }
    } catch {
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Gone');
      return;
    }

    const asciiFallback = file.name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
    const encodedUtf8 = encodeURIComponent(file.name);

    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stat.size),
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`
    });

    const stream = fs.createReadStream(file.path);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Read error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  }
}
