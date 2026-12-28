// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js';
import {
  ACCOUNT_SIZE,
  AccountLayout,
  AccountType,
  MULTISIG_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import type { SolanaNetwork } from '../../../types/sol-network';
import type SolanaAPI from '../../../libs/api';
import decodeTransaction, { fetchRelevantAddresses } from '../decode-tx';

vi.mock('@/libs/market-data', () => ({ default: class {} }));
vi.mock('@/providers/ethereum/libs/common', () => ({
  NATIVE_TOKEN_ADDRESS: 'native',
}));

const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const signer = key(1);
const other = key(2);
const signerBefore = { owner: SystemProgram.programId, lamports: 1000000000 };
const accounts = [{ lamports: 899995000 }, { lamports: 2100000000 }];

const preview = async (
  version: 0 | 'legacy',
  keys: PublicKey[],
  results:
    ({ lamports: number; owner?: string; data?: string[] } | null)[] | null,
  getMultipleAccountsInfo: (
    keys: PublicKey[],
  ) => Promise<unknown[]> = async keys =>
    keys.map(address => (address.equals(signer) ? signerBefore : null)),
) => {
  const web3 = {
    getMultipleAccountsInfo,
    simulateTransaction: async () => ({
      value: {
        err: null,
        accounts: results?.map(a => a && { owner: 'system', data: [''], ...a }),
      },
    }),
  };
  const network = {
    decimals: 9,
    api: async () => ({
      api: {
        web3,
        getTokenInfo: async () => ({ decimals: 6, symbol: 'TKN' }),
      },
    }),
    getAllTokenInfo: async () => [
      { contract: 'native', balance: '1000000000', value: '1' },
      // Includes an account for the same mint outside the transaction.
      { contract: key(4).toBase58(), balance: '9000000', value: '1' },
    ],
  } as unknown as SolanaNetwork;
  const tx = {
    message: { staticAccountKeys: keys, addressTableLookups: [] },
    compileMessage: () => ({ nonProgramIds: () => keys }),
  } as unknown as Parameters<typeof decodeTransaction>[0];
  return decodeTransaction(tx, signer, network, version);
};

describe('Solana simulation', () => {
  it.each([0, 'legacy'] as const)(
    'matches the signer for %s',
    async version => {
      const result = await preview(version, [signer, other], accounts);
      expect(result?.[0]).toMatchObject({
        isNegative: true,
        change: 100005000,
      });
      const second = await preview(
        version,
        [other, signer],
        [null, accounts[0]!],
      );
      expect(second?.[0]).toMatchObject({
        isNegative: true,
        change: 100005000,
      });
    },
  );

  it.each([0, 'legacy'] as const)(
    'uses the pre-simulation SOL balance after a deposit for %s',
    async version => {
      const result = await preview(
        version,
        [other, signer],
        [null, { lamports: 1899995000 }],
        async () => [null, { ...signerBefore, lamports: 2000000000 }],
      );
      expect(result?.[0]).toMatchObject({
        isNegative: true,
        change: 100005000,
      });
    },
  );

  it('does not substitute another account for missing simulation data', async () => {
    expect(await preview(0, [other], accounts)).toBeNull();
    expect(await preview(0, [signer], null)).toBeNull();
    expect(await preview(0, [signer, other], [null, accounts[1]!])).toBeNull();
    expect(
      await preview(0, [signer, other], accounts, async () => [null, null]),
    ).toBeNull();
    const unsafe = { ...signerBefore, lamports: Number.MAX_SAFE_INTEGER + 1 };
    expect(
      await preview(0, [signer], [{ lamports: unsafe.lamports }], async () => [
        unsafe,
      ]),
    ).toBeNull();
  });

  it.each([0, 'legacy'] as const)(
    'includes a closed token account alongside the SOL rent refund for %s',
    async version => {
      const program = version === 0 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      const mint = key(4);
      const data = (amount: bigint, owner: PublicKey = signer) => {
        const bytes = Buffer.alloc(ACCOUNT_SIZE);
        AccountLayout.encode(
          {
            mint,
            owner,
            amount,
            delegateOption: 0,
            delegate: key(0),
            state: 1,
            isNativeOption: 0,
            isNative: 0n,
            delegatedAmount: 0n,
            closeAuthorityOption: 0,
            closeAuthority: key(0),
          },
          bytes,
        );
        return bytes;
      };
      const keys = [signer, other, key(3)];
      const before = vi.fn(async () => [
        signerBefore,
        { owner: program, data: data(5000000n) },
        { owner: program, data: data(1000000n) },
      ]);
      const refund = { lamports: 1002034280 };
      const credited = {
        lamports: 2039280,
        owner: program.toBase58(),
        data: [data(2000000n).toString('base64')],
      };
      const run = () =>
        preview(version, keys, [refund, null, credited], before);
      // A closed account can also be present with a different program owner.
      for (const closed of [
        null,
        { lamports: 1000000, owner: SystemProgram.programId.toBase58() },
      ]) {
        const closedOnly = await preview(
          version,
          keys.slice(0, 2),
          [refund, closed],
          async requested =>
            requested.map(address =>
              address.equals(other)
                ? { owner: program, data: data(5000000n) }
                : signerBefore,
            ),
        );
        expect(closedOnly).toMatchObject([
          { contract: mint.toBase58(), isNegative: true, change: 5000000 },
          { contract: 'native', isNegative: false, change: 2034280 },
        ]);
      }
      // These program-owned accounts are large enough for AccountLayout
      // but are not token balances.
      const notAccounts = [
        Buffer.concat([data(1n), Buffer.from([AccountType.Mint])]),
        Buffer.concat([
          data(1n),
          Buffer.alloc(MULTISIG_SIZE - ACCOUNT_SIZE, AccountType.Account),
        ]),
      ];
      const withoutTokens = await preview(
        version,
        keys,
        [refund, null, null],
        async () => [
          signerBefore,
          ...notAccounts.map(data => ({ owner: program, data })),
        ],
      );
      expect(withoutTokens).toMatchObject([
        { contract: 'native', change: 2034280 },
      ]);
      expect(await run()).toMatchObject([
        { contract: mint.toBase58(), isNegative: true, change: 4000000 },
        { contract: 'native', isNegative: false, change: 2034280 },
      ]);
      expect(before).toHaveBeenCalledWith(keys);
      before.mockResolvedValueOnce([
        signerBefore,
        { owner: program, data: data(5000000n, other) },
        { owner: program, data: data(1000000n) },
      ]);
      expect(await run()).toContainEqual(
        expect.objectContaining({
          contract: mint.toBase58(),
          isNegative: false,
          change: 1000000,
        }),
      );
      before.mockResolvedValueOnce([]);
      expect(await run()).toBeNull();
      before.mockRejectedValueOnce(new Error('offline'));
      expect(await run()).toBeNull();
    },
  );

  it('uses only the referenced indexes in each lookup table', async () => {
    const tables = [key(3), key(4)];
    const deserialize = vi.spyOn(AddressLookupTableAccount, 'deserialize');
    deserialize.mockImplementation(data => ({
      addresses: data[0] === 3 ? [key(5), key(6)] : [key(7), key(8)],
      deactivationSlot: 0n,
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
    }));
    const api = {
      web3: {
        getAccountInfo: async (address: PublicKey) =>
          tables.includes(address)
            ? {
                owner: AddressLookupTableProgram.programId,
                data: address.toBuffer(),
              }
            : null,
      },
    } as unknown as SolanaAPI;
    try {
      const found = await fetchRelevantAddresses(
        api,
        tables.map((accountKey, i) => ({
          accountKey,
          writableIndexes: [i],
          readonlyIndexes: [],
        })),
      );
      expect(found).toEqual([key(5), key(8)]);
      await expect(
        fetchRelevantAddresses(api, [
          { accountKey: tables[0]!, writableIndexes: [2], readonlyIndexes: [] },
        ]),
      ).rejects.toThrow('Missing address lookup table entry');
    } finally {
      deserialize.mockRestore();
    }
  });
});
