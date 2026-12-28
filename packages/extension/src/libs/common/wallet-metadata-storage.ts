import BrowserStorage from './browser-storage';
import {
  getWalletVersion,
  WALLET_LOCK,
  type WalletVersion,
} from '@/libs/keyring/wallet-lock';

// Permissions and selected addresses belong to the wallet that read them.
// Reset uses plain BrowserStorage while holding this same cross-context lock.
export default class WalletMetadataStorage extends BrowserStorage {
  #version: WalletVersion;

  constructor(namespace: string, version = getWalletVersion()) {
    super(namespace);
    this.#version = version;
    // Preserve the rejection for callers without an unhandled constructor task.
    version.catch(() => undefined);
  }

  async get(key: string) {
    await this.#version;
    return super.get(key);
  }

  async #write<T>(write: () => Promise<T>): Promise<T> {
    const version = await this.#version;
    return await navigator.locks.request(WALLET_LOCK, async () => {
      if (!version || version !== (await getWalletVersion()))
        throw new Error('Wallet changed. Please try again.');
      return write();
    });
  }

  set(key: string, value: Record<string, any>): Promise<void> {
    return this.#write(() => super.set(key, value));
  }

  remove(key: string): Promise<void> {
    return this.#write(() => super.remove(key));
  }

  clear(): Promise<void> {
    return this.#write(() => super.clear());
  }
}
