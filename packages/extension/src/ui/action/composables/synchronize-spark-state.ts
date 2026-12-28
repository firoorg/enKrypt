import { ref, watch, Ref } from 'vue';
import { NetworkNames } from '@enkryptcom/types';
import { startCoinSetSync } from '@/libs/utils/updateAndSync/updateCoinSet';
import { BaseNetwork } from '@/types/base-network';
import {
  markCoinsAsUsed,
  SyncedSparkCoin,
} from '@/libs/utils/updateAndSync/markCoinsAsUsed';
import { handleFiroSecretsError } from '@action/utils/firo-secrets-guard';
import { BaseFiroWallet } from '@/providers/bitcoin/libs/firo-wallet/base-firo-wallet';

export const useSynchronizeSparkState = (
  networkRef: Ref<BaseNetwork>,
  onBalanceCalculated?: () => void | Promise<void>,
) => {
  const isCoinFetchPending = ref(false);
  const isTagFetchPending = ref(false);
  const isSyncFailed = ref(false);
  const sparkUnusedTxDetails = ref<SyncedSparkCoin[]>([]);

  watch(
    () => networkRef.value.name,
    (name, _, onCleanup) => {
      if (name !== NetworkNames.Firo) return;

      isCoinFetchPending.value = true;
      isTagFetchPending.value = true;
      let active = true;
      let needsScan = true;
      let worker: Worker | undefined;

      const scanCoins = async () => {
        // The worker cannot access secret storage. getSecret throws when locked.
        const seed = new Uint8Array(await new BaseFiroWallet().getSecret());
        if (!active) return;

        const scanner = new Worker(
          new URL('../workers/sparkCoinInfoWorker.ts', import.meta.url),
          { type: 'module' },
        );
        worker = scanner;
        try {
          await new Promise<void>((resolve, reject) => {
            scanner.onmessage = event => {
              if (event.data?.error) reject(new Error(event.data.error));
              else resolve();
            };
            scanner.onerror = reject;
            scanner.onmessageerror = reject;
            scanner.postMessage({ seed });
          });
        } finally {
          scanner.terminate();
          worker = undefined;
        }
      };

      const stop = startCoinSetSync({
        onUpdate: async changed => {
          if (needsScan || changed) {
            isCoinFetchPending.value = true;
            isTagFetchPending.value = true;
            isSyncFailed.value = false;
            await scanCoins();
            if (!active) return;
            needsScan = false;
            isCoinFetchPending.value = false;
          }

          // Spends can confirm without a new set being downloaded.
          const coins = await markCoinsAsUsed();
          if (!active) return;
          await onBalanceCalculated?.();
          if (!active) return;
          sparkUnusedTxDetails.value = coins;
          isTagFetchPending.value = false;
          isSyncFailed.value = false;
        },
        onError: error => {
          needsScan = true;
          isSyncFailed.value = true;
          isCoinFetchPending.value = false;
          isTagFetchPending.value = false;
          handleFiroSecretsError(error);
        },
      });

      onCleanup(() => {
        active = false;
        stop();
        worker?.terminate();
        isCoinFetchPending.value = false;
        isTagFetchPending.value = false;
        isSyncFailed.value = false;
        sparkUnusedTxDetails.value = [];
      });
    },
    { immediate: true },
  );

  return {
    isCoinFetchPending,
    isTagFetchPending,
    isSyncFailed,
    sparkUnusedTxDetails,
  };
};
