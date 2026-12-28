import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';
import { BaseFiroWallet } from '@/providers/bitcoin/libs/firo-wallet/base-firo-wallet';
import type { AnonymitySetMetaModel } from '@/providers/bitcoin/libs/electrum-client/abstract-electrum';
import { getSetsFromDb } from '@/libs/utils/updateAndSync/getSetsFromDb';
import { syncTagsOnce } from '@/libs/utils/updateAndSync/updateTagsSet';

export type StoredAnonymitySet = {
  coins: string[][];
  blockHash: string;
  setHash: string;
};

export type CoinSetSyncOptions = {
  intervalMs?: number;
  onUpdate?: () => void | Promise<void>;
  onError?: (error: unknown) => void;
  onComplete?: () => void;
};

const wallet = new BaseFiroWallet();
const db = new IndexedDBHelper();

const fetchCoinsForSet = async (
  setId: number,
  meta: AnonymitySetMetaModel,
  local?: StoredAnonymitySet,
) => {
  const sector = async (start: number, end: number) => {
    const { coins } = await wallet.fetchAnonymitySetSector(
      setId,
      meta.blockHash,
      start,
      end,
    );
    if (
      !Array.isArray(coins) ||
      coins.length !== end - start ||
      coins.some(
        coin =>
          !Array.isArray(coin) ||
          typeof coin[0] !== 'string' ||
          !coin[0] ||
          typeof coin[1] !== 'string' ||
          !coin[1] ||
          typeof coin[2] !== 'string',
      )
    ) {
      throw new Error('Incomplete Spark anonymity set');
    }
    return coins;
  };

  // Newest coins come first. Check the boundary before reusing the tail.
  if (local?.coins.length && meta.size > local.coins.length) {
    const count = meta.size - local.coins.length;
    const prefix = await sector(0, count + 1);
    if (prefix[count]?.every((value, i) => value === local.coins[0]?.[i])) {
      return prefix.slice(0, count).concat(local.coins);
    }
  }
  const middle = Math.floor(meta.size / 2);
  if (!middle) return sector(0, meta.size);
  const chunks = await Promise.all([
    sector(0, middle),
    sector(middle, meta.size),
  ]);
  return chunks.flat();
};

export const syncCoinSetsOnce = async (): Promise<boolean> => {
  const [remoteMetas, localSets] = await Promise.all([
    wallet.getAllSparkAnonymitySetMeta(),
    getSetsFromDb(),
    syncTagsOnce(),
  ]);

  if (!Array.isArray(remoteMetas) || !remoteMetas.length) {
    throw new Error('Missing Spark anonymity sets');
  }

  const sets = await Promise.all(
    remoteMetas.map(async (meta, index) => {
      if (
        !Number.isSafeInteger(meta.size) ||
        meta.size <= 0 ||
        !meta.blockHash ||
        typeof meta.setHash !== 'string'
      ) {
        throw new Error('Invalid Spark anonymity set metadata');
      }
      const local = localSets[index];
      if (
        local?.setHash === meta.setHash &&
        local.blockHash === meta.blockHash &&
        local.coins.length === meta.size
      ) {
        return local;
      }

      const coins = await fetchCoinsForSet(index + 1, meta, local);
      if (new Set(coins.map(coin => coin[0])).size !== meta.size) {
        throw new Error('Duplicate Spark coins in anonymity set');
      }
      return { blockHash: meta.blockHash, setHash: meta.setHash, coins };
    }),
  );

  const changed = sets.findIndex((set, index) => set !== localSets[index]);
  if (changed < 0 && sets.length === localSets.length) return false;

  // Invalidate the scan first. An interrupted write can cause a rescan, but
  // must never cause the worker to skip a changed or newly downloaded set.
  const cursor = await db.readData<number>(DB_DATA_KEYS.lastCheckedSetIndex);
  const first = changed < 0 ? sets.length - 1 : changed;
  const start =
    Number.isInteger(cursor) && cursor >= 0 ? Math.min(cursor, first) : 0;
  await db.saveData(DB_DATA_KEYS.lastCheckedSetIndex, start);
  await db.saveData(DB_DATA_KEYS.sets, sets);
  return true;
};

export const startCoinSetSync = (options?: CoinSetSyncOptions) => {
  const intervalMs = options?.intervalMs ?? 60_000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let isRunning = false;
  let hasCompletedOnce = false;

  const fireCompleteOnce = () => {
    if (!hasCompletedOnce) {
      hasCompletedOnce = true;
      options?.onComplete?.();
    }
  };

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(run, intervalMs);
  };

  const run = async () => {
    if (isRunning) {
      scheduleNext();
      return;
    }

    isRunning = true;
    try {
      if (await syncCoinSetsOnce()) {
        await options?.onUpdate?.();
      }

      fireCompleteOnce();
    } catch (error) {
      options?.onError?.(error);
    } finally {
      isRunning = false;
      scheduleNext();
    }
  };

  run();

  return () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
};
