import { getWalletVersion as readWalletVersion } from '@enkryptcom/keyring';
import { InternalStorageNamespace } from '@/types/provider';
import BrowserStorage from '@/libs/common/browser-storage';

export const WALLET_LOCK = 'enkrypt-wallet';
export type WalletVersion = Promise<string | undefined>;

export const getWalletVersion = (): WalletVersion =>
  readWalletVersion(new BrowserStorage(InternalStorageNamespace.keyring));
