import { DB_DATA_KEYS, IndexedDBHelper } from '@action/db/indexedDB';
import { getSparkState } from '@/libs/spark-handler/generateSparkWallet';

let currentAddress: string | undefined;

// A fixed public receiving address identifies the shared private wallet,
// independent of which account (diversifier) is selected in the popup.
export const activateSparkWallet = async (key?: Buffer): Promise<string> => {
  const db = new IndexedDBHelper();
  if (!key) {
    if (
      currentAddress &&
      currentAddress === (await db.readData(DB_DATA_KEYS.walletId))
    ) {
      return currentAddress;
    }
    const { getSparkSpendKey } =
      await import('@/providers/bitcoin/libs/firo-wallet/spark-key');
    key = await getSparkSpendKey();
  }
  const wallet = await getSparkState(key, 0);
  if (!wallet?.defaultAddress) throw new Error('Missing Spark wallet address');
  await db.activateSparkWallet(wallet.defaultAddress);
  currentAddress = wallet.defaultAddress;
  return wallet.defaultAddress;
};
