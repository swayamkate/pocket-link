import type { PocketLinkAPI } from '../shared/types';

declare global {
  interface Window {
    pocketlink: PocketLinkAPI;
  }
}

export {};
