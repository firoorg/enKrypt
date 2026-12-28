import { beforeEach, describe, expect, it, vi } from 'vitest';
import type SubstrateProvider from '..';
import type { InternalOnMessageResponse } from '@/types/messenger';
import type { ProviderRPCRequest } from '@/types/provider';

const { isApproved, getAccounts, getResponse } = vi.hoisted(() => ({
  isApproved: vi.fn(),
  getAccounts: vi.fn(),
  getResponse: vi.fn(),
}));

vi.mock('../libs/accounts-state', () => ({
  default: class {
    isApproved = isApproved;
  },
}));
vi.mock('@/libs/keyring/public-keyring', () => ({
  default: class {
    getAccounts = getAccounts;
  },
}));
vi.mock('@/libs/window-promise', () => ({
  WindowPromise: class {
    getResponse = getResponse;
  },
}));
vi.mock('@/libs/utils/open-onboard', () => ({ default: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => (resolve = done));
  return { promise, resolve };
}

const accounts = [{ address: 'alice', name: 'Alice', signerType: 'sr25519' }];
const expectedAccounts = [
  { address: 'alice', name: 'Alice', type: 'sr25519', genesisHash: '' },
];
const provider = {
  KeyRing: { isInitialized: async () => true },
  UIRoutes: { dotAccounts: { path: 'accounts' } },
  getUIPath: (path: string) => path,
} as unknown as SubstrateProvider;
const payload = (domain: string): ProviderRPCRequest => ({
  method: 'dot_accounts_get',
  options: {
    domain,
    url: `https://${domain}/`,
    tabId: domain === 'first.example' ? 1 : 2,
    faviconURL: '',
    title: domain,
  },
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  isApproved.mockResolvedValue(false);
  getAccounts.mockResolvedValue(accounts);
});

describe('dot_accounts_get', () => {
  it('returns an approved request once without opening a prompt', async () => {
    isApproved.mockResolvedValue(true);
    const method = (await import('./dot_accounts_get')).default;
    const reply = vi.fn();
    await method.call(provider, payload('first.example'), reply, vi.fn());
    await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
    expect(reply).toHaveBeenCalledWith(null, expectedAccounts);
    expect(getResponse).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'keeps queued request origins and callbacks distinct (declined = %s)',
    async declined => {
      const first = deferred<InternalOnMessageResponse>();
      const second = deferred<InternalOnMessageResponse>();
      getResponse
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const method = (await import('./dot_accounts_get')).default;
      const firstReply = vi.fn();
      const secondReply = vi.fn();
      const firstPayload = payload('first.example');
      const secondPayload = payload('second.example');
      await method.call(provider, firstPayload, firstReply, vi.fn());
      await vi.waitFor(() => expect(getResponse).toHaveBeenCalledTimes(1));
      await method.call(provider, secondPayload, secondReply, vi.fn());
      expect(getResponse).toHaveBeenCalledTimes(1);

      const error = { code: 4001, message: 'User rejected request' };
      const response = declined ? { error } : { result: 'true' };
      first.resolve(response);
      await vi.waitFor(() => expect(getResponse).toHaveBeenCalledTimes(2));
      second.resolve(response);
      await vi.waitFor(() => expect(secondReply).toHaveBeenCalledOnce());

      expect(
        getResponse.mock.calls.map(([, message]) => JSON.parse(message)),
      ).toEqual([firstPayload, secondPayload]);
      expect(firstReply).toHaveBeenCalledOnce();
      for (const reply of [firstReply, secondReply]) {
        if (declined) expect(reply).toHaveBeenCalledWith(error);
        else expect(reply).toHaveBeenCalledWith(null, expectedAccounts);
      }
    },
  );

  it('keeps callbacks distinct when the first account lookup finishes last', async () => {
    const firstApproval = deferred<InternalOnMessageResponse>();
    const secondApproval = deferred<InternalOnMessageResponse>();
    const loading = deferred<typeof accounts>();
    getResponse
      .mockReturnValueOnce(firstApproval.promise)
      .mockReturnValueOnce(secondApproval.promise);
    getAccounts.mockReturnValueOnce(loading.promise);
    const method = (await import('./dot_accounts_get')).default;
    const firstReply = vi.fn();
    const secondReply = vi.fn();
    await method.call(provider, payload('first.example'), firstReply, vi.fn());
    await vi.waitFor(() => expect(getResponse).toHaveBeenCalledTimes(1));
    await method.call(
      provider,
      payload('second.example'),
      secondReply,
      vi.fn(),
    );

    firstApproval.resolve({ result: 'true' });
    await vi.waitFor(() => expect(getResponse).toHaveBeenCalledTimes(2));
    secondApproval.resolve({ result: 'true' });
    await vi.waitFor(() => expect(getAccounts).toHaveBeenCalledTimes(2));
    loading.resolve(accounts);
    await vi.waitFor(() => {
      expect(firstReply).toHaveBeenCalledOnce();
      expect(secondReply).toHaveBeenCalledOnce();
    });
    expect(firstReply).toHaveBeenCalledWith(null, expectedAccounts);
    expect(secondReply).toHaveBeenCalledWith(null, expectedAccounts);
  });
});
