import { afterEach, expect, it, vi } from 'vitest';
import { resettingWallet, useResetWallet, walletCleared } from '../reset-wallet';

const { lockAndReset, clear, onboard } = vi.hoisted(() => ({
  lockAndReset: vi.fn(),
  clear: vi.fn(),
  onboard: vi.fn(),
}));
vi.mock('@/libs/keyring/keyring', () => ({
  default: class {
    reset = lockAndReset;
  },
}));
vi.mock('@/libs/utils/open-onboard', () => ({ default: onboard }));
vi.mock('@action/db/indexedDB', () => ({
  IndexedDBHelper: class {
    async waitInit() {}
    resetDB = clear;
  },
}));

afterEach(() => {
  walletCleared.value = false;
  resettingWallet.value = false;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('suspends sync during either reset and closes the action tab after clearing storage', async () => {
  const close = vi.spyOn(window, 'close').mockImplementation(() => {});
  const settings = useResetWallet();
  const forgot = useResetWallet();
  settings.reset.value = forgot.reset.value = 'Reset';
  const pending = forgot.resetAction();
  expect(resettingWallet.value).toBe(true);
  expect(settings.isDisabled.value).toBe(true);
  await pending;
  expect(lockAndReset).toHaveBeenCalledBefore(clear);
  expect(clear).toHaveBeenCalledBefore(onboard);
  expect(onboard).toHaveBeenCalledBefore(close);
  expect(resettingWallet.value).toBe(true);
});

it('keeps storage and allows retry when the background did not lock', async () => {
  lockAndReset.mockRejectedValueOnce(new Error('offline'));
  const settings = useResetWallet();
  settings.reset.value = 'Reset';
  await settings.resetAction();
  expect(clear).not.toHaveBeenCalled();
  expect(settings.resetFailed.value).toBe(true);
  expect(resettingWallet.value).toBe(false);
  expect(settings.isDisabled.value).toBe(false);
});

it('invalidates other action tabs even if opening onboarding fails', async () => {
  vi.spyOn(window, 'close').mockImplementation(() => {});
  vi.resetModules();
  const sibling = await import('../reset-wallet');
  onboard.mockRejectedValueOnce(new Error('tab blocked'));
  const settings = useResetWallet();
  settings.reset.value = 'Reset';
  await settings.resetAction();
  expect(walletCleared.value).toBe(true);
  await vi.waitFor(() => expect(sibling.walletCleared.value).toBe(true));
  expect(sibling.resettingWallet.value).toBe(true);
});
