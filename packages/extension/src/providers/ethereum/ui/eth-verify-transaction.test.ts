import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { GasPriceTypes } from '@/providers/common/types';
import EthVerifyTransaction from './eth-verify-transaction.vue';

const { getNetworkByName, getTokenValue, getGasCosts, decodeTx } = vi.hoisted(
  () => ({
    getNetworkByName: vi.fn(),
    getTokenValue: vi.fn(),
    getGasCosts: vi.fn(),
    decodeTx: vi.fn(),
  }),
);

vi.mock('@/libs/utils/networks', () => ({
  DEFAULT_EVM_NETWORK: { identicon: () => '' },
  getNetworkByName,
}));
vi.mock('@/libs/window-promise', async () => {
  const { ref } = await import('vue');
  return {
    WindowPromiseHandler: () =>
      Promise.resolve({
        Request: ref({
          params: [
            { from: '0x1234', to: '0xabcd', value: '0xde0b6b3a7640000' },
            { name: 'Account', address: '0x1234' },
            'ethereum',
          ],
        }),
        options: { domain: 'example.com' },
      }),
  };
});
vi.mock('@/libs/market-data', () => ({
  default: class {
    getTokenValue = getTokenValue;
  },
}));
vi.mock('@/providers/ethereum/libs/transaction', () => ({
  default: class {
    getGasCosts = getGasCosts;
  },
}));
vi.mock('../libs/transaction/decoder', () => ({ decodeTx }));
vi.mock('web3-eth', () => ({ default: class {} }));
vi.mock('./libs/signer', () => ({ TransactionSigner: vi.fn() }));
vi.mock('@/libs/activity-state', () => ({ default: class {} }));
vi.mock('../libs/tx-broadcaster', () => ({ default: vi.fn() }));
vi.mock('@/libs/metrics', () => ({ trackSendEvents: vi.fn() }));
vi.mock('@action/icons/common/sign-logo.vue', () => ({
  default: { render: () => null },
}));
vi.mock('@action/icons/common/right-chevron.vue', () => ({
  default: { render: () => null },
}));
vi.mock('@action/icons/send/alert-icon.vue', () => ({
  default: { render: () => null },
}));
vi.mock(
  '@/providers/common/ui/verify-transaction/hardware-wallet-msg.vue',
  () => ({ default: { render: () => null } }),
);
vi.mock('@/providers/common/ui/send-transaction/send-fee-select.vue', () => ({
  default: { render: () => null },
}));
vi.mock('@action/views/common-popup/index.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          h(
            'main',
            Object.values(slots).flatMap(slot => slot?.()),
          ),
    }),
  };
});
vi.mock('@action/components/base-button/index.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: { title: String, disabled: Boolean },
      setup: props => () =>
        h('button', { disabled: props.disabled }, props.title),
    }),
  };
});
vi.mock('@action/views/transaction-fee/index.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['fees'],
      setup: props => () => h('output', JSON.stringify(props.fees)),
    }),
  };
});

const network = {
  name: 'ethereum',
  name_long: 'Ethereum',
  currencyName: 'ETH',
  coingeckoID: 'ethereum',
  decimals: 18,
  identicon: () => '',
  displayAddress: (address: string) => address,
  node: 'https://unused.invalid',
};
const nativeFees = ['0.001', '0.002', '0.003', '0.004'];
let app: App;
let container: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  getNetworkByName.mockResolvedValue({ ...network });
  getTokenValue.mockResolvedValue('2000');
  getGasCosts.mockResolvedValue({
    [GasPriceTypes.ECONOMY]: '1000000000000000',
    [GasPriceTypes.REGULAR]: '2000000000000000',
    [GasPriceTypes.FAST]: '3000000000000000',
    [GasPriceTypes.FASTEST]: '4000000000000000',
  });
  decodeTx.mockResolvedValue({
    tokenValue: '0xde0b6b3a7640000',
    tokenDecimals: 18,
    currentPriceUSD: 2000,
    tokenTo: null,
    toAddress: '0xabcd',
    dataHex: '0x',
    decoded: false,
  });
  container = document.createElement('div');
});

afterEach(() => app?.unmount());

const mountPreview = async () => {
  app = createApp(EthVerifyTransaction);
  app.config.globalProperties.$filters = {
    formatFloatingPointValue: (value: string) => ({ value }),
    parseCurrency: (value: string) => value,
    replaceWithEllipsis: (value: string) => value,
  };
  app.mount(container);
  await vi.waitFor(() => {
    expect(container.textContent).not.toContain('Loading transaction...');
  });
  await nextTick();
};

const expectReady = (fiatFees: string[]) => {
  const send = Array.from(container.querySelectorAll('button')).find(
    button => button.textContent === 'Send',
  );
  expect(send?.disabled).toBe(false);
  expect(
    container.querySelector('.provider-verify-transaction__error'),
  ).toBeNull();
  expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual(
    Object.fromEntries(
      Object.values(GasPriceTypes).map((type, index) => [
        type,
        {
          nativeValue: nativeFees[index],
          fiatValue: fiatFees[index],
          nativeSymbol: 'ETH',
          fiatSymbol: 'USD',
        },
      ]),
    ),
  );
};

describe('Ethereum transaction fee preview', () => {
  it('shows estimated native and fiat fees when pricing succeeds', async () => {
    await mountPreview();
    expectReady(['2', '4', '6', '8']);
    expect(getTokenValue).toHaveBeenCalledWith('1', 'ethereum', 'USD');
  });

  it('keeps native fees when market data has no price', async () => {
    // MarketData returns "0" when the requested market or fiat is missing.
    getTokenValue.mockResolvedValue('0');
    await mountPreview();
    expectReady(['0', '0', '0', '0']);
  });

  it('keeps native fees on a network without a pricing ID', async () => {
    getNetworkByName.mockResolvedValue({ ...network, coingeckoID: undefined });
    await mountPreview();
    expectReady(['0', '0', '0', '0']);
    expect(getTokenValue).not.toHaveBeenCalled();
  });

  it.each([
    new Error('market refresh failed'),
    new TypeError('Failed to fetch fiat exchange rates'),
  ])('keeps native fees when optional pricing rejects with %s', async error => {
    getTokenValue.mockRejectedValue(error);
    await mountPreview();
    expectReady(['0', '0', '0', '0']);
  });

  it.each([
    ['network', getNetworkByName],
    ['decoder', decodeTx],
    ['gas estimate', getGasCosts],
  ] as const)('disables Send when the %s rejects', async (stage, operation) => {
    operation.mockRejectedValue(new Error(`${stage} failed`));
    await mountPreview();
    const send = Array.from(container.querySelectorAll('button')).find(
      button => button.textContent === 'Send',
    );
    expect(send?.disabled).toBe(true);
    expect(
      container.querySelector('.provider-verify-transaction__error')
        ?.textContent,
    ).toContain(`${stage} failed`);
    expect(getTokenValue).not.toHaveBeenCalled();
  });
});
