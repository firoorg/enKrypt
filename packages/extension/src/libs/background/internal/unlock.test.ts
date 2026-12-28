import { describe, expect, it, vi } from 'vitest';
import type KeyRingBase from '@/libs/keyring/keyring';
import { initAccounts } from '@/libs/utils/initialize-wallet';
import { InternalMethods } from '@/types/messenger';
import unlock from './unlock';

vi.mock('@/libs/utils/initialize-wallet', () => ({ initAccounts: vi.fn() }));

describe('unlock', () => {
  it('locks again if account initialization fails after authentication', async () => {
    const keyring = {
      unlock: vi.fn().mockResolvedValue(undefined),
      lock: vi.fn(),
    };
    vi.mocked(initAccounts).mockRejectedValueOnce(new Error('init failed'));
    const response = await unlock(keyring as unknown as KeyRingBase, {
      method: InternalMethods.unlock,
      params: ['test', true],
    });
    expect(response.error?.message).toContain('init failed');
    expect(keyring.lock).toHaveBeenCalledOnce();
  });
});
