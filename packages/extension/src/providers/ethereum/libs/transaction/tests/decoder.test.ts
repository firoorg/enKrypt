import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeeMarketEIP1559Transaction, LegacyTransaction } from '@ethereumjs/tx';
import { CoingeckoPlatform, NetworkNames } from '@enkryptcom/types';
import type { EvmNetwork } from '../../../types/evm-network';
import { decodeTx } from '../decoder';

const { getMarketData, getMarketInfoByContracts, getKnownNetworkTokens } =
  vi.hoisted(() => ({
    getMarketData: vi.fn(),
    getMarketInfoByContracts: vi.fn(),
    getKnownNetworkTokens: vi.fn(),
  }));
vi.mock('@/libs/market-data', () => ({
  default: class {
    getMarketData = getMarketData;
    getMarketInfoByContracts = getMarketInfoByContracts;
  },
}));
vi.mock('../../assets-handlers/token-lists', async () => {
  const { NetworkNames } = await import('@enkryptcom/types');
  return {
    TokenList: { [NetworkNames.Arbitrum]: 'unused' },
    getKnownNetworkTokens,
  };
});

beforeEach(() => vi.clearAllMocks());

const network = {
  currencyName: 'ETH',
  decimals: 18,
  api: async () => ({
    getTokenInfo: async () => ({ symbol: 'T', name: 'Token', decimals: 6 }),
  }),
} as unknown as EvmNetwork;

const tx = { from: '0x1234', chainId: '0x1' } as const;

describe('transaction preview', () => {
  const tokenAddress = `0x${'a'.repeat(40)}` as const;
  const tokenNetwork = {
    ...network,
    name: NetworkNames.Arbitrum,
    coingeckoID: 'ethereum',
    coingeckoPlatform: CoingeckoPlatform.Arbitrum,
  } as EvmNetwork;

  describe.each(['095ea7b3', 'a9059cbb'])(
    'known token action %s',
    signature => {
      it.each(['priced', 'missing', 'null', 'rejected'])(
        'preserves token details with %s pricing',
        async pricing => {
          getMarketData.mockResolvedValue([{ current_price: 2000 }]);
          getKnownNetworkTokens.mockResolvedValueOnce({
            [tokenAddress]: { name: 'Token', symbol: 'T', decimals: 6 },
          });
          if (pricing === 'rejected')
            getMarketInfoByContracts.mockRejectedValueOnce(
              new Error('pricing offline'),
            );
          else
            getMarketInfoByContracts.mockResolvedValueOnce(
              pricing === 'missing'
                ? {}
                : {
                    [tokenAddress]:
                      pricing === 'null'
                        ? null
                        : { id: 'token', current_price: 3 },
                  },
            );
          const decoded = await decodeTx(
            {
              ...tx,
              to: tokenAddress,
              value: '0x0',
              data: `0x${signature}${'1'.padStart(64, '0')}${'64'.padStart(64, '0')}`,
            },
            tokenNetwork,
          );
          expect(decoded.decoded).toBe(true);
          expect(decoded.tokenSymbol).toBe('T');
          expect(decoded.tokenDecimals).toBe(6);
          expect(decoded.tokenValue).toBe(
            signature === '095ea7b3' ? '0x0' : '0x64',
          );
          expect(decoded.currentPriceUSD).toBe(pricing === 'priced' ? 3 : 0);
          expect(getMarketData).not.toHaveBeenCalled();
        },
      );
    },
  );

  it('propagates a required token metadata failure', async () => {
    getKnownNetworkTokens.mockRejectedValueOnce(
      new Error('token metadata unavailable'),
    );
    await expect(
      decodeTx(
        {
          ...tx,
          to: tokenAddress,
          value: '0x0',
          data: '0x095ea7b3',
        },
        tokenNetwork,
      ),
    ).rejects.toThrow('token metadata unavailable');
    expect(getMarketInfoByContracts).not.toHaveBeenCalled();
  });

  it.each([
    { market: [null], expected: 0 },
    { market: [], expected: 0 },
    { market: [{ current_price: 1250 }], expected: 1250 },
  ])(
    'reviews native transfers when market data is $market',
    async ({ market, expected }) => {
      getMarketData.mockResolvedValueOnce(market);
      const decoded = await decodeTx({ ...tx, to: '0xABCD', value: '0x01' }, {
        ...network,
        coingeckoID: 'ethereum',
      } as EvmNetwork);
      expect(decoded.toAddress).toBe('0xabcd');
      expect(decoded.tokenValue).toBe('0x01');
      expect(decoded.currentPriceUSD).toBe(expected);
    },
  );

  it.each([undefined, '0x', `0x${'0'.repeat(40)}`] as const)(
    'matches the transaction destination for %s even with token-like bytecode',
    async to => {
      const decoded = await decodeTx(
        { ...tx, to, data: '0x095ea7b3' },
        network,
      );
      for (const transaction of [
        LegacyTransaction.fromTxData({ to }),
        FeeMarketEIP1559Transaction.fromTxData({ to }),
      ]) {
        expect(decoded.isContractCreation).toBe(!transaction.to);
        expect(decoded.toAddress).toBe(transaction.to?.toString());
        expect(decoded.tokenTo).toBe(transaction.to?.toString() ?? null);
        if (!transaction.to) expect(decoded.tokenSymbol).toBe('ETH');
      }
    },
  );

  it.each([undefined, '0x0', '0x00'] as const)(
    'recognizes a zero-value approval with value %s',
    async value => {
      const decoded = await decodeTx(
        {
          ...tx,
          to: '0x1234',
          data: `0x095ea7b3${'1'.padStart(64, '0')}${'64'.padStart(64, '0')}`,
          value,
        },
        network,
      );
      expect(decoded.decoded).toBe(true);
      expect(decoded.tokenValue).toBe('0x0');
      expect(decoded.tokenSymbol).toBe('T');
      expect(decoded.decodedHex?.[1]).toBe('0x64');
    },
  );

  it('keeps a normal transfer destination', async () => {
    const decoded = await decodeTx({ ...tx, to: '0xABCD' }, network);
    expect(decoded.isContractCreation).toBe(false);
    expect(decoded.toAddress).toBe('0xabcd');
  });
});
