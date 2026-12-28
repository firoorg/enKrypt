import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';
import { MyCoinModel } from '@/providers/bitcoin/libs/electrum-client/abstract-electrum';
import { reconcilePendingSpentTags } from './markCoinsAsPendingSpent';

// txHash is the spending tx as the server sends it (base64, reversed bytes).
export type SyncedSparkCoin = MyCoinModel & {
  txHash?: string | null;
  // Keep the scan's independent spent flag while a tag also marks this coin.
  metadataUsed?: boolean;
};

const db = new IndexedDBHelper();

export const markCoinsAsUsed = async (
  walletId: string,
  resetId?: string,
): Promise<SyncedSparkCoin[]> => {
  const usedCoinsTags = await db.readData<{
    tags: string[];
    txHashes: [string, string][];
  }>(DB_DATA_KEYS.usedCoinsTags);
  const coinsTagsSet = new Set(usedCoinsTags?.tags ?? []);

  const myCoins = await db.readData<SyncedSparkCoin[]>(DB_DATA_KEYS.myCoins);

  if (!myCoins?.length || !usedCoinsTags?.tags) {
    await reconcilePendingSpentTags(coinsTagsSet);
    return myCoins ?? [];
  }

  const txHashesMap = new Map(usedCoinsTags.txHashes || []);
  const updatedCoins: SyncedSparkCoin[] = myCoins.map(coin => {
    if (!coinsTagsSet.has(coin.tag)) {
      // A replacement tag list can detach a previously confirmed spend.
      if (!coin.txHash) return coin;
      return { ...coin, isUsed: !!coin.metadataUsed, txHash: null };
    }
    return {
      ...coin,
      metadataUsed: coin.txHash ? coin.metadataUsed : coin.isUsed,
      isUsed: true,
      txHash: txHashesMap.get(coin.tag) || null,
    };
  });

  // Spark history is rebuilt from these coins afterwards (rebuildSparkHistory),
  // so the balance no longer waits on fetching their txs.
  await db.saveData(DB_DATA_KEYS.myCoins, updatedCoins, walletId, resetId);
  // Keep the reservation until the confirmed spend is durably recorded.
  await reconcilePendingSpentTags(coinsTagsSet);

  return updatedCoins;
};
