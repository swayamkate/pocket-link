export interface ApprovedDeviceRecord {
  name: string;
  approvedAt: number;
}

export interface AppSettings {
  controlEnabled: boolean;
  clipboardSync: boolean;
  launchAtLogin: boolean;
  downloadDir: string;
  approvedDevices: Record<string, ApprovedDeviceRecord>;
}

export interface ConnectedDevice {
  id: string;
  name: string;
  ip: string;
  status: 'pending' | 'approved';
  connectedAt: number;
}

export interface SharedFilePublic {
  id: string;
  name: string;
  size: number;
}

export interface SharedFile extends SharedFilePublic {
  path: string;
  addedAt: number;
}

export type InboxItemKind = 'text' | 'clipboard' | 'file';

export interface InboxItem {
  id: string;
  kind: InboxItemKind;
  deviceId: string;
  deviceName: string;
  timestamp: number;
  text?: string;
  fileName?: string;
  fileSize?: number;
}

export type KeyModifier = 'mod' | 'ctrl' | 'alt' | 'shift' | 'meta';

export type MediaAction =
  | 'playpause'
  | 'next'
  | 'prev'
  | 'volup'
  | 'voldown'
  | 'mute';

export type ControlPayload =
  | { action: 'move'; dx: number; dy: number }
  | { action: 'click'; button: 'left' | 'right' }
  | { action: 'mouseDown'; button: 'left' | 'right' }
  | { action: 'mouseUp'; button: 'left' | 'right' }
  | { action: 'scroll'; dx: number; dy: number }
  | { action: 'type'; text: string }
  | { action: 'key'; key: string; modifiers?: KeyModifier[] }
  | { action: 'media'; mediaAction: MediaAction };

export interface PairingInfo {
  url: string;
  qrDataUrl: string;
  ip: string;
  port: number;
  token: string;
}

export interface AppStateSnapshot {
  pairing: PairingInfo;
  devices: ConnectedDevice[];
  sharedFiles: SharedFile[];
  inbox: InboxItem[];
  settings: AppSettings;
  inputAvailable: boolean;
  inputError: string | null;
  isPackaged: boolean;
  platform: string;
}

export interface PocketLinkAPI {
  getState: () => Promise<AppStateSnapshot>;
  onStateChange: (callback: (state: AppStateSnapshot) => void) => () => void;
  rotateToken: () => Promise<void>;
  disconnectDevice: (deviceId: string) => Promise<void>;
  sendText: (text: string) => Promise<void>;
  sendClipboard: () => Promise<{ ok: boolean; error?: string }>;
  shareFiles: (filePaths: string[]) => Promise<void>;
  pickAndShareFiles: () => Promise<void>;
  unshareFile: (fileId: string) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  revealInboxFile: (itemId: string) => Promise<void>;
  clearInbox: () => Promise<void>;
  updateSettings: (
    patch: Partial<Pick<AppSettings, 'controlEnabled' | 'clipboardSync' | 'launchAtLogin'>>
  ) => Promise<void>;
  chooseDownloadDir: () => Promise<void>;
  openDownloadDir: () => Promise<void>;
  getPathForFile: (file: File) => string;
}
