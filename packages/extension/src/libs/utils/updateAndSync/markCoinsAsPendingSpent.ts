import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';

export type PendingSpentCoinTag = {
  tag: string;
  txid: string;
  timestamp: number;
};

export const PENDING_SPENT_TTL_MS = 60 * 60 * 1000;

const db = new IndexedDBHelper();

const activeTags = (entries: PendingSpentCoinTag[] = []) => {
  const now = Date.now();
  return entries.filter(entry => now - entry.timestamp < PENDING_SPENT_TTL_MS);
};

export const getActivePendingSpentTags = async (): Promise<
  PendingSpentCoinTag[]
> => {
  const pendingSpentCoinsTags = await db.readData<PendingSpentCoinTag[]>(
    DB_DATA_KEYS.pendingSpentCoinsTags,
  );
  return activeTags(pendingSpentCoinsTags);
};

export const reconcilePendingSpentTags = (spent: Set<string>) =>
  db.updateData<PendingSpentCoinTag[]>(
    DB_DATA_KEYS.pendingSpentCoinsTags,
    entries => activeTags(entries).filter(entry => !spent.has(entry.tag)),
  );

export const markCoinsAsPendingSpent = async (
  tags: string[],
  txid: string,
): Promise<void> => {
  if (!tags.length) return;

  const timestamp = Date.now();
  await db.updateData<PendingSpentCoinTag[]>(
    DB_DATA_KEYS.pendingSpentCoinsTags,
    entries => [
      ...activeTags(entries),
      ...tags.map(tag => ({ tag, txid, timestamp })),
    ],
  );
};
