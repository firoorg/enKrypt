import { EvmNetwork } from '../../types/evm-network';
import { DecodedTx, EthereumTransaction } from './types';
import {
  getKnownNetworkTokens,
  TokenList,
} from '../assets-handlers/token-lists';
import { SupportedNetworkNames } from '../assets-handlers/types/tokenbalance-mew';
import { transactionRecipient } from '../common';
import DataDecode from './data-decoder';
import { bufferToHex } from '@enkryptcom/utils';
import type EvmApi from '../api';
import MarketData from '@/libs/market-data';
import { EthereumRawInfo } from '@/types/activity';
const decodeTx = async (
  tx: EthereumTransaction | EthereumRawInfo,
  network: EvmNetwork,
): Promise<DecodedTx> => {
  const to = transactionRecipient(tx.to);
  const isContractCreation = !to;
  let tokenTo = to ?? null;
  let tokenName: string = network.currencyName;
  let tokenValue: string =
    tx.value && !/^0x0*$/i.test(tx.value) ? tx.value : '0x0';
  let tokenDecimals: number = network.decimals;
  let tokenImage: string = network.icon;
  let tokenSymbol: string = network.currencyName;
  let CGToken: string | undefined = network.coingeckoID;
  let currentPriceUSD = 0;
  const marketData = new MarketData();
  const dataDecoder = new DataDecode({
    data: tx.data as string,
    to,
    value: tx.value as string,
  });
  const setInfoFromNetwork = (address: string): Promise<void> => {
    return (network.api() as Promise<EvmApi>).then(api => {
      return api.getTokenInfo(address).then(tokenInfo => {
        tokenName = tokenInfo.name;
        tokenDecimals = tokenInfo.decimals;
        tokenSymbol = tokenInfo.symbol;
        const decodedInfo = dataDecoder.decode();
        if (decodedInfo.tokenValue) {
          tokenValue = decodedInfo.tokenValue;
          tokenTo = decodedInfo.tokenTo!;
        }
        CGToken = undefined;
        currentPriceUSD = 0;
      });
    });
  };
  if (to && tokenValue === '0x0' && dataDecoder.isTokenAction) {
    if (TokenList[network.name as SupportedNetworkNames]) {
      const knownTokens = await getKnownNetworkTokens(network.name);
      const curToken = knownTokens[to.toLowerCase()];
      if (curToken) {
        tokenName = curToken.name;
        tokenImage = curToken.logoURI;
        tokenDecimals = curToken.decimals;
        tokenSymbol = curToken.symbol;
        CGToken = undefined;
        const decodedInfo = dataDecoder.decode();
        if (decodedInfo.tokenValue) {
          tokenValue = decodedInfo.tokenValue;
          tokenTo = decodedInfo.tokenTo!;
        }
        await marketData
          .getMarketInfoByContracts(
            [to.toLowerCase()],
            network.coingeckoPlatform!,
          )
          .catch(() => null)
          .then(marketInfo => {
            if (marketInfo?.[to.toLowerCase()]) {
              currentPriceUSD =
                marketInfo[to.toLowerCase()]!.current_price ?? 0;
              CGToken = marketInfo[to.toLowerCase()]!.id;
            }
          });
      } else {
        await setInfoFromNetwork(to);
      }
    } else {
      await setInfoFromNetwork(to);
    }
  }
  if (CGToken === network.coingeckoID && network.coingeckoID) {
    await marketData.getMarketData([CGToken!]).then(marketInfo => {
      currentPriceUSD = marketInfo[0]?.current_price ?? 0;
    });
  }
  return {
    isContractCreation,
    dataHex: bufferToHex(dataDecoder.data),
    toAddress: to?.toLowerCase(),
    decodedHex: dataDecoder.decode().values,
    decoded: !isContractCreation && dataDecoder.decode().decoded,
    tokenDecimals,
    tokenImage,
    tokenName,
    tokenValue,
    tokenSymbol,
    tokenTo,
    currentPriceUSD,
  };
};

export { decodeTx };
