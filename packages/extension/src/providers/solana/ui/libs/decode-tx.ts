import { NATIVE_TOKEN_ADDRESS } from '@/providers/ethereum/libs/common';
import {
  ACCOUNT_SIZE,
  AccountLayout,
  AccountType,
  MULTISIG_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import {
  VersionedTransaction,
  PublicKey,
  Transaction,
  TransactionVersion,
  type MessageAddressTableLookup,
  AddressLookupTableProgram,
  AddressLookupTableAccount,
} from '@solana/web3.js';
import SolanaAPI from '@/providers/solana/libs/api';
import { SolanaNetwork } from '../../types/sol-network';
import BigNumber from 'bignumber.js';
import { fromBase } from '@enkryptcom/utils';
import MarketData from '@/libs/market-data';

export interface DecodedTxResponseType {
  contract: string;
  decimals: number;
  icon: string;
  change: number;
  isNegative: boolean;
  name: string;
  symbol: string;
  USDval: string;
  price: string;
}
const assetFetch = (
  node: string,
  method: string,
  params: any,
): Promise<any> => {
  return fetch(node, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'rpd-op-123',
      method,
      params,
    }),
  }).then(res => res.json());
};

const isTokenProgram = (owner: string) =>
  owner === TOKEN_PROGRAM_ID.toBase58() ||
  owner === TOKEN_2022_PROGRAM_ID.toBase58();

export async function fetchRelevantAddresses(
  solAPI: SolanaAPI,
  lookups: MessageAddressTableLookup[],
): Promise<PublicKey[]> {
  const relevantAddresses: PublicKey[] = [];

  for (const lookup of lookups) {
    const relevantIndexes = new Set([
      ...lookup.writableIndexes,
      ...lookup.readonlyIndexes,
    ]);
    const accountInfo = await solAPI.web3.getAccountInfo(lookup.accountKey);
    if (!accountInfo?.owner.equals(AddressLookupTableProgram.programId)) {
      throw new Error('Missing address lookup table');
    }
    const { addresses } = AddressLookupTableAccount.deserialize(
      accountInfo.data,
    );
    for (const index of relevantIndexes) {
      const address = addresses[index];
      if (!address) throw new Error('Missing address lookup table entry');
      relevantAddresses.push(address);
    }
  }

  return relevantAddresses;
}

const decodeTransaction = async (
  tx: VersionedTransaction | Transaction,
  from: PublicKey,
  network: SolanaNetwork,
  version: TransactionVersion,
) => {
  const solAPI = (await network.api()).api as SolanaAPI;
  const allBalances = await network.getAllTokenInfo(from.toBase58());
  const marketData = new MarketData();
  let accounts: PublicKey[];
  if (version === 'legacy') {
    accounts = (tx as Transaction).compileMessage().nonProgramIds();
  } else {
    const { message } = tx as VersionedTransaction;
    accounts = [
      ...message.staticAccountKeys,
      ...(await fetchRelevantAddresses(solAPI, message.addressTableLookups)),
    ];
  }
  const signerIndex = accounts.findIndex(key => key.equals(from));
  if (signerIndex < 0) return null;

  // Token accounts can be created, closed or reassigned during simulation.
  // Check the owner independently on each side of the transaction.
  const before = await solAPI.web3
    .getMultipleAccountsInfo(accounts)
    .catch(() => null);
  if (before?.length !== accounts.length) return null;
  const signerBefore = before[signerIndex];
  if (!signerBefore || !Number.isSafeInteger(signerBefore.lamports))
    return null;

  return (
    version !== 'legacy'
      ? solAPI.web3.simulateTransaction(tx as VersionedTransaction, {
          accounts: {
            addresses: accounts.map(key => key.toBase58()),
            encoding: 'base64',
          },
        })
      : solAPI.web3.simulateTransaction(tx as Transaction, undefined, accounts)
  ).then(async result => {
    const { err, accounts: simulated } = result.value;
    const signer = simulated?.[signerIndex];
    if (err || !signer || simulated?.length !== accounts.length) return null;
    if (!Number.isSafeInteger(signer.lamports)) return null;

    const changes = new Map<string, bigint>();
    const addTokenBalance = (data: Buffer, direction: bigint) => {
      // Match SPL's account layout checks for multisigs and extended mints.
      if (
        data.length < ACCOUNT_SIZE ||
        data.length === MULTISIG_SIZE ||
        (data.length > ACCOUNT_SIZE &&
          data[ACCOUNT_SIZE] !== AccountType.Account)
      )
        return;
      const token = AccountLayout.decode(data);
      if (!token.owner.equals(from)) return;
      const mint = token.mint.toBase58();
      changes.set(mint, (changes.get(mint) ?? 0n) + direction * token.amount);
    };
    for (const account of before) {
      if (account && isTokenProgram(account.owner.toBase58())) {
        addTokenBalance(account.data, -1n);
      }
    }
    for (const account of simulated) {
      if (account && isTokenProgram(account.owner)) {
        addTokenBalance(Buffer.from(account.data[0], 'base64'), 1n);
      }
    }
    const getTokenInfoPromises = await Promise.all(
      Array.from(changes, async ([contract, amount]) => ({
        ...(await solAPI.getTokenInfo(contract)),
        contract,
        amount,
      })),
    );
    // Use the same pre-simulation snapshot for SOL and SPL balances.
    getTokenInfoPromises.unshift({
      amount: BigInt(signer.lamports) - BigInt(signerBefore.lamports),
      cgId: network.coingeckoID,
      contract: NATIVE_TOKEN_ADDRESS,
      decimals: network.decimals,
      icon: network.icon,
      name: network.currencyNameLong,
      symbol: network.currencyName,
    });
    const retVal: DecodedTxResponseType[] = [];
    for (const token of getTokenInfoPromises) {
      const diff = Number(token.amount);
      if (!Number.isSafeInteger(diff)) return null;
      const res: DecodedTxResponseType = {
        change: Math.abs(diff),
        contract: token.contract,
        decimals: token.decimals,
        icon: token.icon || '',
        isNegative: diff < 0,
        name: token.name,
        symbol: token.symbol,
        price: '0',
        USDval: '0',
      };
      const balInfo = allBalances.find(b => b.contract === token.contract);
      if (balInfo) {
        res.USDval = new BigNumber(balInfo.value)
          .times(fromBase(res.change.toString(), res.decimals))
          .toString();
        res.price = balInfo.value;
      } else if (token.cgId) {
        const val = await marketData.getMarketData([token.cgId]);
        const price = val[0]?.current_price ?? 0;
        res.USDval = new BigNumber(price)
          .times(fromBase(res.change.toString(), res.decimals))
          .toString();
        res.price = price.toString();
      }
      if (token.decimals === 0) {
        const assetDetails = await assetFetch(network.node, 'getAsset', {
          id: token.contract,
        }).catch(() => {
          return null;
        });
        if (assetDetails) {
          res.icon = `https://img.mewapi.io/?image=${assetDetails.result.content.links.image}`;
          res.name = assetDetails.result.content.metadata.name;
          res.symbol = assetDetails.result.content.metadata.symbol;
        }
      }
      retVal.push(res);
    }
    retVal.sort(v => (v.isNegative ? -1 * v.change : v.change));
    return retVal;
  });
};

export default decodeTransaction;
