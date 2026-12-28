import BigNumber from 'bignumber.js';
import { createAsyncLock } from '@/libs/utils/async-mutex';
import { FullTransactionModel } from '@/providers/bitcoin/libs/electrum-client/abstract-electrum';
import { firoElectrum } from '@/providers/bitcoin/libs/electrum-client/electrum-client';
import { base64ToReversedHex } from '@/libs/spark-handler/utils';
import SparkHistoryState, {
  MAX_SPARK_ACTIVITIES,
} from '@/libs/utils/spark-history-state';
import {
  getActiveSparkHistoryOptions,
  withSparkHistoryLock,
  type SparkHistoryOptions,
} from '@/libs/utils/spark-history';
import { SyncedSparkCoin } from '@/libs/utils/updateAndSync/markCoinsAsUsed';
import { Activity, ActivityStatus, ActivityType } from '@/types/activity';
import { BaseNetwork } from '@/types/base-network';

export type SparkHistoryEntry = {
  txid: string;
  isIncoming: boolean;
  // Base units of this wallet's own coins spent and created by the tx.
  spent: BigNumber;
  created: BigNumber;
};

type RebuildSparkHistoryOptions = {
  coins: SyncedSparkCoin[];
  network: BaseNetwork;
  sparkAddress?: string;
  fetchDetails?: boolean;
  ownedAddresses?: ReadonlySet<string>;
  history?: SparkHistoryOptions;
};

export const HIDDEN_SPARK_ADDRESS = 'Hidden';

const sparkHistoryState = new SparkHistoryState();

const rebuildLock = createAsyncLock();

const decodeTxid = (base64?: string | null): string | null => {
  if (!base64) return null;
  try {
    return base64ToReversedHex(base64);
  } catch {
    return null;
  }
};

const addTo = (map: Map<string, BigNumber>, txid: string, value: BigNumber) =>
  map.set(txid, (map.get(txid) ?? new BigNumber(0)).plus(value));

// Electrum returns tx amounts in whole FIRO (e.g. 0.00009428).
const toBaseUnits = (value: number | undefined, decimals: number) =>
  new BigNumber(value ?? 0)
    .shiftedBy(decimals)
    .integerValue(BigNumber.ROUND_HALF_UP);

export const getEntrySignature = (entry: SparkHistoryEntry): string =>
  `${entry.isIncoming ? 'in' : 'out'}:${entry.spent.toFixed(0)}:${entry.created.toFixed(0)}`;

export const classifySparkHistory = (
  coins: SyncedSparkCoin[],
): SparkHistoryEntry[] => {
  const spentIn = new Map<string, BigNumber>();
  const createdIn = new Map<string, BigNumber>();

  // One scan gives undated receipts the same observation time. Visit newer
  // sets first, preserving the server's newest-first order within each set.
  const ordered = [...coins].sort((a, b) => b.setId - a.setId);
  ordered.forEach(coin => {
    const value = new BigNumber(String(coin.value ?? 0));
    if (!value.isFinite()) return;

    // Skip just this coin; a bad id must not shift the values of the others.
    const createdTxid = decodeTxid(coin.coin?.[1]);
    if (createdTxid) addTo(createdIn, createdTxid, value);

    const spentTxid = coin.isUsed ? decodeTxid(coin.txHash) : null;
    if (spentTxid) addTo(spentIn, spentTxid, value);
  });

  const sends = [...spentIn].map(([txid, spent]) => ({
    txid,
    isIncoming: false,
    spent,
    // Coins this wallet got back from its own send are the change.
    created: createdIn.get(txid) ?? new BigNumber(0),
  }));
  const receives = [...createdIn]
    .filter(([txid]) => !spentIn.has(txid))
    .map(([txid, created]) => ({
      txid,
      isIncoming: true,
      spent: new BigNumber(0),
      created,
    }));

  return [...sends, ...receives];
};

const getSentValue = (
  entry: SparkHistoryEntry,
  tx: FullTransactionModel | undefined,
  decimals: number,
): { to: string | null; value: BigNumber } => {
  const transparentOuts = (tx?.vout ?? []).filter(
    out => out.scriptPubKey?.addresses?.length,
  );
  // Outputs to a transparent address are public, so the amount is exact.
  if (transparentOuts.length) {
    return {
      to: transparentOuts[0]?.scriptPubKey?.addresses?.[0] ?? null,
      value: transparentOuts.reduce(
        (sum, out) => sum.plus(toBaseUnits(out.value, decimals)),
        new BigNumber(0),
      ),
    };
  }

  const fee = (tx?.vin ?? []).reduce(
    (sum, input) => sum.plus(toBaseUnits(input.nFees, decimals)),
    new BigNumber(0),
  );
  const spentMinusChange = entry.spent.minus(entry.created);
  const value = spentMinusChange.minus(fee);
  // A send to this wallet's own Spark address only costs the fee.
  return { to: null, value: value.gt(0) ? value : spentMinusChange };
};

const getTransparentSender = (tx: FullTransactionModel): string | undefined =>
  (tx.vin ?? []).find(input => input.address)?.address ??
  (tx.vin ?? []).find(input => input.addresses?.length)?.addresses[0];

