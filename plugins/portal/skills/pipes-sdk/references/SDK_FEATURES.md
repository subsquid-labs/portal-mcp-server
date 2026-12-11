# SDK 1.0 Features & Testing

Reference for SDK 1.0+ APIs: ranges, `defineAbi`, query builders, EVM schema presets, Portal + RPC fallback, graceful shutdown, typed errors, decode-error hooks, testing utilities, Tron/Bitcoin streams, targets, custom targets, and observability. Examples target `@subsquid/pipes@1.0.0`, which was npm `latest` on 2026-12-11 (the `beta` and `alpha` tags point to older prereleases). Re-check with `npm view @subsquid/pipes dist-tags --json`.

## Renamed in the Beta Line

The 1.0 line removed pre-1.0 aliases and renamed several exports. Code written against alpha or early beta builds needs these updates:

| Pre-1.0 | 1.0.0 | Module |
|---------|-------|--------|
| `evmDecoder` | `evmEventDecoder` | `@subsquid/pipes/evm` |
| `evmPortalSource` (alias) | `evmPortalStream` (only name) | `@subsquid/pipes/evm` |
| `EvmPortalStreamOptions` | `ChainStreamOptions<Out>` (+ `EvmSchemaOption<S>`), shared across all chains | `@subsquid/pipes`, `@subsquid/pipes/evm` |
| `solanaPortalSource` (alias) | `solanaPortalStream` (only name) | `@subsquid/pipes/solana` |
| `hyperliquidFillsPortalSource` (alias) | `hyperliquidFillsPortalStream` (only name) | `@subsquid/pipes/hyperliquid` |
| `evmPortalMockStream`, `mockEvmPortalStream`, `finalizedMockPortal` | Removed; use `mockPortal({ blocks })` | `@subsquid/pipes/testing` |
| `batchForInsert` / `chunk` | `chunkForInsert` | `@subsquid/pipes/targets/drizzle/node-postgres` |
| `factorySqliteDatabase` / `contractFactoryStore` | `contractFactorySqliteStore` | `@subsquid/pipes/evm` |
| `SdkError` (enum) | `SdkErrorName` | `@subsquid/pipes` |
| `factory` | `contractFactory` | `@subsquid/pipes/evm` |
| `createClickhouseTarget` | `clickhouseTarget` | `@subsquid/pipes/targets/clickhouse` |
| `createDefaultLogger` | `defaultLogger` | `@subsquid/pipes` |
| `addLog`, `addTransaction`, `addInstruction`, `addFill`, etc. | `addLogRequest`, `addTransactionRequest`, `addInstructionRequest`, `addFillRequest`, etc. | Every query builder |
| `createFinalizationBuffer` / `finalizationBuffer` | Removed; finalized-only targets declare `requiresFinalizedStream: true` | Target/source contract |
| `DecodedInstruction.blockNumber` | Removed; use `block.number` (`programId` is present) | `@subsquid/pipes/solana` |

Prefer the `evmQuery()`, `solanaQuery()`, `hyperliquidFillsQuery()`, `tronQuery()`, and `bitcoinQuery()` factories over direct query-builder constructors. A query builder may be passed directly as `outputs`; call `.build()` before chaining `.pipe()` transforms. Source-level `.pipe()` / `.pipeComposite()` was removed: put one chainable output or a named output record inside the source's required `outputs` option. `StreamData<Out>` and `ChainStreamOptions<Out>` are shared across EVM, Solana, Bitcoin, Tron, and Hyperliquid fills.

Other breaking renames to check when upgrading: `RunConfig` → `PipeContext`, `createDevRunner` → `devRunner`, `ResultOf<T>` → `OutputOf<T>`, `BatchCtx` → `BatchContext`, and `PortalClientOptions` duration keys end in `Ms` (`maxIdleTimeMs`, `maxWaitTimeMs`, `headPollIntervalMs`). Metrics use `sqd_processed_block` / `sqd_end_block`, the preview endpoint is `/preview/transformation`, and profiler options use `name` instead of `id`.

## Time-Based Ranges

`PortalRange` accepts block/slot numbers, ISO date strings, `Date` objects, or `'latest'` (for `from`). Dates are resolved to block numbers via the Portal API.

```typescript
evmEventDecoder({
  range: { from: '2024-01-01' },  // ISO date → block number
  events: { transfers: erc20.events.Transfer },
})

// Date objects
evmEventDecoder({
  range: { from: new Date('2024-01-01'), to: new Date('2024-02-01') },
  events: { ... },
})

// Formatted block numbers (underscores or commas OK in strings)
evmEventDecoder({ range: { from: '18_908_900' }, ... })

// Latest block (only for `from`; avoid on contractFactory decoders)
evmEventDecoder({ range: { from: 'latest' }, ... })
```

**Strict numeric rules (1.0.0):**
- In `PortalRange`, a `number` is **always a block or slot number**, never a Unix timestamp. Pass an ISO string or `Date` for time-based bounds.
- `query.includeAllBlocks(range?)` takes a strict `Range` (`{ from: number; to?: number }` — numbers only, no dates or `'latest'`).
- Inverted ranges (`from > to`) and unresolvable timestamps throw `BlockRangeConfigurationError` (`E0002`).

## `defineAbi` — Use JSON ABIs Without Codegen

`defineAbi()` converts a standard JSON ABI into decoder objects at runtime — no `squid-evm-typegen` step needed.

```typescript
import erc20Json from './erc20.json'
import { defineAbi, evmEventDecoder } from '@subsquid/pipes/evm'

const erc20 = defineAbi(erc20Json)

evmEventDecoder({
  range: { from: '2024-01-01' },
  events: {
    transfers: erc20.events.Transfer,
    approvals: erc20.events.Approval,
  },
})
```

Accepts: plain ABI array, `as const` literal (full type inference), or Hardhat/Foundry artifact with `.abi` field. Uses `@subsquid/evm-codec` (~10x faster than viem).

