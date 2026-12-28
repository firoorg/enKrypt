import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepSpentFlags } from '../updateAndSync/keepSpentFlags';
import { markCoinsAsUsed } from '../updateAndSync/markCoinsAsUsed';
import { sumSparkCoins } from '../updateAndSync/sumSparkCoins';
import { syncTagsOnce } from '../updateAndSync/updateTagsSet';
import { syncCoinSetsOnce } from '../updateAndSync/updateCoinSet';

const { storage, wallet } = vi.hoisted(() => ({
  storage: new Map(),
  wallet: {
    getUsedCoinsTagsTxHashes: vi.fn(),
    getUsedSparkCoinsTags: vi.fn(),
    getAllSparkAnonymitySetMeta: vi.fn(),
    fetchAnonymitySetSector: vi.fn(),
  },
}));
vi.mock('@/providers/bitcoin/libs/firo-wallet/base-firo-wallet', () => ({
  BaseFiroWallet: class {
    constructor() {
      return wallet;
    }
  },
}));
vi.mock('../updateAndSync/markCoinsAsPendingSpent', () => ({
  reconcilePendingSpentTags: vi.fn(),
}));
vi.mock('@action/db/indexedDB', () => ({
  DB_DATA_KEYS: {
    usedCoinsTags: 'tags',
    myCoins: 'coins',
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

describe('anonymity set synchronization', () => {
  const coin = (id: string) => [id, 'tx-' + id, 'context'];
  const set = (id: string, ...ids: string[]) => ({
    blockHash: 'block-' + id,
    setHash: id,
    coins: ids.map(coin),
  });
  const original = [set('old', 'a', 'b'), set('last', 'c')];

  beforeEach(() => {
    storage.set('sets', original);
    storage.set('cursor', 1);
    wallet.getUsedCoinsTagsTxHashes.mockResolvedValue({ tagsandtxids: [] });
    wallet.getUsedSparkCoinsTags.mockResolvedValue({ tags: [] });
  });

  const remote = (...sets: typeof original) => {
    wallet.getAllSparkAnonymitySetMeta.mockResolvedValue(
      sets.map(({ coins, ...meta }) => ({ ...meta, size: coins.length })),
    );
    wallet.fetchAnonymitySetSector.mockImplementation(
      async (id: number, _: string, start: number, end: number) => ({
        coins: sets[id - 1]!.coins.slice(start, end),
      }),
    );
  };

  it('keeps unchanged sets and the cursor intact', async () => {
    remote(...original);
    await syncCoinSetsOnce();
    expect(wallet.fetchAnonymitySetSector).not.toHaveBeenCalled();
    expect(storage.get('sets')).toBe(original);
    expect(storage.get('cursor')).toBe(1);
  });

  it('replaces a changed earlier set and rewinds scanning', async () => {
    const replacement = [set('new', 'x', 'a'), original[1]!];
    remote(...replacement);
    await syncCoinSetsOnce();
    expect(storage.get('sets')).toEqual(replacement);
    expect(storage.get('cursor')).toBe(0);
  });

  it('removes dropped sets and coins', async () => {
    const replacement = set('new', 'b');
    remote(replacement);
    await syncCoinSetsOnce();
    expect(storage.get('sets')).toEqual([replacement]);
  });

  it.each(['a', 'x'])('checks overlap when a set grows with %s', async id => {
    const grown = [set('new', 'z', id, 'b'), original[1]!];
    remote(...grown);
    await syncCoinSetsOnce();
    expect(storage.get('sets')).toEqual(grown);
  });

  it('does not commit partial sets on a truncated sector', async () => {
    remote(set('new', 'b'), set('changed', 'd', 'c'));
    wallet.fetchAnonymitySetSector.mockResolvedValue({ coins: [] });
    await expect(syncCoinSetsOnce()).rejects.toThrow();
    expect(storage.get('sets')).toBe(original);
    expect(storage.get('cursor')).toBe(1);
  });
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

  it.each([false, true])(
    'reconciles detached spends after replacement (empty %s)',
    async empty => {
      const output = { coin: ['mint'], setHash: 'h', setId: 1 };
      const scanned = [
        { ...output, tag: 'a', value: 30n, isUsed: true },
        { ...output, tag: 'b', value: 50n, isUsed: false },
      ];
      storage.set('coins', scanned);
      const saved = await markCoinsAsUsed('wallet');
      expect(sumSparkCoins(saved)).toBe('0');
      const txHashes = empty ? [] : [['x', '3']];
      wallet.getUsedCoinsTagsTxHashes.mockImplementation(
        async (offset: number) => ({ tagsandtxids: txHashes.slice(offset) }),
      );
      await syncTagsOnce();
      if (!empty) storage.set('coins', keepSpentFlags(saved, scanned));
      const updated = await markCoinsAsUsed('wallet');
      expect(updated[0]).toMatchObject({ isUsed: true, txHash: null });
      expect(updated[1]).toMatchObject({ isUsed: false, txHash: null });
      expect(sumSparkCoins(storage.get('coins'))).toBe('50');
    },
  );

  it('retains valid data after a malformed response', async () => {
    wallet.getUsedCoinsTagsTxHashes.mockResolvedValue({
      tagsandtxids: [['c']],
    });
    await expect(syncTagsOnce()).rejects.toThrow();
    expect(storage.get('tags')).toBe(old);
  });
});
