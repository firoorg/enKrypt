import { NetworkNames } from '@enkryptcom/types';

const NATIVE_TOKEN_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const MAX_UNAVAILABLE_NETWORKS = [NetworkNames.Optimism];
// EthereumJS encodes an empty byte string as contract creation. A 20-byte
// zero address is still a destination.
export const transactionRecipient = <T extends string>(to?: T | null) =>
  to && to !== '0x' ? to : undefined;

export { NATIVE_TOKEN_ADDRESS, MAX_UNAVAILABLE_NETWORKS };