## Query Builder Shorthands

Factory functions replace `new *QueryBuilder()`:

| Old | New |
|-----|-----|
| `new EvmQueryBuilder()` | `evmQuery()` |
| `new SolanaQueryBuilder()` | `solanaQuery()` |
| `new HyperliquidFillsQueryBuilder()` | `hyperliquidFillsQuery()` |
| `new TronQueryBuilder()` | `tronQuery()` |
| `new BitcoinQueryBuilder()` | `bitcoinQuery()` |

## Tron Portal Streams

`@subsquid/pipes/tron` streams `tron-mainnet` with a native Tron data model (alpha.15+).

```typescript
import { tronPortalStream, tronQuery } from '@subsquid/pipes/tron'

const stream = tronPortalStream({
  id: 'tron-usdt-transfers',
  portal: 'https://portal.sqd.dev/datasets/tron-mainnet',
  outputs: tronQuery()
    .addFields({
      block: { number: true, hash: true, timestamp: true },
      transaction: { transactionIndex: true, hash: true, type: true, energyUsageTotal: true, result: true },
      log: { transactionIndex: true, logIndex: true, address: true, topics: true, data: true },
    })
    // USDT transfer(...) calls + the logs they emit
    .addTriggerSmartContractTransactionRequest({
      request: {
        contract: ['41a614f803b6fd780986a42c78ec9c7f77e6ded13c'], // USDT, bare hex
        sighash: ['a9059cbb'],                                    // transfer(address,uint256)
        logs: true,
      },
      range: { from: 84_000_000 },
    }),
})

for await (const { data } of stream) {
  for (const block of data) {
    // block.header, block.transactions, block.logs, block.internalTransactions
  }
}
```

Request methods on the Tron query builder: `addTransactionRequest` (by contract `type`), `addTransferTransactionRequest` (native TRX, `owner`/`to`), `addTransferAssetTransactionRequest` (TRC-10, `owner`/`to`/`asset`), `addTriggerSmartContractTransactionRequest` (`owner`/`contract`/`sighash`), `addLogRequest` (`address`/`topic0..3`), `addInternalTransactionRequest` (`caller`/`transferTo`), `includeAllBlocks`.

**Tron gotchas:**
- All hex is **bare** (no `0x`): transaction-level addresses are 21-byte `41…` hex; **log addresses use the 20-byte EVM-style form without `41`**; topics/sighashes plain hex
- `timestamp`/`expiration` are Unix **milliseconds**
- Amounts (`fee`, `feeLimit`, `energy*`, `net*`) arrive as decimal strings, surfaced as `bigint`; TRX values are in SUN (1 TRX = 1e6 SUN)
- Log topics hold 32-byte padded values — Tron address = `'41' + topic.slice(-40)`

## Bitcoin Portal Streams

`@subsquid/pipes/bitcoin` streams `bitcoin-mainnet` with a UTXO-model API.

```typescript
import { bitcoinPortalStream, bitcoinQuery } from '@subsquid/pipes/bitcoin'

const stream = bitcoinPortalStream({
  id: 'bitcoin-utxo',
  portal: 'https://portal.sqd.dev/datasets/bitcoin-mainnet',
  outputs: bitcoinQuery()
    .addFields({
      block: { number: true, hash: true, timestamp: true },
      transaction: { transactionIndex: true, txid: true, size: true },
      input: { transactionIndex: true, inputIndex: true, coinbase: true, txid: true, vout: true,
               prevoutValue: true, prevoutScriptPubKeyType: true, prevoutScriptPubKeyAddress: true },
      output: { transactionIndex: true, outputIndex: true, value: true,
                scriptPubKeyType: true, scriptPubKeyAddress: true, scriptPubKeyAsm: true },
    })
    .addTransactionRequest({
      request: { inputs: true, outputs: true },
      range: { from: 900_000, to: 900_002 },
    }),
})

for await (const { data } of stream) {
  for (const block of data) {
    // block.header, block.transactions, block.inputs, block.outputs
  }
}
```

Request methods on the Bitcoin query builder: `addTransactionRequest` (`{inputs, outputs}` relation flags), `addInputRequest` (`type`/`prevoutScriptPubKeyAddress`/`prevoutScriptPubKeyType`/`prevoutGenerated` + `transaction`/`transactionInputs`/`transactionOutputs`), `addOutputRequest` (`scriptPubKeyAddress`/`scriptPubKeyType` + relation flags), `includeAllBlocks`.

**Bitcoin gotchas:**
- Values are **BTC floats** (Bitcoin Core convention), not satoshis
- Hex strings are bare (no `0x`)
- `scriptPubKeyType` gives the standard classification (`pubkeyhash`, `scripthash`, `witness_v0_keyhash`, `witness_v1_taproot`, `nulldata`, …) — no manual script parsing needed
- Coinbase inputs have `coinbase` set and no `txid`/`vout`/prevout data

## EVM Schema Rules & Chain Presets

EVM block and transaction types in `1.0.0` are **strict by default** — `transaction.effectiveGasPrice` (`bigint`) and `transaction.type` (`number`) are required again, and every received block is validated against the fields the query selects.

- **Built-in dataset presets (`evmSchemas` / `evmSchemaDatasets`):** when `portal` is a literal URL matching one of the 7 datasets with known nullable fields — `arbitrum-one` (`arbitrum`), `cronos-mainnet` (`cronos`), `etherlink-mainnet` and `etherlink-shadownet` (`etherlink`), `hedera-mainnet` (`hedera`), `mantle-mainnet` (`mantle`), `metis-mainnet` (`metis`) — `evmPortalStream` and `evmStream` apply that preset automatically (both at runtime and in TypeScript types).
- **Dynamic URLs, proxies, and RPC sources:** a non-literal `string` URL (such as `process.env.PORTAL_URL`) widens the relaxed fields to optional in TypeScript; a proxy URL, RPC source, or custom `BlockStreamClient` gets **no** built-in runtime rules — pass `schema: evmSchemas.mantle` (or a custom rule object) explicitly.
- **Validation failure (`E1008`):** if a block fails schema validation, the pipe stops with `E1008`, naming the block and every failing field and printing a copyable `schema` rule to add to the stream options.

