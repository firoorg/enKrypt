import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncTagsOnce } from '../updateAndSync/updateTagsSet';

const { storage, wallet } = vi.hoisted(() => ({
  storage: new Map(),
  wallet: {
    getUsedCoinsTagsTxHashes: vi.fn(),
    getUsedSparkCoinsTags: vi.fn(),
  },
}));
vi.mock('@/providers/bitcoin/libs/firo-wallet/base-firo-wallet', () => ({
  BaseFiroWallet: class {
    constructor() {
      return wallet;
    }
  },
}));
vi.mock('@action/db/indexedDB', () => ({
  DB_DATA_KEYS: {
    usedCoinsTags: 'tags',
    sets: 'sets',
    lastCheckedSetIndex: 'cursor',
  },
  IndexedDBHelper: class {
    async readData(key: string) {
      return structuredClone(storage.get(key));
    }
    async saveData(key: string, value: unknown) {
      storage.set(key, structuredClone(value));
    }
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  storage.clear();
});

describe('spent tag synchronization', () => {
  const old = {
    tags: ['a', 'b'],
    txHashes: [
      ['a', '1'],
      ['b', '2'],
    ],
  };
  beforeEach(() => {
    storage.set('tags', old);
    wallet.getUsedSparkCoinsTags.mockResolvedValue(old);
  });

  it('fetches only the overlap and new pairs and skips unchanged writes', async () => {
    wallet.getUsedCoinsTagsTxHashes.mockResolvedValueOnce({
      tagsandtxids: [['b', '2']],
    });
    await syncTagsOnce();
    expect(wallet.getUsedCoinsTagsTxHashes).toHaveBeenCalledWith(1);
    expect(wallet.getUsedSparkCoinsTags).not.toHaveBeenCalled();
    expect(storage.get('tags')).toBe(old);
    wallet.getUsedCoinsTagsTxHashes.mockResolvedValueOnce({
      tagsandtxids: [
        ['b', '2'],
        ['c', '3'],
      ],
    });
    await syncTagsOnce();
    expect(storage.get('tags')).toEqual({
      tags: ['a', 'b', 'c'],
      txHashes: [...old.txHashes, ['c', '3']],
    });
  });

  it('reloads from zero when the overlap changed without a length change', async () => {
    const txHashes = [
      ['a', '1'],
      ['x', '3'],
    ];
    wallet.getUsedCoinsTagsTxHashes.mockImplementation(
      async (offset: number) => ({ tagsandtxids: txHashes.slice(offset) }),
    );
    await syncTagsOnce();
    expect(wallet.getUsedCoinsTagsTxHashes).toHaveBeenLastCalledWith(0);
    expect(storage.get('tags')).toEqual({ tags: ['a', 'x'], txHashes });
  });

  it('retains valid data after a malformed response', async () => {
    wallet.getUsedCoinsTagsTxHashes.mockResolvedValue({
      tagsandtxids: [['c']],
    });
    await expect(syncTagsOnce()).rejects.toThrow();
    expect(storage.get('tags')).toBe(old);
  });
});
