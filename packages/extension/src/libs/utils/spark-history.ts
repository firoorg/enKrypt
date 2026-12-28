import { ActivityOptions } from '@/libs/activity-state/types';
import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';
import { activateSparkWallet } from './updateAndSync/activateSparkWallet';

export const SPARK_HISTORY_ADDRESS = 'spark-history';

export type SparkHistoryOptions = ActivityOptions & { resetId?: string };

export const getSparkResetId = () =>
  new IndexedDBHelper().readData<string | undefined>(DB_DATA_KEYS.resetId);

// Reset clears the entire storage namespace. Wait for any active writer and
// keep queued replies out until the reset ID has changed and deletion is done.
export const withSparkHistoryLock = (run: () => Promise<void>) =>
  navigator.locks.request('enkrypt-spark-history', run);

export const isSparkHistoryOptions = (options: ActivityOptions): boolean =>
  options.address === SPARK_HISTORY_ADDRESS ||
  options.address.startsWith(SPARK_HISTORY_ADDRESS + ':');

/**
 * Firo's private (Spark) wallet comes from the seed phrase and is shared by
 * every Firo account, so its history is kept in one list of its own instead
 * of under an account. Every Firo account shows it. Keeping it apart also
 * stops explorer history from pushing it out of the stored account list.
 */
export const getSparkHistoryOptions = (
  network: string,
  walletId?: string,
  resetId?: string,
): SparkHistoryOptions => ({
  address: walletId
    ? SPARK_HISTORY_ADDRESS + ':' + walletId
    : SPARK_HISTORY_ADDRESS,
  network,
  resetId,
});

export const getActiveSparkHistoryOptions = async (network: string) => {
  const resetId = await getSparkResetId();
  return getSparkHistoryOptions(network, await activateSparkWallet(), resetId);
};
