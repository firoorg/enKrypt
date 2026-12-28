import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Storage } from '@enkryptcom/storage';
import BrowserStorage from './browser-storage';
import WalletMetadataStorage from './wallet-metadata-storage';
import { WALLET_LOCK } from '@/libs/keyring/wallet-lock';
import { InternalStorageNamespace } from '@/types/provider';
import DomainState from '@/libs/domain-state';
import EthereumAccountState from '@/providers/ethereum/libs/accounts-state';
import BitcoinAccountState from '@/providers/bitcoin/libs/accounts-state';
import PolkadotAccountState from '@/providers/polkadot/libs/accounts-state';
import KadenaAccountState from '@/providers/kadena/libs/accounts-state';
import SolanaAccountState from '@/providers/solana/libs/accounts-state';

const { readWalletVersion } = vi.hoisted(() => ({
  readWalletVersion: vi.fn(
    async (storage: { get(key: string): Promise<{ salt?: string } | null> }) =>
      (await storage.get('enkrypt_mnemonic'))?.salt,
  ),
}));

// Keep the real BrowserStorage -> Storage -> LocalForage persistence path.
// The wallet salt is all this boundary needs from the cryptographic keyring.
vi.mock('@enkryptcom/keyring', () => ({
  getWalletVersion: readWalletVersion,
}));
vi.mock('webextension-polyfill', () => ({
  default: {
    tabs: {
      query: async () => [{ id: 1, url: 'https://dapp.example/' }],
    },
  },
}));

const namespace = InternalStorageNamespace.evmAccountsState;
const key = 'accounts-state';
const domain = 'dapp.example';
const keyring = new BrowserStorage(InternalStorageNamespace.keyring);
const rawMetadata = new BrowserStorage(namespace);
const pending: Promise<unknown>[] = [];
const releases: (() => void)[] = [];

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => (release = resolve));
  releases.push(release);
  return { promise, release };
}

function track<T>(promise: Promise<T>): Promise<T> {
  pending.push(promise);
  // A queued rejection can precede its assertion when a reset releases a lock.
  void promise.catch(() => undefined);
  return promise;
}

async function clearWalletStorage() {
  const remaining = Object.values(InternalStorageNamespace).filter(
    name => name !== InternalStorageNamespace.keyring,
  );
  await Promise.all(remaining.map(name => new BrowserStorage(name).clear()));
  await keyring.clear();
}

async function seedWallet(salt: string) {
  await keyring.set('enkrypt_mnemonic', { salt });
}

// Exercise reset's persistence boundary without importing its UI, messaging,
// Spark database, or cryptographic keyring dependencies.
function resetWallet(replacementSalt?: string, onEntered = () => {}) {
  return track(
    navigator.locks.request(WALLET_LOCK, async () => {
      onEntered();
      await clearWalletStorage();
      if (replacementSalt !== undefined) await seedWallet(replacementSalt);
    }),
  );
}

async function holdWalletLock() {
  const entered = gate();
  const held = gate();
  track(
    navigator.locks.request(WALLET_LOCK, async () => {
      entered.release();
      await held.promise;
    }),
  );
  await entered.promise;
  return held.release;
}

beforeEach(async () => {
  readWalletVersion
    .mockReset()
    .mockImplementation(
      async storage => (await storage.get('enkrypt_mnemonic'))?.salt,
    );
  await clearWalletStorage();
  await seedWallet('wallet-a');
});

afterEach(async () => {
  // Always release gates, including when an assertion fails mid-race.
  releases.splice(0).forEach(release => release());
  await Promise.allSettled(pending.splice(0));
  vi.restoreAllMocks();
  await clearWalletStorage();
});

