import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkNames } from '@enkryptcom/types';
import { InternalMethods } from '@/types/messenger';
import method from './wallet_addEthereumChain';

const {
  getSelectedNetwork,
  setSelectedNetwork,
  sendToBackground,
  getAllNetworks,
} = vi.hoisted(() => ({
  getSelectedNetwork: vi.fn(),
  setSelectedNetwork: vi.fn(),
  sendToBackground: vi.fn(),
  getAllNetworks: vi.fn(),
}));

vi.mock('@/libs/domain-state', () => ({
  default: class {
    walletVersion = Promise.resolve('wallet-a');
    getSelectedNetWork = getSelectedNetwork;
    setSelectedNetwork = setSelectedNetwork;
  },
}));
vi.mock('@/libs/messenger/extension', () => ({
  sendToBackgroundFromBackground: sendToBackground,
}));
vi.mock('@/libs/utils/networks', () => ({ getAllNetworks }));
vi.mock('@/libs/custom-networks-state', () => ({
  default: class {
    getAllCustomEVMNetworks = async () => [];
  },
}));
vi.mock('@/libs/networks-state', () => ({
  default: class {
    setNetworkStatus = vi.fn();
  },
}));
vi.mock('@/libs/window-promise', () => ({ WindowPromise: vi.fn() }));
vi.mock('@/libs/metrics', () => ({ trackNetwork: vi.fn() }));

const payload = {
  method: 'wallet_addEthereumChain',
  params: [{ chainId: '0x1' }],
};

beforeEach(() => {
  vi.resetAllMocks();
  getAllNetworks.mockResolvedValue([
    { name: NetworkNames.Ethereum, chainID: '0x1' },
  ]);
  sendToBackground.mockResolvedValue({ result: 'true' });
  getSelectedNetwork.mockResolvedValue(NetworkNames.Ethereum);
  setSelectedNetwork.mockResolvedValue(undefined);
});

describe('adding an existing EVM network', () => {
  it('answers once when the network is already selected', async () => {
    const response = vi.fn();
    await method(payload, response, vi.fn());

    expect(response).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(setSelectedNetwork).not.toHaveBeenCalled();
    expect(sendToBackground).toHaveBeenCalledOnce();
    expect(JSON.parse(sendToBackground.mock.calls[0][0].message).method).toBe(
      InternalMethods.changeNetwork,
    );
  });

  it('answers after a changed network has been persisted', async () => {
    getSelectedNetwork.mockResolvedValue('another-network');
    let finishWrite!: () => void;
    const persisted = new Promise<void>(resolve => (finishWrite = resolve));
    setSelectedNetwork.mockReturnValue(persisted);
    const response = vi.fn();
    const pending = method(payload, response, vi.fn());

    await vi.waitFor(() => expect(setSelectedNetwork).toHaveBeenCalledOnce());
    expect(response).not.toHaveBeenCalled();
    expect(sendToBackground).toHaveBeenCalledTimes(2);
    finishWrite();
    await pending;

    expect(response).toHaveBeenCalledExactlyOnceWith(null, null);
    expect(setSelectedNetwork).toHaveBeenCalledWith(NetworkNames.Ethereum);
  });

  it.each(['publication', 'selection read', 'selection write'])(
    'returns only an error when %s fails',
    async failure => {
      getSelectedNetwork.mockResolvedValue('another-network');
      const error = new Error('wallet unavailable');
      if (failure === 'publication') sendToBackground.mockRejectedValue(error);
      else if (failure === 'selection read')
        getSelectedNetwork.mockRejectedValue(error);
      else setSelectedNetwork.mockRejectedValue(error);
      const response = vi.fn();

      await method(payload, response, vi.fn());

      expect(response).toHaveBeenCalledOnce();
      expect(response.mock.calls[0][0]?.message).toContain(error.message);
    },
  );
});
