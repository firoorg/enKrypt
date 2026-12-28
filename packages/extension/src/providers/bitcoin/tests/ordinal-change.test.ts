// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { payments } from 'bitcoinjs-lib';
import { BitcoinSigner } from '@enkryptcom/signer-bitcoin';
import type { EnkryptAccount } from '@enkryptcom/types';
import { hexToBuffer } from '@enkryptcom/utils';
import { toBN } from 'web3-utils';
import { getTxChange, getTxInfo, isDustChange } from '../libs/utils';
import bitcoin from '../networks/bitcoin';
import { TransactionSigner } from '../ui/libs/signer';

vi.mock('@enkryptcom/hw-wallets', () => ({ default: vi.fn() }));
vi.mock('@/libs/utils/wasm-loader', () => ({}));
vi.mock('@/libs/messenger/internal-messenger', () => ({
  default: async ({ params }: { params: [string] }) => ({
    result: JSON.stringify(await signer.sign(params[0], key)),
  }),
}));

const signer = new BitcoinSigner();
const key = await signer.generate(
  {
    mnemonic:
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  },
  "m/49'/0'/0'/0/0",
);
const account = { address: key.address } as EnkryptAccount;
const sender = payments.p2wpkh({ pubkey: hexToBuffer(account.address) });
const input = {
  txid: 'ab'.repeat(32),
  index: 0,
  address: sender.address!,
  pkscript: sender.output!.toString('hex'),
  block: { height: 1, position: 0 },
  value: 50000,
};
const ordinal = { ...input, index: 1, value: 10000 };
const recipient = payments.p2wpkh({ hash: Buffer.alloc(20, 2) }).address!;

it.each([true, false])('signs the quoted fee with ordinal = %s', async nft => {
  const payload = getTxInfo([input], nft ? ordinal : undefined);
  const fee = toBN(nft ? 1045 : 705);
  payload.outputs.push({ address: recipient, value: 10000 });
  const change = getTxChange(payload, fee);
  payload.outputs.push({ address: input.address, value: change.toNumber() });
  const tx = await TransactionSigner({ account, network: bitcoin, payload });
  expect(tx.ins[0]!.index).toBe(nft ? ordinal.index : input.index);
  expect(tx.outs[0]!.value).toBe(10000);
  const totalIn = input.value + (nft ? ordinal.value : 0);
  const totalOut = tx.outs.reduce((sum, output) => sum + output.value, 0);
  expect(totalIn - totalOut).toBe(fee.toNumber());
});

it('requires enough ordinary inputs to pay the entire fee', () => {
  const payload = getTxInfo([{ ...input, value: 1045 }], ordinal);
  payload.outputs.push({ address: recipient, value: ordinal.value });
  expect(getTxChange(payload, toBN(1045)).isZero()).toBe(true);
  expect(getTxChange(payload, toBN(1046)).isNeg()).toBe(true);
});

it.each([true, false])(
  'checks change against network dust with ordinal = %s',
  nft => {
    const payload = getTxInfo([input], nft ? ordinal : undefined);
    payload.outputs.push({ address: recipient, value: 10000 });
    const remaining = nft ? input.value : input.value - 10000;
    const change = (value: number) =>
      getTxChange(payload, toBN(remaining - value));

    expect(isDustChange(change(0), bitcoin)).toBe(false);
    expect(isDustChange(change(1), bitcoin)).toBe(true);
    expect(isDustChange(change(545), bitcoin)).toBe(true);
    expect(isDustChange(change(546), bitcoin)).toBe(false);
  },
);
