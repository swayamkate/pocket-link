import fs from 'fs';
import path from 'path';
import type { AppSettings } from '../shared/types';

export class SettingsStore {
  private readonly filePath: string;
  private settings: AppSettings;

  constructor(userDataDir: string, defaultDownloadDir: string) {
    this.filePath = path.join(userDataDir, 'settings.json');
    this.settings = this.load(defaultDownloadDir);
  }

  private getDefaults(defaultDownloadDir: string): AppSettings {
    return {
      controlEnabled: true,
      clipboardSync: false,
      launchAtLogin: false,
      downloadDir: defaultDownloadDir,
      approvedDevices: {}
    };
  }

  private load(defaultDownloadDir: string): AppSettings {
    const defaults = this.getDefaults(defaultDownloadDir);
    try {
      if (!fs.existsSync(this.filePath)) {
        return defaults;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        controlEnabled:
          typeof parsed.controlEnabled === 'boolean'
            ? parsed.controlEnabled
            : defaults.controlEnabled,
        clipboardSync:
          typeof parsed.clipboardSync === 'boolean'
            ? parsed.clipboardSync
            : defaults.clipboardSync,
        launchAtLogin:
          typeof parsed.launchAtLogin === 'boolean'
            ? parsed.launchAtLogin
            : defaults.launchAtLogin,
        downloadDir:
          typeof parsed.downloadDir === 'string' && parsed.downloadDir.trim().length > 0
            ? parsed.downloadDir
            : defaults.downloadDir,
        approvedDevices:
          parsed.approvedDevices && typeof parsed.approvedDevices === 'object'
            ? parsed.approvedDevices
            : {}
      };
    } catch {
      return defaults;
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.settings, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getSettings(): AppSettings {
    return {
      ...this.settings,
      approvedDevices: { ...this.settings.approvedDevices }
    };
  }

  updateSettings(patch: Partial<Omit<AppSettings, 'approvedDevices'>>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch
    };
    this.save();
    return this.getSettings();
  }

  isDeviceApproved(deviceId: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.settings.approvedDevices, deviceId);
  }

  approveDevice(deviceId: string, name: string): void {
    this.settings.approvedDevices[deviceId] = {
      name,
      approvedAt: Date.now()
    };
    this.save();
  }
}