describe('wallet metadata storage', () => {
  it('finishes an in-flight persistent write before reset enters and erases it', async () => {
    const metadata = new WalletMetadataStorage(namespace);
    await metadata.get(key);
    const entered = gate();
    const finishWrite = gate();
    const events: string[] = [];
    const set = Storage.prototype.set;
    vi.spyOn(Storage.prototype, 'set').mockImplementation(async function (
      this: Storage,
      name,
      value,
    ) {
      if (this.namespace === namespace) {
        events.push('write entered');
        entered.release();
        await finishWrite.promise;
        await set.call(this, name, value);
        events.push('write persisted');
      } else {
        await set.call(this, name, value);
      }
    });

    const writing = track(metadata.set(key, { private: 'wallet-a' }));
    await entered.promise;
    const resetting = resetWallet(undefined, () =>
      events.push('reset entered'),
    );
    // Let an unfenced reset reach its callback before releasing persistence.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(events).toEqual(['write entered']);

    finishWrite.release();
    await Promise.all([writing, resetting]);
    expect(events).toEqual([
      'write entered',
      'write persisted',
      'reset entered',
    ]);
    expect(await rawMetadata.get(key)).toBeNull();
    expect(await keyring.get('enkrypt_mnemonic')).toBeNull();
  });

  it.each([undefined, 'wallet-b'])(
    'rejects an old write queued behind reset (replacement wallet: %s)',
    async replacement => {
      const metadata = new WalletMetadataStorage(namespace);
      await metadata.get(key);
      const release = await holdWalletLock();
      const resetting = resetWallet(replacement);
      const writing = track(metadata.set(key, { private: 'wallet-a' }));

      release();
      await resetting;
      await expect(writing).rejects.toThrow('Wallet changed');
      expect(await rawMetadata.get(key)).toBeNull();
      expect((await keyring.get('enkrypt_mnemonic'))?.salt).toBe(replacement);
    },
  );

  it('allows a fresh session to write after reset and wallet creation', async () => {
    const old = new WalletMetadataStorage(namespace);
    await old.get(key);
    await resetWallet('wallet-b');
    const fresh = new WalletMetadataStorage(namespace);
    await fresh.set(key, { private: 'wallet-b' });

    await expect(old.set(key, { private: 'wallet-a' })).rejects.toThrow(
      'Wallet changed',
    );
    expect(await fresh.get(key)).toEqual({ private: 'wallet-b' });
    expect(await rawMetadata.get(key)).toEqual({ private: 'wallet-b' });
  });

  it.each(['remove', 'clear'] as const)(
    'fences a stale %s so it cannot erase the replacement wallet metadata',
    async operation => {
      const old = new WalletMetadataStorage(namespace);
      await old.get(key);
      await resetWallet('wallet-b');
      const fresh = new WalletMetadataStorage(namespace);
      await fresh.set(key, { private: 'wallet-b' });
      await fresh.set('other', { private: 'keep' });

      const removing = operation === 'remove' ? old.remove(key) : old.clear();
      await expect(removing).rejects.toThrow('Wallet changed');
      expect(await rawMetadata.get(key)).toEqual({ private: 'wallet-b' });
      expect(await rawMetadata.get('other')).toEqual({ private: 'keep' });
    },
  );

  it.each([undefined, ''])(
    'rejects writes when the captured and current wallet version are both %s',
    async salt => {
      await keyring.clear();
      if (salt !== undefined) await seedWallet(salt);
      const metadata = new WalletMetadataStorage(namespace);

      await expect(metadata.set(key, { private: 'unowned' })).rejects.toThrow(
        'Wallet changed',
      );
      expect(await rawMetadata.get(key)).toBeNull();
    },
  );

  it('waits for constructor version capture before reading any metadata', async () => {
    await rawMetadata.set(key, { private: 'wallet-a' });
    const captured = gate();
    const finishCapture = gate();
    readWalletVersion.mockImplementationOnce(async storage => {
      const salt = (await storage.get('enkrypt_mnemonic'))?.salt;
      captured.release();
      await finishCapture.promise;
      return salt;
    });
    const reads: string[] = [];
    const get = BrowserStorage.prototype.get;
    vi.spyOn(BrowserStorage.prototype, 'get').mockImplementation(function (
      this: BrowserStorage,
      name,
    ) {
      if (this.namespace === namespace) reads.push(name);
      return get.call(this, name);
    });

    const metadata = new WalletMetadataStorage(namespace);
    const reading = track(metadata.get(key));
    await captured.promise;
    expect(readWalletVersion).toHaveBeenCalledOnce();
    expect(reads).toEqual([]);
    finishCapture.release();
    expect(await reading).toEqual({ private: 'wallet-a' });
    expect(reads).toEqual([key]);

    // The original capture remains bound to wallet-a even after later reads.
    await resetWallet('wallet-b');
    await metadata.get(key);
    await expect(metadata.set(key, { private: 'wallet-a' })).rejects.toThrow(
      'Wallet changed',
    );
    expect(await rawMetadata.get(key)).toBeNull();
  });
});

interface Consumer {
  read(): Promise<unknown>;
  write(address: string): Promise<void>;
  deleteOne(): Promise<void>;
  deleteAll(): Promise<void>;
}

const consumers: { name: string; create(): Consumer }[] = [
  {
    name: 'Ethereum accounts',
    create() {
      const state = new EthereumAccountState();
      return {
        read: () => state.getAllStates(),
        write: address => state.addApprovedAddress(address, domain),
        deleteOne: () => state.deleteState(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
  {
    name: 'Bitcoin accounts',
    create() {
      const state = new BitcoinAccountState();
      return {
        read: () => state.getAllStates(),
        write: address => state.addApprovedAddress(address, domain),
        deleteOne: () => state.deleteState(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
  {
    name: 'Solana accounts',
    create() {
      const state = new SolanaAccountState();
      return {
        read: () => state.getAllStates(),
        write: address => state.addApprovedAddress(address, domain),
        deleteOne: () => state.deleteState(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
  {
    name: 'Polkadot accounts',
    create() {
      const state = new PolkadotAccountState();
      return {
        read: () => state.getAllStates(),
        write: () => state.addApprovedDomain(domain),
        deleteOne: () => state.deleteState(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
  {
    name: 'Kadena accounts',
    create() {
      const state = new KadenaAccountState();
      return {
        read: () => state.getAllStates(),
        write: () => state.addApprovedDomain(domain),
        deleteOne: () => state.deleteState(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
  {
    name: 'domain selections',
    create() {
      const state = new DomainState();
      return {
        read: () => state.getAllStates(),
        write: address => state.setSelectedAddress(address),
        deleteOne: () => state.deleteStateByDomain(domain),
        deleteAll: () => state.deleteAllStates(),
      };
    },
  },
];

describe('wallet metadata consumers', () => {
  it.each(consumers)(
    'keeps stale $name writes and deletes out of a replacement wallet',
    async ({ create }) => {
      const old = create();
      await old.write(`0x${'a'.repeat(40)}`);
      await resetWallet('wallet-b');
      const fresh = create();
      await fresh.write(`0x${'b'.repeat(40)}`);
      const expected = await fresh.read();
      expect(expected).toHaveProperty(domain);

      await expect(old.write(`0x${'a'.repeat(40)}`)).rejects.toThrow(
        'Wallet changed',
      );
      await expect(old.deleteOne()).rejects.toThrow('Wallet changed');
      await expect(old.deleteAll()).rejects.toThrow('Wallet changed');
      expect(await fresh.read()).toEqual(expected);
    },
  );
});
