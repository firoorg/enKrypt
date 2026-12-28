import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkNames, SignerType } from '@enkryptcom/types';
import type KadenaProvider from '..';
import type { ProviderRPCRequest } from '@/types/provider';

const { isApproved, getResponse, getAccounts } = vi.hoisted(() => ({
  isApproved: vi.fn(),
  getResponse: vi.fn(),
  getAccounts: vi.fn(),
}));

vi.mock('../libs/accounts-state', () => ({
  default: class {
    isApproved = isApproved;
  },
}));
vi.mock('@/libs/window-promise', () => ({
  WindowPromise: class {
    getResponse = getResponse;
  },
}));
vi.mock('@/libs/keyring/public-keyring', () => ({
  default: class {
    getAccounts = getAccounts;
  },
}));
vi.mock('@/libs/domain-state', () => ({
  default: class {
    async getSelectedAddress() {
      return 'selected';
    }
    async getSelectedNetWork() {
      return null;
    }
  },
}));
vi.mock('../libs/network', () => ({ getNetworkInfo: vi.fn() }));
vi.mock('@/libs/utils/open-onboard', () => ({ default: vi.fn() }));

const account = {
  address: 'selected',
  publicKey: '0x1234',
  name: 'Kadena account',
  signerType: SignerType.ed25519kda,
};
const expectedAccounts = {
  selectedNetwork: null,
  selectedAccountAddress: 'k:selected',
  accounts: [
    {
      address: 'k:selected',
      publicKey: '1234',
      genesisHash: '',
      name: account.name,
      type: account.signerType,
    },
  ],
};
const provider = {
  KeyRing: { isInitialized: async () => true },
  network: {
    name: NetworkNames.Kadena,
    displayAddress: (a: string) => `k:${a}`,
  },
  UIRoutes: { kdaAccounts: { path: 'connect' } },
  getUIPath: (path: string) => path,
} as unknown as KadenaProvider;
const payload = (domain: string): ProviderRPCRequest => ({
  method: 'kda_requestAccounts',
  options: {
    domain,
    url: `https://${domain}`,
    faviconURL: '',
    title: '',
    tabId: 1,
  },
});
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const gate = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => (resolve = r));
  return { promise, resolve };
};
let method: typeof import('./kda_requestAccounts').default;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  isApproved.mockResolvedValue(true);
  getResponse.mockResolvedValue({ result: 'null' });
  getAccounts.mockResolvedValue([account]);
  method = (await import('./kda_requestAccounts')).default;
});

describe('Kadena account requests', () => {
  it.each([true, false])(
    'completes an ordinary request (approved: %s)',
    async approved => {
      isApproved.mockResolvedValue(approved);
      const respond = vi.fn();
      await method.call(provider, payload('first.example'), respond, vi.fn());
      await flush();
      expect(respond).toHaveBeenCalledExactlyOnceWith(null, expectedAccounts);
      expect(getResponse).toHaveBeenCalledTimes(approved ? 0 : 1);
    },
  );

  it.each([
    { code: 4001, message: 'User rejected request' },
    { code: 8546, message: 'Wallet changed. Please try again.' },
  ])('returns a connection error once ($message)', async error => {
    isApproved.mockResolvedValue(false);
    getResponse.mockResolvedValue({ error });
    const respond = vi.fn();
    await method.call(provider, payload('first.example'), respond, vi.fn());
    await flush();
    expect(respond).toHaveBeenCalledExactlyOnceWith(error);
    expect(getAccounts).not.toHaveBeenCalled();
  });

  it('returns a failed connection window promise', async () => {
    isApproved.mockResolvedValue(false);
    const error = new Error('Connection window failed');
    getResponse.mockRejectedValue(error);
    const respond = vi.fn();
    await method.call(provider, payload('first.example'), respond, vi.fn());
    await flush();
    expect(respond).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each([true, false])(
    'returns failed account retrieval (approved: %s)',
    async approved => {
      isApproved.mockResolvedValue(approved);
      const error = new Error('Account retrieval failed');
      getAccounts.mockRejectedValue(error);
      const respond = vi.fn();
      await method.call(provider, payload('first.example'), respond, vi.fn());
      await flush();
      expect(respond).toHaveBeenCalledExactlyOnceWith(error);
    },
  );

  it('keeps queued origins and callbacks separate after a connection error', async () => {
    isApproved.mockResolvedValue(false);
    const first = gate<object>();
    const second = gate<object>();
    getResponse
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const firstResponse = vi.fn();
    const secondResponse = vi.fn();
    await method.call(
      provider,
      payload('first.example'),
      firstResponse,
      vi.fn(),
    );
    await flush();
    await method.call(
      provider,
      payload('second.example'),
      secondResponse,
      vi.fn(),
    );
    await flush();
    expect(getResponse).toHaveBeenCalledTimes(1);
    const error = { code: 8546, message: 'Wallet changed' };
    first.resolve({ error });
    await flush();
    expect(firstResponse).toHaveBeenCalledExactlyOnceWith(error);
    expect(secondResponse).not.toHaveBeenCalled();
    expect(
      getResponse.mock.calls.map(
        ([, message]) => JSON.parse(message).options.domain,
      ),
    ).toEqual(['first.example', 'second.example']);
    second.resolve({ result: 'null' });
    await flush();
    expect(firstResponse).toHaveBeenCalledTimes(1);
    expect(secondResponse).toHaveBeenCalledExactlyOnceWith(
      null,
      expectedAccounts,
    );
  });

  it('waits for account retrieval before starting the queued request', async () => {
    const accounts = gate<(typeof account)[]>();
    getAccounts.mockReturnValueOnce(accounts.promise);
    const firstResponse = vi.fn();
    const secondResponse = vi.fn();
    await method.call(
      provider,
      payload('first.example'),
      firstResponse,
      vi.fn(),
    );
    await flush();
    await method.call(
      provider,
      payload('second.example'),
      secondResponse,
      vi.fn(),
    );
    await flush();
    expect(getAccounts).toHaveBeenCalledTimes(1);
    expect(secondResponse).not.toHaveBeenCalled();
    accounts.resolve([account]);
    await flush();
    expect(firstResponse).toHaveBeenCalledExactlyOnceWith(
      null,
      expectedAccounts,
    );
    expect(secondResponse).toHaveBeenCalledExactlyOnceWith(
      null,
      expectedAccounts,
    );
  });
});
