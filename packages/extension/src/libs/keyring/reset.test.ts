import { beforeEach, expect, it, vi } from 'vitest';
import KeyRingBase from './keyring';
import { InternalMethods } from '@/types/messenger';
import { InternalStorageNamespace } from '@/types/provider';

const { send, clear } = vi.hoisted(() => ({ send: vi.fn(), clear: vi.fn() }));
vi.mock('@/libs/messenger/extension', () => ({
  getCurrentContext: () => 'popup',
  sendToBackgroundFromAction: send,
}));
vi.mock('@/libs/common/browser-storage', () => ({
  default: class {
    clear = clear;
  },
}));
vi.mock('@enkryptcom/keyring', () => ({
  default: class {
    lock() {}
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it('locks the background before clearing wallet storage', async () => {
  send.mockResolvedValueOnce({ result: 'true' });
  await new KeyRingBase().reset();
  expect(JSON.parse(send.mock.calls[0][0].message)).toEqual({
    method: InternalMethods.lock,
  });
  expect(send.mock.calls[0][0].tabId).toBeUndefined();
  expect(send).toHaveBeenCalledBefore(clear);
  expect(clear).toHaveBeenCalledTimes(
    Object.keys(InternalStorageNamespace).length,
  );
});

it('does not erase a wallet if the background failed to lock', async () => {
  send.mockResolvedValueOnce({ error: { message: 'failed to lock' } });
  await expect(new KeyRingBase().reset()).rejects.toThrow();
  expect(clear).not.toHaveBeenCalled();
});
