import { beforeEach, expect, it, vi } from 'vitest';
import KeyRingBase from './keyring';
import { InternalMethods } from '@/types/messenger';
import { InternalStorageNamespace } from '@/types/provider';

const { send, clear, clearSpark, unlock } = vi.hoisted(() => ({
  send: vi.fn(),
  clear: vi.fn(),
  clearSpark: vi.fn(),
  unlock: vi.fn(),
}));
vi.mock('@action/db/indexedDB', () => ({
  IndexedDBHelper: class {
    resetDB = clearSpark;
  },
}));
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
    unlockMnemonic = unlock;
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
  expect(send).toHaveBeenCalledBefore(clearSpark);
  expect(clearSpark).toHaveBeenCalledBefore(clear);
  expect(clear).toHaveBeenCalledTimes(
    Object.keys(InternalStorageNamespace).length,
  );
});

it('does not erase a wallet if the background failed to lock', async () => {
  send.mockResolvedValueOnce({ error: { message: 'failed to lock' } });
  await expect(new KeyRingBase().reset()).rejects.toThrow();
  expect(clearSpark).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

it('leaves the keyring intact if Spark storage could not be cleared', async () => {
  send.mockResolvedValueOnce({ result: 'true' });
  clearSpark.mockRejectedValueOnce(new Error('storage failed'));
  await expect(new KeyRingBase().reset()).rejects.toThrow('storage failed');
  expect(clear).not.toHaveBeenCalled();
});

it('defers an unlock from another window until the keyring has been deleted', async () => {
  const background = new KeyRingBase();
  let pending!: Promise<void>;
  send.mockImplementationOnce(() => {
    background.lock();
    return { result: 'true' };
  });
  clearSpark.mockImplementationOnce(() => {
    pending = background.unlock('password');
  });
  unlock.mockRejectedValueOnce(new Error('not initialized'));
  await new KeyRingBase().reset();
  await expect(pending).rejects.toThrow('not initialized');
  expect(clear.mock.invocationCallOrder.at(-1)).toBeLessThan(
    unlock.mock.invocationCallOrder[0]!,
  );
});

it('waits for an in-flight local import unlock before clearing storage', async () => {
  let finish!: () => void;
  unlock.mockReturnValueOnce(new Promise<void>(resolve => (finish = resolve)));
  const pending = new KeyRingBase().unlock('password');
  await vi.waitFor(() => expect(unlock).toHaveBeenCalledOnce());
  send.mockResolvedValueOnce({ result: 'true' });
  const reset = new KeyRingBase().reset();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(clearSpark).not.toHaveBeenCalled();
  finish();
  await Promise.all([pending, reset]);
  expect(clearSpark).toHaveBeenCalledOnce();
});

it('cancels authentication while waiting for permission to read keys', async () => {
  const background = new KeyRingBase();
  const pending = background.unlock('password');
  background.lock();
  await expect(pending).rejects.toThrow();
  expect(unlock).not.toHaveBeenCalled();
});