```typescript
import { evmPortalStream, evmQuery, evmSchemas } from '@subsquid/pipes/evm'

const stream = evmPortalStream({
  id: 'mantle-txs',
  portal: process.env.PORTAL_URL!,
  schema: evmSchemas.mantle, // needed when using a proxy URL or RPC fallback on Mantle
  outputs: evmQuery()
    .addFields({ block: { number: true }, transaction: { hash: true, effectiveGasPrice: true, type: true } })
    .addTransactionRequest({ range: { from: 0 }, request: {} }),
})
```

### EVM Query Fields

- **Block:** `uncles`, `withdrawalsRoot`, `withdrawals`, `blobGasUsed`, `excessBlobGas`, plus optional Avalanche header fields (`extDataHash`, `blockExtraData`, `blockGasCost`, `extDataGasUsed`, `timestampMilliseconds`, `minDelayExcess`, `targetExponent`, `minPriceExponent`, `settledHeight`, `settledGasUnix`, `settledGasNumerator`, `settledExcess`).
- **Transaction:** `logsBloom`, `accessList`, and EIP-4844 blob fields `blobVersionedHashes`, `blobGasUsed`, `blobGasPrice` (populated on type-3 transactions; hex or decimal strings decode to `bigint`).

Portal also serves a few columns the SDK schema does not type yet (`parentBeaconBlockRoot`, `requestsHash` on blocks; `maxFeePerBlobGas` on transactions). Column availability varies by dataset — `ethereum-mainnet` and `polygon-mainnet` were reindexed from genesis with the full set.

## EVM Portal + RPC Fallback (`evmStream`)

`evmStream` (experimental in `1.0.0`, exported from `@subsquid/pipes/evm`) reads from an ordered list of sources — typically Portal primary with one or more JSON-RPC endpoints behind it — and falls back automatically when Portal is unavailable or stale:

```typescript
import { evmEventDecoder, evmStream } from '@subsquid/pipes/evm'

const stream = evmStream({
  id: 'usdc-transfers',
  source: [
    { url: 'https://portal.sqd.dev/datasets/ethereum-mainnet' },
    { type: 'rpc', url: process.env.RPC_URL! },
  ],
  outputs: evmEventDecoder({ range: { from: 21_000_000 }, events: { /* ... */ } }),
})
```

- The RPC stack loads lazily when the RPC source is used; install `@subsquid/evm-rpc` and `@subsquid/evm-normalization` together with `@subsquid/evm-rpc`'s peers `@subsquid/rpc-client` and `@subsquid/http-client` (all four are checked at runtime when the RPC source loads).
- Tune failover with `fallback: { sourceRetries, detection, strategy, finalized }`. Setting `rpcFallback: true` in CLI `1.0.0` EVM configs scaffolds this setup automatically (reading `RPC_URL` from `.env`).

## Typed Error System

