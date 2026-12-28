// @vitest-environment node
import { readFileSync } from 'node:fs';
import { networks, payments } from 'bitcoinjs-lib';
import { describe, expect, it, vi } from 'vitest';
import initSpark from '@/libs/utils/wasmModule/spark.js';
import { prepareMint } from '@/libs/spark-handler/prepareMint';
import { calculateMintSize } from '../ui/libs/tx-size';

vi.mock('../types/bitcoin-network', () => ({}));
vi.mock('../libs/firo-wallet/base-firo-wallet', () => ({}));

describe('Firo mint fee estimate', () => {
  it('matches confirmation with the bundled WASM for Economy Max and regular sends', async () => {
    const wasmModule = await initSpark({
      wasmBinary: readFileSync(
        new URL('../../../libs/utils/wasmModule/spark.wasm', import.meta.url),
      ),
    });
    const network = { ...networks.bitcoin, pubKeyHash: 0x52 };
    const address = payments.p2pkh({
      hash: Buffer.alloc(20, 1),
      network,
    }).address!;
    const spendableUtxos = [
      { txid: 'aa'.repeat(32), vout: 0, satoshis: 100000, address },
    ];
    for (const isMax of [true, false]) {
      const feeRate = isMax ? 5 : 10;
      const mint = await prepareMint({
        wasmModule,
        network,
        address:
          'sm173qem3yvc4a4du6jcqp99kvzjyf0fhtgucs7kulxxfjp5gsydevyh7nhg4jyju4x2tf8qj4nfjfcnk07e2mfukfaukm442xp7jrmw3a0pnnejpgt6rumstk7fvxcd0ss0468vuskncqgf',
        amount: '50000',
        isMax,
        feeRate,
        dust: 10000,
        spendableUtxos,
        addressKeyPairs: {},
      });
      expect(Number(mint.fee)).toBe(calculateMintSize(1, isMax) * feeRate);
      expect(mint.amount).toBe(isMax ? '97595' : '50000');
    }
  });
});