export const buildSparkActivity = (
  entry: SparkHistoryEntry,
  tx: FullTransactionModel | undefined,
  network: BaseNetwork,
  sparkAddress?: string,
): Activity => {
  const ownAddress = sparkAddress ?? HIDDEN_SPARK_ADDRESS;
  // Without an explicit detail request, these rows come from confirmed
  // anonymity sets and spent tags. Zero hides the unknown date in the UI.
  const isConfirmed = !tx || (tx.height ?? 0) > 0;

  let from = ownAddress;
  let to = ownAddress;
  let value = entry.created;

  if (entry.isIncoming) {
    from = (tx && getTransparentSender(tx)) ?? HIDDEN_SPARK_ADDRESS;
  } else {
    const sent = getSentValue(entry, tx, network.decimals);
    to = sent.to ?? HIDDEN_SPARK_ADDRESS;
    value = sent.value;
  }

  return {
    network: network.name,
    from,
    to,
    isIncoming: entry.isIncoming,
    status: isConfirmed ? ActivityStatus.success : ActivityStatus.pending,
    timestamp: tx?.time ? tx.time * 1000 : tx ? Date.now() : 0,
    type: ActivityType.transaction,
    value: value.toFixed(0),
    transactionHash: entry.txid,
    token: {
      icon: network.icon,
      symbol: network.currencyName,
      name: network.currencyName,
      decimals: network.decimals,
    },
  };
};

const fetchTxs = async (
  txids: string[],
): Promise<Record<string, FullTransactionModel>> => {
  try {
    return await firoElectrum.multiGetTransactionByTxid(txids);
  } catch {
    // One tx the server does not know fails the whole batch; fetch them one
    // by one so it cannot hold back the rest of the history.
    const results = await Promise.allSettled(
      txids.map(txid => firoElectrum.multiGetTransactionByTxid([txid])),
    );
    return results.reduce<Record<string, FullTransactionModel>>(
      (txs, result) =>
        result.status === 'fulfilled' ? { ...txs, ...result.value } : txs,
      {},
    );
  }
};

const runRebuild = async (
  {
    coins,
    network,
    sparkAddress,
    fetchDetails = false,
    ownedAddresses,
  }: RebuildSparkHistoryOptions,
  options: SparkHistoryOptions,
): Promise<boolean> => {
  const entries = classifySparkHistory(coins);
  if (coins.length && !entries.length) return true;

  // An older scan may have passed its revision check and still be writing.
  // Wait for it before deciding what to detach, even on an empty scan.
  const [saved, signatures] = await withSparkHistoryLock(() =>
    Promise.all([
      fetchDetails
        ? sparkHistoryState.getAllActivities(options)
        : sparkHistoryState.getStoredActivities(options),
      sparkHistoryState.getSyncedSignatures(options),
    ]),
  );
  const savedByTxid = new Map(saved.map(act => [act.transactionHash, act]));

  const selfSends = new Set<string>();
  const evicted: SparkHistoryEntry[] = [];
  const changed = entries.filter(entry => {
    const savedRow = savedByTxid.get(entry.txid);
    // Detail requests can use an older snapshot. Only enrich rows that
    // still match the last full scan.
    if (fetchDetails) {
      return (
        !!savedRow &&
        !savedRow.timestamp &&
        signatures[entry.txid] === getEntrySignature(entry)
      );
    }
    if (!savedRow) {
      if (signatures[entry.txid] !== getEntrySignature(entry)) return true;
      evicted.push(entry);
      return false;
    }
    if (
      !entry.isIncoming &&
      entry.created.gt(0) &&
      ownedAddresses?.has(savedRow.to?.toLowerCase()) &&
      !entry.spent.minus(entry.created).eq(savedRow.value)
    ) {
      selfSends.add(entry.txid);
      return true;
    }
    if (savedRow.status !== ActivityStatus.success) return true;
    if (savedRow.isIncoming && !entry.isIncoming) return true;
    const isSyncRow =
      savedRow.type === ActivityType.spark_transaction ||
      entry.txid in signatures;
    return isSyncRow && signatures[entry.txid] !== getEntrySignature(entry);
  });
  // Only a completed scan replaces chain-derived history.
  const detached = new Set<string>();
  if (!fetchDetails) {
    for (const hash of Object.keys(signatures)) detached.add(hash);
    for (const row of saved) {
      if (row.status === ActivityStatus.success && row.transactionHash)
        detached.add(row.transactionHash);
    }
    for (const entry of entries) detached.delete(entry.txid);
    // Fill gaps locally from entries previously pushed out by the cap.
    if (evicted.length) {
      const removed = saved.filter(
        row =>
          detached.has(row.transactionHash) &&
          row.transactionHash in signatures,
      ).length;
      const slots = MAX_SPARK_ACTIVITIES - saved.length + removed;
      if (slots > 0) changed.push(...evicted.slice(0, slots));
    }
  }
  if (!changed.length && !detached.size) return true;

  // Fetching even just the transaction IDs links private sends and receipts.
  // Only the explicit history detail action may make these requests.
  const txs: Record<string, FullTransactionModel> = fetchDetails
    ? await fetchTxs(changed.map(entry => entry.txid))
    : {};

  const rows: Activity[] = [];
  const newSignatures: Record<string, string> = {};
  changed.forEach(entry => {
    const tx = txs[entry.txid];
    if (fetchDetails && !tx) return;
    rows.push(buildSparkActivity(entry, tx, network, sparkAddress));
    newSignatures[entry.txid] = getEntrySignature(entry);
  });
  if (rows.length || detached.size) {
    await sparkHistoryState.upsertSyncedActivities(
      rows,
      newSignatures,
      options,
      detached,
      selfSends,
      fetchDetails,
    );
  }
  return rows.length === changed.length;
};

export const rebuildSparkHistory = async (
  options: RebuildSparkHistoryOptions,
) => {
  // Pin the destination before waiting for an earlier rebuild to finish.
  const history =
    options.history ??
    (await getActiveSparkHistoryOptions(options.network.name));
  return rebuildLock.run(() => runRebuild(options, history));
};