Framework errors carry unique codes (**102 codes** across `E0001`–`E3002`, checked 2026-12-11 at <https://docs.sqd.dev/en/sdk/pipes-sdk/reference/errors>) linking to `https://docs.sqd.dev/en/sdk/pipes-sdk/errors/{code}`.

| Code(s) | Scope / When |
|---------|--------------|
| `E0001`–`E0002` | Missing pipe `id` (`DefaultPipeIdError`); inverted/unresolvable range (`BlockRangeConfigurationError`) |
| `E0003`–`E0004` | Invalid `solanaInstructionDecoder` `program`/discriminators; overlapping `evmEventDecoder` filters |
| `E0005` | Invalid `shutdown` option passed to `pipeTo()` |
| `E0006` | `contractFactory` resumed with a store missing factory events up to the target cursor |
| `E1003`, `E1006`, `E1008` | Unresolvable deep fork; out-of-order/duplicate portal block; block failed EVM `schema` check (prints copyable rule) |
| `E2012` | ClickHouse 26.8+ misreads pre-beta.12 sync-table timestamps (see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#e2012-clickhouse-268-sync-table-timestamps)) |
| `E2109`–`E2113` | Drizzle/Postgres snapshot table schema evolution cannot proceed safely (PK change, missing `NOT NULL` before-image, ambiguous column rename, name conflict, stale Drizzle schema) |
| `E2201`–`E2214` | BigQuery target config, schema/partition drift, and corrupt state (`E2214`) — see [BIGQUERY_TARGET.md](BIGQUERY_TARGET.md) |
| `E2321`–`E2322` | Parquet directory claimed by another pipe's state file (`E2321`) or holds orphaned data files with no state file (`E2322`) |
| `E2411`, `E2426`, `E2428`–`E2429` | Pub/Sub state schema mismatch (`E2411`), state write failure (`E2426`), `sequenceBarrier` violated by multiple topics (`E2428`) or backward block order (`E2429`) |
| `E3001`–`E3002` | Graceful shutdown stopped the pipe cleanly (`PipelineStoppedError`) or exceeded `shutdown.timeout` (`PipelineShutdownTimeoutError`) |

Code bands: `E0xxx` source/config, `E1xxx` portal/fork/schema, `E2xxx` targets (`E20xx` ClickHouse, `E21xx` Postgres, `E22xx` BigQuery, `E23xx` Parquet, `E24xx` Pub/Sub), `E3xxx` lifecycle/shutdown. Full catalog: `https://docs.sqd.dev/en/sdk/pipes-sdk/reference/errors`; common fixes: [TROUBLESHOOTING.md](TROUBLESHOOTING.md#error-pattern-12-coded-sdk-errors).

## Graceful Shutdown

`pipeTo()` registers `SIGTERM` and `SIGINT` handlers by default (30s timeout budget). On a signal it stops fetching, finishes the in-flight batch, flushes target state, runs `onShutdown` if supplied, and rejects with `PipelineStoppedError` (`E3001`) so code after `await pipeTo(...)` cannot mistake an interruption for a completed range.

```typescript
import { PipelineStoppedError } from '@subsquid/pipes'

try {
  await stream.pipeTo(target, {
    shutdown: {
      timeout: '30s',
      onShutdown: async () => {
        await client.close()
      },
    },
  })
} catch (err) {
  if (!(err instanceof PipelineStoppedError)) throw err
}
```

- Pass `{ shutdown: false }` to handle signals yourself, or `{ shutdown: () => cleanup() }` as shorthand for `{ onShutdown }`.
- Exceeding `timeout` rejects with `PipelineShutdownTimeoutError` (`E3002`). Keep `timeout` below your orchestrator's `SIGKILL` deadline (e.g. `stop_grace_period: 40s` in Docker Compose for a 30s timeout).
- **Client ownership (1.0.0):** targets no longer close clients you pass in (ClickHouse client, `pg.Pool`, BigQuery, Pub/Sub). Close externally supplied clients in `onShutdown` or `finally`.

## Decode-Error Hook (`onError`)

A decode failure is **fatal by default** — one undecodable record kills the pipe. `evmEventDecoder` and `solanaInstructionDecoder` accept an `onError` hook; if the hook returns without throwing, the offending record is **suppressed** and counted in the `sqd_decode_errors_skipped_total` Prometheus metric (labeled by pipe `id`), so dropped records never vanish silently.

```typescript
evmEventDecoder({
  range: { from: 21_000_000 },
  events: { swaps: pendle.events.SwapYtAndToken },
  onError: (ctx, error) => {
    // Old event layout the current ABI can't decode — skip the record, keep the pipe alive
    ctx.logger.warn({ error }, 'skipping undecodable event')
  },
})
```

Use it for known-bad historical records (e.g. an event whose data layout changed between protocol versions). Don't blanket-suppress: a hook that swallows everything hides real ABI mistakes — the metric only tells you *how many* records were dropped, not *why*.

## Testing with `@subsquid/pipes/testing/evm`

Test pipe logic end-to-end without hitting a real portal. Requires `vitest` and `viem` as dev dependencies (note: importing `@subsquid/pipes/testing` currently requires `viem` to be installed).

The library provides:
- **`mockPortal`** (from `@subsquid/pipes/testing`): spin up a mock portal HTTP server that holds a chain and answers each query from it
- **`testLogger`** (from `@subsquid/pipes/testing`): silent/capturing logger for tests
- **`mockMetricsServer`** (from `@subsquid/pipes/testing`): returns `{ server, counter, gauge, histogram, summary, keys }` — pass `mock.server` to `metrics:`
- **`encodeEvent`** (from `@subsquid/pipes/testing/evm`): encode events with full type inference from viem ABIs
- **`mockBlock`** (from `@subsquid/pipes/testing/evm`): build mock blocks with auto-generated metadata (timestamps start at `1_700_000_000 + blockNumber`)
- **`resetMockBlockCounter`** (from `@subsquid/pipes/testing/evm`): reset block numbering between tests
- **`mockBitcoinRpc`** (from `@subsquid/pipes/testing/bitcoin`): mock JSON-RPC server for Bitcoin tests

### Basic test setup

```typescript
import { commonAbis, evmEventDecoder, evmPortalStream } from '@subsquid/pipes/evm'
import { type MockChainPortal, mockPortal } from '@subsquid/pipes/testing'
import { encodeEvent, mockBlock, resetMockBlockCounter } from '@subsquid/pipes/testing/evm'

const ERC20_ABI = [
  {
    type: 'event' as const,
    name: 'Transfer',
    inputs: [
      { name: 'from', type: 'address', indexed: true },
      { name: 'to', type: 'address', indexed: true },
      { name: 'value', type: 'uint256', indexed: false },
    ],
  },
] as const

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' as const
const ALICE = '0x7a250d5630b4cf539739df2c5dacb4c659f2488d' as const
const BOB = '0xc82e11e709deb68f3631fc165ebd8b4e3fc3d18f' as const
```

### Test 1: Decode events from mock blocks

Drain streams with `for await` (`readAll` is `@internal` and not part of the public API):

```typescript
let portal: MockChainPortal

beforeEach(() => resetMockBlockCounter())
afterEach(async () => await portal?.close())

it('should decode ERC20 transfers', async () => {
  const transfer = encodeEvent({
    abi: ERC20_ABI,
    eventName: 'Transfer',
    address: USDC,
    args: { from: ALICE, to: BOB, value: 1_000_000n },
  })

  portal = await mockPortal({
    blocks: [mockBlock({ transactions: [{ logs: [transfer] }] })],
  })

  const stream = evmPortalStream({
    id: 'test',
    portal: portal.url,
    outputs: evmEventDecoder({
      range: { from: 0, to: 1 },
      events: { transfers: commonAbis.erc20.events.Transfer },
    }).pipe((batch) => batch.transfers),
  })

  const transfers = []
  for await (const { data } of stream) transfers.push(...data)
  expect(transfers).toHaveLength(1)
  expect(transfers[0].event.from).toBe(ALICE)
  expect(transfers[0].event.value).toBe(1_000_000n)
  expect(transfers[0].contract).toBe(USDC)
})
```

### Test 2: Custom pipe transformations

```typescript
it('should test custom transformations', async () => {
  const transfer = encodeEvent({
    abi: ERC20_ABI, eventName: 'Transfer', address: USDC,
    args: { from: ALICE, to: BOB, value: 2_000_000n },
  })

  portal = await mockPortal({
    blocks: [mockBlock({ transactions: [{ logs: [transfer] }] })],
  })

  const stream = evmPortalStream({
    id: 'test',
    portal: portal.url,
    outputs: evmEventDecoder({
      range: { from: 0, to: 1 },
      events: { transfers: commonAbis.erc20.events.Transfer },
    })
      .pipe((batch) => batch.transfers)
      .pipe((transfers) =>
        transfers.map((t) => ({
          from: t.event.from,
          to: t.event.to,
          amount: Number(t.event.value) / 1e6,
        })),
      ),
  })

  const results = []
  for await (const { data } of stream) results.push(...data)
  expect(results[0]).toEqual({ from: ALICE, to: BOB, amount: 2 })
})
```

### Key testing patterns

- `encodeEvent` accepts `abi`, `eventName`, `address`, and typed `args`
- `mockBlock` auto-generates `number`, `hash`, `timestamp` (`1_700_000_000 + blockNumber`) — call `resetMockBlockCounter()` in `beforeEach`
- `mockPortal({ blocks })` resolves to `{ url, close() }` plus the chain controls below. Pass `portal.url` to `evmPortalStream`
- The mock answers like the real portal: it filters EVM logs, transactions, traces and state diffs by the query, serves both `/stream` and `/finalized-stream`, answers 204 at the head and 409 for a parent hash that is not on its chain. A block number you did not pass exists as an empty block up to the head
- Options beside `blocks`: `latest` (defaults to the highest block given), `finalized` (defaults to `latest`; `null` makes the dataset report none), `blocksPerResponse`, `previousBlocks`, `maxAddresses`, `kind`, `delay`
- Drive the chain during a test with `portal.append(...blocks)`, `portal.fork(at, branch?)`, `portal.setHead({ latest?, finalized? })` and `portal.fail({ status, times?, retryAfter? })` (supports `529`) or `portal.fail({ stallAfter, times? })`; `portal.requests` records what the pipe asked for. Declare the variable as `MockChainPortal` (or let it infer) to reach these
- `mockPortal(responses)`, the list form, replays an exact response sequence (including `529`) and resolves to plain `{ url, close() }`. Use it only when a test needs that exact sequence
- `mockEvmPortalStream` and `finalizedMockPortal` were **removed** in `1.0.0` — use `mockPortal({ blocks })`
- `mockMetricsServer()` returns `{ server, counter, gauge, histogram, summary, keys }` — pass `metrics: mock.server` to the stream and inspect `mock.counter('...').total`
- Chain `.pipe()` on the decoder/query output inside `outputs` to test transformations
- Multiple event types: pass multiple in `events: { transfers: ..., approvals: ... }` and access `batch.transfers`, `batch.approvals`
- Bitcoin exposes `mockBitcoinRpc` at `@subsquid/pipes/testing/bitcoin` to mock JSON-RPC calls; include `time` when mocking `getblockheader` (`{ height, hash, time }`)

## Decoded Event Field Access in `.pipe()`

When using `evmEventDecoder` with a manual `.pipe()` transform, each decoded event `d` has:

| Field | Type | Description |
|-------|------|-------------|
| `d.event.*` | object | Decoded event parameters (e.g., `d.event.vault`) |
| `d.block.number` | number | Block number |
| `d.rawEvent.transactionHash` | string | Transaction hash |
| `d.rawEvent.logIndex` | number | Log index within the block |
| `d.timestamp` | Date | Block timestamp as JS Date |
| `d.contract` | string | Emitter contract address |
| `d.factory` | object/null | Factory metadata (if using factory pattern) |

**Common mistake:** Using `d.blockNumber` or `d.txHash` (which don't exist). These silently return `undefined`, stored as `0` or `""` in ClickHouse.

CLI `1.0.0` custom templates generate `eventMetadata` (EVM) and `instructionMetadata` (Solana) helpers (replacing pre-1.0 `enrichEvents`), writing each decoded field into its own column and emitting Unix **seconds** for `timestamp`.

## Timestamp Handling (CRITICAL)

`d.timestamp.getTime()` returns **milliseconds**. Match the value format to the **ClickHouse column type and server version**:

| Column type | Recommended JS value | Notes |
|-------------|----------------------|-------|
| `DateTime` (CLI 1.0.0 default) | `Math.floor(d.timestamp.getTime() / 1000)` | Unix **seconds** — all CLI 1.0.0 ClickHouse (`erc20Transfers`, `uniswapV3Swaps`, `custom`) and Postgres templates use seconds |
| `DateTime64(3, 'UTC')` (e.g. Hyperliquid) | `d.timestamp.toISOString()` with `date_time_input_format: 'best_effort'` | Safe across all ClickHouse versions; ClickHouse 26.8+ reads numeric JSON values sent to `DateTime64` as **seconds**, not milliseconds |

```typescript
// DateTime column (CLI 1.0.0 default — Unix seconds)
timestamp: Math.floor(d.timestamp.getTime() / 1000)

// DateTime64(3, 'UTC') column — pass ISO string with date_time_input_format: 'best_effort'
timestamp: d.timestamp.toISOString()
```

**Debugging 1970 dates:** Older pre-1.0 CLI scaffolds created `timestamp DateTime(3)` columns expecting numeric milliseconds. Always run `DESCRIBE TABLE <db>.<table>` first — passing seconds into a `DateTime(3)` column on older ClickHouse or milliseconds into a `DateTime` column both land near 1970.

## Target Configuration

Available targets: ClickHouse, PostgreSQL (Drizzle), BigQuery, Parquet, and Google Pub/Sub. (A `memory` target exists in source for internal tests only and is **not** exported from `@subsquid/pipes@1.0.0`.)

### ClickHouse

```typescript
import { clickhouseTarget } from '@subsquid/pipes/targets/clickhouse'

stream.pipeTo(clickhouseTarget({
  client: createClient({ url: process.env.CLICKHOUSE_URL }),
  onData: async ({ store, data, ctx }) => {
    await store.insert({ table: 'transfers', values: data.transfers, format: 'JSONEachRow' })
  },
  onRollback: async ({ reason, store, safeCursor }) => {
    // reason: 'recovery' (every restart with a saved cursor) | 'fork' (chain reorg)
    await store.removeRowsAfter(safeCursor, { tables: 'transfers' })
  },
}))
```

**`store.removeRowsAfter(cursor, { tables, where?, params?, column? })`** writes the block condition itself: it removes rows above `safeCursor.number` and stops at `safeCursor.upTo` when the target sets it, so the hook cannot remove rows outside the block range this pipe wrote. The target sets `upTo` on a fork (the cursor the fork rolls back from) and after a run that stopped inside its first batch (that batch's last block). `tables` takes one name or an array, and `column` defaults to `block_number`. Pass `where` and `params` only for a table several pipes write, to pick this pipe's rows.

The target saves a start cursor before the first batch's data, so the hook also runs with `reason: 'recovery'` after a crash inside the first batch. There `safeCursor.number` is one block below the range start (`-1` for a range that starts at 0). `store.removeAllRows` is deprecated because it can delete another pipe's rows in a shared table. Without an `onRollback` hook the target warns at startup and refuses a fork on the hot stream with `E2007`.

**ClickHouse 26.8+ (`E2012`):** ClickHouse 26.8+ reads numeric JSON inputs to `DateTime64` as seconds instead of milliseconds. If a `sync` table created by a pre-beta.12 SDK is opened on ClickHouse 26.8+, startup stops with `E2012` until the sync-table timestamps are repaired; see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#e2012-clickhouse-268-sync-table-timestamps). CLI 1.0.0 also sets `input_format_skip_unknown_fields: 0` so column mismatches fail inserts loudly.

**Rollbacks and materialized views:** `store.removeRowsAfter` removes rows by inserting **cancel rows** (`sign = -1`) when the table is a `CollapsingMergeTree`/`VersionedCollapsingMergeTree` (or Replicated variant) with a `sign` column — the only delete mechanism that propagates through materialized views. Write MVs rollback-aware: aggregate with the sign (`sum(value * sign)`, `sum(sign)` for counts). On any other engine it falls back to a lightweight `DELETE` with a warning — the table is cleaned but MVs built on it keep the removed rows. Irreversible aggregates (`min`, `max`, `uniq`, `argMax`) cannot be rolled back by any mechanism — recompute the affected tail after a fork. A `minmax` skip index on `block_number` is auto-created on first rollback; call `store.ensureRollbackIndex({ table })` in `onStart` to set it up eagerly.

### PostgreSQL with Drizzle

```typescript
import { chunkForInsert, drizzleTarget } from '@subsquid/pipes/targets/drizzle/node-postgres'

stream.pipeTo(drizzleTarget({
  db: drizzle(pool),
  tables: [transfersTable],
  // ONE destructured object; insert via `tx`, NOT `ctx.db`
  onData: async ({ tx, data, ctx }) => {
    for (const rows of chunkForInsert(data.transfers)) {
      await tx.insert(transfersTable).values(rows)
    }
  },
  onStart: async ({ db }) => { /* create tables / run migrations */ },
  onBeforeRollback: async ({ tx, cursor }) => { /* optional, before rollback deletes */ },
  onAfterRollback: async ({ tx, cursor }) => { /* optional, after rollback deletes */ },
  settings: {
    state: { id: 'my-pipe' },                         // pin cursor key; defaults to the pipe id
    transaction: { isolationLevel: 'serializable' },  // default isolation level
  },
}))
```

- **Insert via `tx`, not `ctx.db`.** Each `onData` batch runs inside the target's snapshot/rollback transaction, and `tx` is that transaction handle. Writing through `ctx.db` bypasses it, so rows escape the rollback snapshot and a reorg cannot undo them. The callback takes **one** destructured object `{ tx, data, ctx }`. Use `chunkForInsert` from `@subsquid/pipes/targets/drizzle/node-postgres` to stay under Postgres's 32,767-parameter limit.
- **`tablesFilter` in `drizzle.config.ts`:** include `tablesFilter: ['!sync', '!*__snapshots']` so Drizzle never diffs or drops Pipes' internal state/snapshot tables. Apply schema changes via `db:generate` + `db:migrate` (never `db:push`).
- **Automatic snapshot schema evolution (1.0.0):** on startup the target reconciles each `<table>__snapshots` table when you add or drop columns on a tracked table (the DB role must own `<table>__snapshots`). Changing an existing column's type is not auto-evolved, and unsafe changes stop with `E2109`–`E2113` (primary key changed with live undo data, missing `NOT NULL` before-image, ambiguous rename, name conflict, or stale Drizzle schema).

### BigQuery

```typescript
import { BigQuery } from '@google-cloud/bigquery'
import { bigqueryTarget } from '@subsquid/pipes/targets/bigquery'

stream.pipeTo(bigqueryTarget({
  client: { bigquery: new BigQuery({ projectId: PROJECT }) },
  dataset: 'eth_transfers',
  tables: [{
    table: 'transfers',
    blockNumberColumn: 'block_number',
    schema: [
      { name: 'block_number', type: 'INT64', mode: 'REQUIRED' },
      { name: 'block_timestamp', type: 'TIMESTAMP', mode: 'REQUIRED' },
      { name: 'from', type: 'STRING', mode: 'REQUIRED' },
      { name: 'to', type: 'STRING', mode: 'REQUIRED' },
      { name: 'amount', type: 'BIGNUMERIC', mode: 'NULLABLE' },
      { name: 'amount_raw', type: 'STRING', mode: 'REQUIRED' },
    ],
    clusterBy: ['from'],
  }],
  onData: async ({ store, data }) => {
    store.insert('transfers', data.transfers.map(t => ({ /* row */ })))  // synchronous buffer; commits when onData returns
  },
}))
```

Key facts: uses the BigQuery Storage Write API; tables auto-create with `PARTITION BY RANGE_BUCKET(block_number, …)` (partition column forced `INT64 NOT NULL`); declared schema is enforced against existing tables (fails fast on mismatch); reorgs run bounded `DELETE`s per tracked table, resumed idempotently after crashes; per-table write streams close automatically in `finally` (externally supplied `bigquery`/`writer` clients remain open). Gotchas: `TIMESTAMP` wire format is INT64 **microseconds** (`date.getTime() * 1000` or JS `Date` — raw milliseconds land in 1970); uint256 overflows `BIGNUMERIC` (38 integer digits, max ≈ 5.79e38) — clamp and keep the exact decimal in a `STRING` column.

Deep reference — full `bigqueryTarget` options, GCP prerequisites, `sync` WAL table, fork/crash recovery, `E2201`–`E2214` codes, and query-cost rules: [BIGQUERY_TARGET.md](BIGQUERY_TARGET.md).

### Google Pub/Sub (beta.2+)

```typescript
import { PubSub } from '@google-cloud/pubsub'
import { pubsubTarget } from '@subsquid/pipes/targets/pubsub'

stream.pipeTo(pubsubTarget({
  pubsub: new PubSub({ projectId: process.env.GOOGLE_CLOUD_PROJECT }),
  state: { path: './state/transfers.sqlite' }, // cursor, rollback manifest, outbox, sequence
  namespace: 'base-erc20',
  allowColdStart: true, // first run only; remove once the namespace has published
  topics: {
    transfers: {
      topic: 'evm.base.erc20-transfers',
      map: ({ data }) => data.map((t) => ({
        data: {
          _id: `${t.block.hash}:${t.rawEvent.logIndex}`,
          token: t.rawEvent.address,
          from: t.event.from,
          to: t.event.to,
          amount: t.event.value,
          block: t.block.number,
          timestamp: t.timestamp,
        },
        block: t.block,
        attributes: { token: t.rawEvent.address },
      })),
    },
  },
}))
```

`topics` routes emit BigQuery CDC-compatible JSON rows with `_id`, `_CHANGE_TYPE`, `_CHANGE_SEQUENCE_NUMBER`, and a `_finalized` message attribute; fork repair emits a later `DELETE` or restoring `UPSERT`. `bigint` encodes as a decimal string and `Date` as RFC 3339, so choose destination column types accordingly. The SQLite state file is load-bearing: keep it on durable storage and run one producer per path. Losing its sequence counter can cause BigQuery to ignore lower replacement sequence numbers.

Key `pubsubTarget` options (`1.0.0`):

- **`allowColdStart`** (default `false`): a run that finds empty state is refused with `E2420`, because restarting the sequence under a namespace that already published makes rows freeze downstream. Set `true` to bootstrap a namespace that has never published, then remove it.
- **`publishFrom`** (default `'latest'`): resolved to the current head on first start and persisted. The pipe may read earlier blocks for warm-up, but nothing below this block is published. Pass a block number to publish history.
- **`sequenceBarrier`** (default `true`): keeps `_CHANGE_SEQUENCE_NUMBER` gap-free, which limits the producer to one topic (`E2428`) and in practice one route (`E2429` on a batch spanning several blocks). Merge streams into one route's `map`, or set `false` when no consumer relies on a contiguous sequence.
- **`mode`** on a route: `'event'` (default, ids are write-once) or `'materialized'` (ids may be revised; `windowTopic` builds such a route).
- **`assumeNoForks`**, **`topicSetup`** (`'validate'` default, `'create'`, `'none'`), **`attributes`**, **`publish.*`** and **`settings.id`**: see the published `pubsubTarget` reference.

Every route is a CDC row route; `signals` was removed. Pub/Sub delivery is at-least-once. Needs the optional peers `@google-cloud/pubsub` and `better-sqlite3`.

**State upgrades (`E2411`):** schema 4 is current. A schema 3 file from `1.0.0-beta.4` migrates in place once its outbox has no pending signal operations. Any other incompatible state version stops with `E2411` — recover by creating fresh state under a fresh `namespace` with `allowColdStart: true` and re-bootstrapping downstream consumers (never delete state under an already-published namespace). Finalized rows prune incrementally (1,000 rows per transaction between batches). A failed state write stops with `E2426`; see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#error-pattern-12-coded-sdk-errors).

### Parquet

```typescript
import { parquetTarget, parquetjsEngine } from '@subsquid/pipes/targets/parquet'

stream.pipeTo(parquetTarget({
  dir: './parquet-out',
  tables: [{
    table: 'transfers',
    schema: {
      blockNumber: { type: 'INT64' },            // default block-number column, required
      timestamp: { type: 'TIMESTAMP', optional: true },  // ← Date
      day: { type: 'DATE', optional: true },             // ← Date truncated to UTC day
      topics: { type: 'LIST', element: { type: 'UTF8' } },  // ← plain array
      amount: { type: 'UTF8' },                  // uint256 fits no Parquet numeric — keep decimal text
    },
  }],
  settings: {
    rollover: { maxBytes: 128 * 1024 * 1024 },
    engine: parquetjsEngine({ rowGroupSize: 10_000, compression: 'SNAPPY' }),
  },
  onData: ({ store, data }) => { store.insert('transfers', data.transfers.map(t => ({ /* row */ }))) },
}))
```

Key facts: writes **finalized-only** rotating files (`<min>-<max>.parquet`) readable directly by DuckDB/Spark/Athena/ClickHouse `s3()`; constant memory; crash-safe via a durable cursor file (`_sqd_parquet_state.<pipe-id>.json`). One `dir` belongs to one pipe: startup refuses a directory that holds another pipe's state file (`E2321`) or published `.parquet` files with no state file (`E2322`) before touching anything; `settings.id` only names the state file. Leaf column types: `INT64`, `INT32`, `UTF8`, `BYTE_ARRAY`, `BOOLEAN`, `DOUBLE`, `TIMESTAMP`, `DATE`, `JSON` (plus nested `LIST` and `STRUCT`); `DECIMAL` is unsupported (use `UTF8` or a scaled `INT64`). Configure `rowGroupSize` and `compression` (`UNCOMPRESSED`, `SNAPPY` default, `GZIP`, `BROTLI`) on `parquetjsEngine({ rowGroupSize, compression })`, **not** as top-level fields on `ParquetSettings`. Requires optional peer dep `@dsnp/parquetjs`. `onData` must be a pure function of the batch.

### Custom & Finalized-Only Targets (`createTarget`)

Custom targets use `createTarget({ requiresFinalizedStream?, write, resolveFork? })`:

- `write` receives `{ id, finalized, read, logger }`. Call `read(state?, options?)`:
  - `state?: TargetState` is `{ latest: BlockCursor; finalized: BlockCursor | null }` — **`finalized` is a required key** (pass `null` explicitly when unknown or cold-started, never omit it).
  - `options?: ReadOptions` supports `{ perBlockUnfinalized?: boolean }` for targets that attribute rollbacks to a batch's last block (like Postgres snapshots); row-stamped targets like ClickHouse leave it off.
- Finalized-only targets set `requiresFinalizedStream: true`; the source then reads `/finalized-stream` directly (`createFinalizationBuffer` / `FinalizationBuffer` are removed). A bounded range whose `to` is above the finalized head waits until those blocks finalize, so CI/cron backfills should end at or below the finalized head.

## Cursor Keying — Upgrading to alpha.15

Targets key their sync cursor by the pipe's source `id` (previously a static `"stream"` key in ClickHouse). Applies to ClickHouse, BigQuery, Postgres, and Parquet.

- **Fresh projects:** nothing to do — each pipe's progress is isolated by its `id`.
- **Upgrading one pipe per database:** the legacy ClickHouse cursor migrates to the pipe's `id` automatically on first resume.
- **Upgrading multiple pipes that shared one offset table:** only one of them owned the surviving legacy cursor — pin an explicit cursor key per pipe via `clickhouseTarget({ settings: { id: '...' } })` **before** upgrading such setups.
- The pipe `id` passed to `*PortalStream({ id })` is therefore load-bearing: renaming it orphans the old cursor and the pipe re-syncs from its range start.

## Stream Options: Auth, Cache, Metrics, Tracing, Pipes UI

These wire in as top-level options on `*PortalStream({ ... })` / `evmStream({ ... })`.

### Portal API key (`portal.apiKey`)

Pass an object to `portal:` to authenticate with `x-api-key` (an empty string `""` or `undefined` omits the header; the user configures the key in their own environment):

```typescript
evmPortalStream({
  id: 'erc20',
  portal: { url: 'https://portal.sqd.dev/datasets/ethereum-mainnet', apiKey: portalKey },
  outputs: evmEventDecoder({ /* ... */ }),
})
```

### Portal response cache (`cache`)

On-disk SQLite + zstd cache of Portal responses, keyed by query hash + block range. Speeds up re-runs and backfills over the same range. Needs `better-sqlite3` (optional peer dep).

```typescript
import { portalSqliteCache } from '@subsquid/pipes/portal-cache/node'

evmPortalStream({
  id: 'erc20',
  portal: 'https://portal.sqd.dev/datasets/ethereum-mainnet',
  cache: portalSqliteCache({ path: './.portal-cache.sqlite' }), // { path, compress? } — compress defaults true (zstd)
  outputs: evmEventDecoder({ /* ... */ }),
})
```

### Prometheus metrics (`metrics`)

```typescript
import { metricsServer } from '@subsquid/pipes/metrics/node'

evmPortalStream({ /* ... */ metrics: metricsServer({ port: 9090 }) })
```

- `metricsServer()` uses its own Prometheus registry and defaults CORS to loopback origins (`localhost`, `127.0.0.1`, `[::1]` on any port). Override with `cors: { origin: ['https://dash.example.com'] }` or `cors: false`.
- Custom metrics require an explicit numeric value on `Counter.inc(1)` or `Counter.inc(labels, 1)` (zero-arg `.inc()` is not accepted).
- When running multiple pipes locally with `devRunner` (`@subsquid/pipes/runtime/node`), `retry: 0` disables retries (in pre-1.0 it fell back to 5).

### OpenTelemetry tracing (`profiler`)

```typescript
import { opentelemetryProfiler } from '@subsquid/pipes/opentelemetry'

evmPortalStream({ /* ... */ profiler: opentelemetryProfiler() })
```

The stream-level `profiler?: boolean | SpanHooks` defaults to **on when `NODE_ENV !== 'production'`**. Pass `opentelemetryProfiler()` to export spans over OTLP (needs `@opentelemetry/sdk-node` + an exporter), or `profiler: false` to disable.

### Pipes UI

`@subsquid/pipes-ui@1.0.0` (binary `pipes-ui`) serves a local dashboard over one or more `metricsServer()` instances:

```bash
# Put config.yaml in the working directory (or set PIPES_UI_CONFIG=/path/to/config.yaml):
# metrics_server_url:
#   - url: http://localhost:9090
#     name: Local Dev
PORT=3000 npx @subsquid/pipes-ui@1.0.0
```

Configure endpoints via `config.yaml` / `PIPES_UI_CONFIG` and bind port via `PORT` (default `3000`); there is no `METRICS_SERVER_URL` environment variable. See [Pipes UI docs](https://docs.sqd.dev/en/sdk/pipes-sdk/evm/guides/basic-development/pipes-ui).
