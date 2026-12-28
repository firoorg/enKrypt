import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';
import { BaseFiroWallet } from '@/providers/bitcoin/libs/firo-wallet/base-firo-wallet';

type SetsUpdateResult = {
  tags: string[];
};

export type TagsSyncOptions = {
  intervalMs?: number;
  onUpdate?: (results: SetsUpdateResult) => void;
  onError?: (error: unknown) => void;
  onComplete?: () => void;
};

const wallet = new BaseFiroWallet();
const db = new IndexedDBHelper();

const fetchTagPairs = async (offset: number) => {
  const { tagsandtxids } = await wallet.getUsedCoinsTagsTxHashes(offset);
  if (
    !Array.isArray(tagsandtxids) ||
    tagsandtxids.some(
      pair =>
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        pair.some(value => typeof value !== 'string' || !value),
    )
  ) {
    throw new Error('Invalid Spark spent tags');
  }
  return tagsandtxids;
};

export const syncTagsOnce = async (): Promise<SetsUpdateResult> => {
  const local = await db.readData<{
    tags: string[];
    txHashes: [string, string][];
  }>(DB_DATA_KEYS.usedCoinsTags);

  // The pair RPC takes a count to skip. Include the last known spend to
  // detect a changed or shortened chain before appending anything.
  const cached = local?.txHashes ?? [];
  const overlap = cached[cached.length - 1];
  const offset = Math.max(0, cached.length - 1);
  const pairs = await fetchTagPairs(offset);
  let txHashes = pairs;
  if (overlap && overlap[0] === pairs[0]?.[0] && overlap[1] === pairs[0]?.[1]) {
    if (
      pairs.length === 1 &&
      local.tags?.length === cached.length &&
      local.tags.every((tag, i) => tag === cached[i]?.[0])
    ) {
      return { tags: [] };
    }
    txHashes = cached.concat(pairs.slice(1));
  } else if (offset) {
    txHashes = await fetchTagPairs(0);
  }

  const tags = txHashes.map(([tag]) => tag);
  await db.saveData(DB_DATA_KEYS.usedCoinsTags, { tags, txHashes });
  return { tags };
};

export const startTagSetSync = (options?: TagsSyncOptions) => {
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
      const updates = await syncTagsOnce();

      if (updates?.tags?.length) {
        options?.onUpdate?.(updates);
      }

      fireCompleteOnce();
    } catch (error) {
      options?.onError?.(error);

      fireCompleteOnce();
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
