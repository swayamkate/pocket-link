import type { ControlPayload, KeyModifier, MediaAction } from '../shared/types';

type NutModule = typeof import('@nut-tree-fork/nut-js');

const MAX_MOVE_DELTA = 400;
const MAX_SCROLL_STEPS = 40;
const MAX_TYPE_LENGTH = 2000;

const STANDALONE_KEYS = new Set([
  'enter',
  'backspace',
  'delete',
  'escape',
  'tab',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown'
]);

const MODIFIER_KEYS = new Set<KeyModifier>(['mod', 'ctrl', 'alt', 'shift', 'meta']);

const MEDIA_ACTIONS = new Set<MediaAction>([
  'playpause',
  'next',
  'prev',
  'volup',
  'voldown',
  'mute'
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

export class InputController {
  private nut: NutModule | null = null;
  private loaded = false;
  private loadError: string | null = null;
  private enabled = true;

  private pendingDx = 0;
  private pendingDy = 0;
  private flushingMove = false;

  async init(): Promise<boolean> {
    if (this.loaded) {
      return this.nut !== null;
    }
    this.loaded = true;

    try {
      const mod = (await import('@nut-tree-fork/nut-js')) as NutModule;
      mod.mouse.config.autoDelayMs = 0;
      mod.keyboard.config.autoDelayMs = 0;
      this.nut = mod;
      this.loadError = null;
      return true;
    } catch (err) {
      this.nut = null;
      this.loadError = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  isAvailable(): boolean {
    return this.nut !== null;
  }

  getError(): string | null {
    return this.loadError;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.pendingDx = 0;
      this.pendingDy = 0;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async handleControl(payload: ControlPayload): Promise<void> {
    if (!this.enabled) return;
    if (!this.loaded) {
      await this.init();
    }
    if (!this.nut) return;

    const { mouse, keyboard, Button, Key, Point } = this.nut;

    try {
      switch (payload.action) {
        case 'move': {
          const dx = Math.round(clamp(payload.dx, -MAX_MOVE_DELTA, MAX_MOVE_DELTA));
          const dy = Math.round(clamp(payload.dy, -MAX_MOVE_DELTA, MAX_MOVE_DELTA));
          if (dx === 0 && dy === 0) return;

          this.pendingDx = clamp(this.pendingDx + dx, -MAX_MOVE_DELTA, MAX_MOVE_DELTA);
          this.pendingDy = clamp(this.pendingDy + dy, -MAX_MOVE_DELTA, MAX_MOVE_DELTA);
          void this.flushMoves();
          break;
        }

        case 'click': {
          const btn = payload.button === 'right' ? Button.RIGHT : Button.LEFT;
          await mouse.click(btn);
          break;
        }

        case 'mouseDown': {
          const btn = payload.button === 'right' ? Button.RIGHT : Button.LEFT;
          await mouse.pressButton(btn);
          break;
        }

        case 'mouseUp': {
          const btn = payload.button === 'right' ? Button.RIGHT : Button.LEFT;
          await mouse.releaseButton(btn);
          break;
        }

        case 'scroll': {
          const dx = Math.round(clamp(payload.dx, -MAX_SCROLL_STEPS, MAX_SCROLL_STEPS));
          const dy = Math.round(clamp(payload.dy, -MAX_SCROLL_STEPS, MAX_SCROLL_STEPS));
          if (dy > 0) {
            await mouse.scrollDown(dy);
          } else if (dy < 0) {
            await mouse.scrollUp(Math.abs(dy));
          }
          if (dx > 0) {
            await mouse.scrollRight(dx);
          } else if (dx < 0) {
            await mouse.scrollLeft(Math.abs(dx));
          }
          break;
        }

        case 'type': {
          if (typeof payload.text !== 'string') return;
          const sanitized = payload.text.replace(/\0/g, '').slice(0, MAX_TYPE_LENGTH);
          if (sanitized.length === 0) return;
          await keyboard.type(sanitized);
          break;
        }

        case 'key': {
          if (typeof payload.key !== 'string') return;
          const keyName = payload.key.trim().toLowerCase();
          const rawMods = Array.isArray(payload.modifiers) ? payload.modifiers : [];
          const validMods = rawMods.filter((m): m is KeyModifier => MODIFIER_KEYS.has(m));

          const isSingleLetterOrDigit = /^[a-z0-9]$/.test(keyName);
          if (isSingleLetterOrDigit && validMods.length === 0) {
            // Letters and digits are only allowed together with a modifier (shortcuts), never alone.
            return;
          }
          if (!isSingleLetterOrDigit && !STANDALONE_KEYS.has(keyName)) {
            return;
          }

          const mappedKey = this.mapKey(Key, keyName);
          if (mappedKey === null) return;

          const mappedMods: number[] = [];
          for (const mod of validMods) {
            const mk = this.mapModifier(Key, mod);
            if (mk !== null && !mappedMods.includes(mk)) {
              mappedMods.push(mk);
            }
          }

          const combo = [...mappedMods, mappedKey];
          await keyboard.pressKey(...combo);
          await keyboard.releaseKey(...combo);
          break;
        }

        case 'media': {
          if (!MEDIA_ACTIONS.has(payload.mediaAction)) return;
          const mediaKey = this.mapMediaKey(Key, payload.mediaAction);
          if (mediaKey === null) return;
          await keyboard.pressKey(mediaKey);
          await keyboard.releaseKey(mediaKey);
          break;
        }

        default:
          break;
      }
    } catch {
      // Ignore individual OS input failures (e.g. missing Accessibility permission) so the app stays responsive.
    }

    void Point;
  }

  private async flushMoves(): Promise<void> {
    if (this.flushingMove || !this.nut) return;
    this.flushingMove = true;

    try {
      const { mouse, Point } = this.nut;
      while (this.enabled && (this.pendingDx !== 0 || this.pendingDy !== 0)) {
        const dx = Math.round(this.pendingDx);
        const dy = Math.round(this.pendingDy);
        this.pendingDx = 0;
        this.pendingDy = 0;

        if (dx === 0 && dy === 0) break;

        const current = await mouse.getPosition();
        await mouse.setPosition(new Point(current.x + dx, current.y + dy));
      }
    } catch {
      this.pendingDx = 0;
      this.pendingDy = 0;
    } finally {
      this.flushingMove = false;
    }
  }

  private mapModifier(Key: NutModule['Key'], mod: KeyModifier): number | null {
    switch (mod) {
      case 'mod':
        return process.platform === 'darwin' ? Key.LeftSuper : Key.LeftControl;
      case 'ctrl':
        return Key.LeftControl;
      case 'alt':
        return Key.LeftAlt;
      case 'shift':
        return Key.LeftShift;
      case 'meta':
        return Key.LeftSuper;
      default:
        return null;
    }
  }

  private mapKey(Key: NutModule['Key'], keyName: string): number | null {
    const specialMap: Record<string, number | undefined> = {
      enter: Key.Return ?? Key.Enter,
      backspace: Key.Backspace,
      delete: Key.Delete,
      escape: Key.Escape,
      tab: Key.Tab,
      space: Key.Space,
      up: Key.Up,
      down: Key.Down,
      left: Key.Left,
      right: Key.Right,
      home: Key.Home,
      end: Key.End,
      pageup: Key.PageUp,
      pagedown: Key.PageDown
    };

    if (keyName in specialMap) {
      return specialMap[keyName] ?? null;
    }

    if (/^[a-z]$/.test(keyName)) {
      const letterKey = Key[keyName.toUpperCase() as keyof typeof Key];
      return typeof letterKey === 'number' ? letterKey : null;
    }

    if (/^[0-9]$/.test(keyName)) {
      const numKey = Key[`Num${keyName}` as keyof typeof Key];
      return typeof numKey === 'number' ? numKey : null;
    }

    return null;
  }

  private mapMediaKey(Key: NutModule['Key'], action: MediaAction): number | null {
    const mediaMap: Record<MediaAction, number | undefined> = {
      playpause: Key.AudioPlay,
      next: Key.AudioNext,
      prev: Key.AudioPrev,
      volup: Key.AudioVolUp,
      voldown: Key.AudioVolDown,
      mute: Key.AudioMute
    };
    return mediaMap[action] ?? null;
  }
}
