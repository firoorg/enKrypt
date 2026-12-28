// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { networks } from 'bitcoinjs-lib';
import { getSparkSpendKey } from '@/providers/bitcoin/libs/firo-wallet/spark-key';
import { isCurrentSparkSpend, sendFromSparkAddress } from '..';

vi.mock('@/providers/bitcoin/libs/firo-wallet/spark-key', () => ({
  getSparkSpendKey: vi.fn(),
}));
vi.mock('@/providers/bitcoin/libs/firo-wallet/base-firo-wallet', () => ({
  BaseFiroWallet: class {
    async getTipHeight() {
      return 1;
    }
  },
}));
vi.mock('@/providers/bitcoin/libs/utils', () => ({
  isSparkAddress: async () => false,
}));
vi.mock('../generateSparkWallet', () => ({
  getSparkState: async (key: Buffer, index: number) => ({
    defaultAddress: `${key[0]}-${index}`,
  }),
}));

afterEach(() => vi.unstubAllGlobals());

it('binds the preview to the key sent to the worker, even after an unlock', async () => {
  const key = vi.mocked(getSparkSpendKey);
  key.mockResolvedValue(Buffer.alloc(32, 1));
  vi.stubGlobal(
    'Worker',
    class {
      onmessage!: (event: unknown) => void;
      terminate() {}
      postMessage({ seed }: { seed: Uint8Array }) {
        expect(seed[0]).toBe(1);
        key.mockResolvedValue(Buffer.alloc(32, 2));
        this.onmessage({ data: { type: 'result', result: { hex: '00' } } });
      }
    },
  );

  const spend = await sendFromSparkAddress(networks.bitcoin, 'recipient', '1', {
    sender: { address: '1-3', diversifier: 3 },
  });
  expect(spend.walletId).toBe('1-0');
  expect(await isCurrentSparkSpend(spend)).toBe(false);
  key.mockRejectedValueOnce(new Error('locked'));
  await expect(isCurrentSparkSpend(spend)).rejects.toThrow('locked');
  key.mockResolvedValue(Buffer.alloc(32, 1));
  expect(await isCurrentSparkSpend(spend)).toBe(true);
});
