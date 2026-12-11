# Templates & Network-Specific Setup

The Pipes CLI (`@subsquid/pipes-cli`, binary `pipes`) ships with a catalog of templates; discover them with:
```bash
npx @subsquid/pipes-cli@1.0.0 init --schema
```

Template IDs are **camelCase** (`uniswapV3Swaps`, not `uniswap-v3-swaps`). Each template has a strict `params` schema — treat `npx @subsquid/pipes-cli@1.0.0 init --schema` as authoritative (`https://cdn.subsquid.io/schemas/pipes_cli_config.json` can lag `1.0.0`).

Current catalog (verified against published `@subsquid/pipes-cli@1.0.0` on 2026-12-11): `networkType: "evm"` → `custom`, `erc20Transfers`, `uniswapV3Swaps`; `networkType: "svm"` → `custom`, `tokenBalances`. Targets: `clickhouse`, `postgresql` (the alpha CLI's `memory` sink option does not exist).

> **Strict CLI config keys & `--force` regeneration:** top-level `defaultNetwork` (not `network`), `target` (not `sink`), optional `pipeId` (letters, digits, dots, underscores, hyphens; ≤64 chars) to pin the cursor key, and optional `rpcFallback: true` (EVM only — generates `evmStream` reading `RPC_URL` from `.env`, never storing the RPC URL in `pipes.config.json`). `--config-id <id>` accepts Pipes Starter UI configs, and `--config` accepts a file path or inline JSON. The CLI persists the config to `pipes.config.json`. To regenerate an existing project with `--force`, run from its **parent directory** (not inside the project); `pipeId` is required on existing projects, `.env` and custom keys in `pnpm-workspace.yaml` are preserved, and `db:generate` is skipped (for a PostgreSQL schema reset, run `db:generate` before `db:migrate`).

> **The CLI's built-in network list can lag Portal** — `defaultNetwork` validates against a bundled slug list (e.g. `galxe-gravity` is absent from CLI `1.0.0` after its removal in `beta.4`, while Portal may add or drop datasets independently). Verify any dataset with `curl -I https://portal.sqd.dev/datasets/{name}/metadata` before scaffolding.

> **Generated projects pin `"@subsquid/pipes": "1.0.0"`** (CLI 1.0.0; re-check with `npm view @subsquid/pipes dist-tags --json`). Projects from older pre-1.0 CLIs pinned `"alpha"` or `"^1.0.0-beta.*"` — see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#error-pattern-11-renamed-sdk-exports-after-reinstall) if upgrading an older project.

## What the CLI generates

A CLI `1.0.0` project includes production defaults beyond `src/index.ts`:
- **`src/index.ts` uses `evmPortalStream` + `evmEventDecoder`** (or `evmStream` with Portal + JSON-RPC fallback when `rpcFallback: true`), catches `PipelineStoppedError` for clean shutdown exit, and reads optional `PORTAL_API_KEY` from `.env`.
- **Exact ABI/IDL validation & proxy resolution** — `custom` templates validate event/instruction names and argument types against fetched ABIs/IDLs (exiting with code `1` on mismatch), resolve EVM proxy implementation ABIs into `abi/<address>.json`, and run `@subsquid/evm-typegen@^4`.
- **`eventMetadata` / `instructionMetadata` helpers** — replace the pre-1.0 `enrichEvents` helper in `custom` templates; each decoded event/instruction field is written to its own column.
- **A pipe `id`** for cursor isolation — random unless `pipeId` is set; saved in `pipes.config.json`.
- **ClickHouse defaults:** `CollapsingMergeTree(sign)` (`sign Int8 DEFAULT 1` + `INDEX _sqd_rollback_idx block_number TYPE minmax GRANULARITY 1`), `timestamp DateTime` storing **Unix seconds** (`getTime() / 1000`), `input_format_skip_unknown_fields: 0` on the client (missing columns fail inserts loudly), and `onRollback` calling `store.removeRowsAfter(safeCursor, { tables: [...] })` ([SDK_FEATURES.md](SDK_FEATURES.md#clickhouse)).
- **PostgreSQL / Drizzle defaults:** `drizzle.config.ts` sets `tablesFilter: ['!sync', '!*__snapshots']` so Drizzle never touches Pipes' internal state or snapshot tables. Use `db:generate` and `db:migrate` (never `db:push`); a `db:drop` script is also included.
- **A `migrations/` directory** and an **`AGENTS.md`** at the project root.
- **`Dockerfile` and `docker-compose.yml`:** `Dockerfile` runs `exec node dist/index.js` (so `SIGTERM` triggers graceful shutdown), copies `pnpm-workspace.yaml`, installs production dependencies only, and applies only committed `migrations/`. `docker-compose.yml` defines the database (`clickhouse/clickhouse-server:26.8` or `postgres:18`) and the indexer service named **`pipe`** (`restart: on-failure:5`, `stop_grace_period: 40s`, `127.0.0.1` port bindings, named volumes). Default database name is `pipes` — note the indexer reads `CLICKHOUSE_DATABASE` while the ClickHouse server container reads `CLICKHOUSE_DB`.
- **`package.json`** pins `"@subsquid/pipes": "1.0.0"`, `zod ^4`, and on EVM projects exact `@subsquid/evm-abi` `0.3.1` and `@subsquid/evm-codec` `0.3.0`.
- **`pnpm-workspace.yaml`** (pnpm projects) has no `packages` field and requires **`pnpm >= 10.5`**; it lists native build-script packages under `onlyBuiltDependencies` / `allowBuilds`.

## EVM Templates

### erc20Transfers — ERC20 Transfer events

```json
{
  "templateId": "erc20Transfers",
  "params": {
    "deployments": [
      {"address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "range": {"from": "21000000"}}
    ]
  }
}
```

Each deployment carries its own `range` (`{"from": "...", "to": "..."?}`; `range` defaults to `{"from": "latest"}` if omitted). The old alpha shape `{"contractAddresses": [...], "range": {...}}` is **rejected** by the strict schema.

### uniswapV3Swaps — Uniswap V3 swaps via factory pattern

```json
{
  "templateId": "uniswapV3Swaps",
  "params": {
    "factoryAddress": "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    "range": {"from": "12,369,621"}
  }
}
```

Set `range.from` to the **factory deployment block** (e.g. `"12,369,621"` for Ethereum Uniswap V3), never `"latest"` — starting late misses pools created earlier (the SDK also logs a warning on `'latest'`). CLI 1.0.0 stores the factory SQLite database in `./data/` (mounted as a persistent volume in Docker) and includes `sender` and `recipient` columns on the ClickHouse swaps table.

### custom — Custom contract events

**Requires full ABI event objects, NOT just event names.**

```json
{
  "templateId": "custom",
  "params": {
    "contracts": [{
      "contractName": "WETH",
      "contractEvents": [
        {
          "name": "Deposit",
          "type": "event",
          "inputs": [
            {"name": "dst", "type": "address", "indexed": true},
            {"name": "wad", "type": "uint256"}
          ]
        }
      ],
      "deployments": [
        {"address": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "range": {"from": "21000000"}}
      ]
    }]
  }
}
```

The shape is **contract-first**: a contract is an ABI-level identity (`contractName` + `contractEvents`) with one or more `deployments`, each a concrete `{address, range}`. The first deployment is the reference address — its ABI drives typegen. The old alpha shape with `contractAddress`/`range` directly on the contract is **rejected** by the strict schema.

**Common mistake:** `"contractEvents": ["Deposit", "Withdrawal"]` (just names) fails validation. Each event needs full `{name, type, inputs}` with `indexed: true` for indexed params, and CLI 1.0.0 checks every event name and argument type against the fetched ABI.

**ABI & typegen in CLI 1.0.0:** CLI 1.0.0 resolves proxy implementation ABIs into `abi/<address>.json` and runs `@subsquid/evm-typegen@^4`, generating `src/contracts/0x<address>.ts` cleanly out of the box. If proxy lookup fails (unverified/custom proxy) or you are maintaining an older beta.3 project whose `src/contracts/` was generated with typegen 5, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#error-pattern-1-abi-version-mismatch) and [ABI_GUIDE.md](ABI_GUIDE.md).

### Template Parameter Mapping

| templateId | Required params | Description |
|------------|----------------|-------------|
| `custom` | `contracts[]` with `{contractName, contractEvents, deployments: [{address, range}]}` | Custom contract events/instructions with full ABI/IDL |
| `erc20Transfers` | `deployments: [{address, range}]` | ERC20 Transfer events |
| `uniswapV3Swaps` | `factoryAddress`, `range` (factory deployment block) | Uniswap V3 swaps via factory pattern |
| `tokenBalances` (svm) | `range` (optional, defaults to `"372,195,730"`) | SPL token balance changes (`Decimal(38, 18)` + `CollapsingMergeTree(sign)` on ClickHouse; `numeric()` on Postgres; keyed on `(block_number, transaction_index, account)`) |

## Solana (SVM) Templates

### custom — Custom program instructions

**Note:** SVM `custom` requires the same contract-first `contracts[]` shape as EVM custom — `{contractName, contractEvents, deployments: [{address, range}]}` (programs to track: IDL-level identity plus its deployments) — and runs `squid-solana-typegen` in its `postSetup`. The generated `src/index.ts` builds one `solanaInstructionDecoder` per deployment and range, bound to the typegen module: `program: { ...myProgram, programId: '<configured address>' }`. A missing/malformed `contracts` array fails generic zod validation, not an SVM-specific breakage: supply a valid `contracts[]` array and it scaffolds.

### Anchor vs Non-Anchor: Determine First

Before writing any Solana indexer, determine the program type — it dictates the entire approach:

|  | Anchor | Non-Anchor |
|---|---|---|
| Discriminator | `d8` (8 bytes, from `sha256("global:<name>")`) | `d1` (1 byte, Borsh enum index) |
| Typegen | Yes — `@subsquid/solana-typegen` | No — manual Borsh decoding |
| IDL available | On-chain or GitHub (`target/idl/*.json`) | No IDL — read Rust source |
| Decoding | `instructions.swap.decode(ins)` → typed `{ accounts, data }` | Manual: read bytes from base58-decoded data |
| Examples | Jito Tip Distribution, Jupiter Lend, Orca Whirlpool | SPL Token, SPL Stake Pool, System Program |

**Detection:** Query Portal for the program's instructions and check `d8` values. 8-byte hex (`0x3ec6d6c1d59f6cd2`) = Anchor. Single meaningful byte in `d1` = non-Anchor.

### Anchor Programs: Use Typegen

```bash
npm install @subsquid/solana-typegen

# Method 1: Local IDL JSON
npx squid-solana-typegen src/abi whirlpool.json

# Method 2: Fetch IDL from on-chain
npx squid-solana-typegen src/abi whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc#whirlpool

# Method 3: Glob pattern
npx squid-solana-typegen src/abi ./idl/*
```

Generated module exports:
- `programId` — public key constant
- `instructions.<name>.d8` — 8-byte discriminator
- `instructions.<name>.decode(ins)` — typed decoder → `{ accounts, data }`
- `instructions.<name>.accountSelection(mapping)` — account-position filter helper

**Usage with `solanaInstructionDecoder`** (the default for a typegen module). Pass the module as `program`. The decoder reads the address from `program.programId`, builds the request (committed instructions, inner instructions, the transaction and its token balances) and returns typed records per key:
```typescript
import * as whirlpool from './abi/whirlpool/index.js'
import { solanaInstructionDecoder, solanaPortalStream } from '@subsquid/pipes/solana'

const stream = solanaPortalStream({
  id: 'whirlpool-swaps',
  portal: 'https://portal.sqd.dev/datasets/solana-mainnet',
  outputs: solanaInstructionDecoder({
    range: { from: 280000000 },
    program: whirlpool,
    instructions: {
      swap: whirlpool.instructions.swap,
      swapV2: whirlpool.instructions.swapV2,
    },
  }),
})
// each record: { instruction: { accounts, data }, programId, block, timestamp,
//                transaction, innerInstructions, rawInstruction, tokenBalances }
```

Rules the decoder enforces at construction (E0003, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#e0003-solana-instruction-decoder-configuration)):
- Every entry in `instructions` comes from `program.instructions`. An Anchor discriminator is derived from the instruction name alone, so a `swap` taken from another program would decode this program's data under its key.
- One decoder per program. Several programs go in separate `outputs` keys.
- Another deployment of the same program replaces the address: `program: { ...whirlpool, programId: '<other address>' }`.
- All discriminators in one decoder share one width (`d1`, `d2`, `d4` or `d8`). Split a program with mixed widths into one decoder per width.

`solanaInstructionDecoder({ programId, instructions })` without `program` is deprecated (beta.9). It still runs, skips the membership check, and logs a warning when `programId` lists several addresses.

**Usage with SolanaQueryBuilder** (when you need account filters or a custom field selection; `programId` here is the raw Portal request field, not the decoder option):
```typescript
import * as whirlpool from './abi/whirlpool'
import { solanaPortalStream, solanaQuery } from '@subsquid/pipes/solana'

const query = solanaQuery()
  .addFields({
    block: { number: true, timestamp: true },
    transaction: { signatures: true },
    instruction: { programId: true, accounts: true, data: true },
  })
  .addInstructionRequest({
    range: { from: 280000000 },
    request: {
      programId: [whirlpool.programId],
      d8: [whirlpool.instructions.swap.d8],
      ...whirlpool.instructions.swap.accountSelection({
        whirlpool: ['7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm']
      }),
      transaction: true,
    },
  })
```

**Decoding in the query output:**
```typescript
const output = query.build().pipe((blocks) => {
  const swaps = []
  for (const block of blocks) {
    for (const ins of block.instructions ?? []) {
      if (ins.programId === whirlpool.programId && ins.d8 === whirlpool.instructions.swap.d8) {
        const decoded = whirlpool.instructions.swap.decode(ins)
        swaps.push({
          slot: block.header.number,
          timestamp: new Date(block.header.timestamp * 1000).toISOString(),
          ...decoded.data,
        })
      }
    }
  }
  return { swaps }
})
```

**Where to find IDLs:**
1. **On-chain** — `npx squid-solana-typegen src/abi <programId>#<name>` queries the chain
2. **GitHub** — most protocols publish `target/idl/*.json`
3. **Anchor IDL registries** — stored at a PDA derived from program ID
4. **Protocol docs** — some link IDLs directly

**When on-chain IDL is missing:** Some Anchor programs don't store IDLs on-chain. `programId#name` fails with `Failed to fetch IDL`. Download from the protocol's GitHub repo and pass local files.

### Non-Anchor Programs: Manual d1 Decoding

**Typegen does NOT work for non-Anchor programs** (SPL Token, SPL Stake Pool, System Program, etc.).

**Step 1: Discover d1 discriminators from Portal:**
```bash
curl -s 'https://portal.sqd.dev/datasets/solana-mainnet/stream' \
  -H 'content-type: application/json' \
  -H 'accept: application/x-ndjson' \
  -d '{"type":"solana","fromBlock":400000000,"toBlock":400010000,
       "instructions":[{"programId":["SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy"]}],
       "fields":{"instruction":{"programId":true,"d1":true}}}' \
  | python3 -c "import sys,json; counts={}
for l in sys.stdin:
  for i in json.loads(l).get('instructions',[]):
    d=i.get('d1','?'); counts[d]=counts.get(d,0)+1
for k,v in sorted(counts.items(),key=lambda x:-x[1]): print(f'{k}: {v}')"
```

**Step 2: Map d1 values to instruction names from the Rust source:**
```typescript
const INSTRUCTIONS: Record<string, string> = {
  '0x09': 'DepositStake',
  '0x0a': 'WithdrawStake',
  '0x0e': 'DepositSol',
  '0x10': 'WithdrawSol',
}
```

**Step 3: Filter by d1 in SolanaQueryBuilder:**
```typescript
.addInstructionRequest({
  range: { from: FROM_SLOT },
  request: {
    programId: [SPL_STAKE_POOL],
    d1: Object.keys(INSTRUCTIONS),
    isCommitted: true,
    transaction: true,
  },
})
```

**Step 4: Decode manually in a `query.build().pipe(...)` transform:**
```typescript
const data = base58Decode(ins.data)
const d1Hex = '0x' + data[0].toString(16).padStart(2, '0')
const instrName = INSTRUCTIONS[d1Hex]

// Read u64 LE amount after d1 byte (if present)
let amount = 0n
if (data.length >= 9) {
  for (let i = 0; i < 8; i++) amount |= BigInt(data[1 + i]) << BigInt(i * 8)
}

const pool = ins.accounts?.[0] ?? ''
```

**Volume warning:** Many non-Anchor programs (especially SPL Stake Pool) have very low on-chain instruction volume. Check volume with Portal BEFORE building.

### CPI (Cross-Program Invocation) — CRITICAL for DeFi

Many Solana DeFi protocols use layered architecture where user-facing programs call core programs via CPI. Example: Jupiter Lend's Lending/Vaults call the Liquidity program's `operate` via CPI.

**Symptom:** Indexer returns zero data but Portal shows instructions exist → instructions are CPI (inner instructions).

**Fix:** Add `innerInstructions: true` to `addInstructionRequest()`:
```typescript
.addInstructionRequest({
  range: { from: FROM_SLOT },
  request: {
    programId: [myProgram.programId],
    d8: [myProgram.instructions.operate.d8],
    isCommitted: true,
    transaction: true,
    innerInstructions: true,
  },
})
```

**Detect:** Query Portal for the program's instructions and check `instructionAddress`. All entries with `len > 1` = all CPI. Without this flag, the indexer silently captures zero data.

## Tron (No CLI Template)

The Pipes SDK supports Tron natively via `@subsquid/pipes/tron`, but the CLI cannot scaffold Tron projects. Set it up manually (package.json, tsconfig, src/index.ts, sink config) and install `npm i '@subsquid/pipes@1.0.0'`. Official walkthrough: [Tron quickstart](https://docs.sqd.dev/en/sdk/pipes-sdk/tron/quickstart).

```typescript
import { tronPortalStream, tronQuery } from '@subsquid/pipes/tron'

const stream = tronPortalStream({
  id: 'tron-usdt-transfers',
  portal: 'https://portal.sqd.dev/datasets/tron-mainnet',
  outputs: tronQuery()
    .addFields({
      block: { number: true, hash: true, timestamp: true },
      transaction: { transactionIndex: true, hash: true, energyUsageTotal: true, result: true },
      log: { transactionIndex: true, logIndex: true, address: true, topics: true, data: true },
    })
    .addTriggerSmartContractTransactionRequest({
      request: {
        contract: ['41a614f803b6fd780986a42c78ec9c7f77e6ded13c'],  // USDT — bare hex, no 0x
        sighash: ['a9059cbb'],                                     // transfer(address,uint256)
        logs: true,
      },
      range: { from: 84_000_000 },
    }),
})
```

Request methods: `addTransactionRequest` (by Tron contract `type`), `addTransferTransactionRequest` (native TRX), `addTransferAssetTransactionRequest` (TRC-10), `addTriggerSmartContractTransactionRequest` (contract calls), `addLogRequest`, `addInternalTransactionRequest`, `includeAllBlocks`.

**Critical Tron facts:**
- All hex is **bare** (no `0x` prefix); transaction-level addresses are 21-byte `41…` hex (not base58 `T…`), while **log addresses use the 20-byte EVM-style form without `41`**
- Timestamps are Unix **milliseconds**
- Amounts arrive as decimal strings surfaced as `bigint`; TRX values in SUN (1 TRX = 1e6 SUN)
- Log topics are 32-byte padded — Tron address = `'41' + topic.slice(-40)`
- No decoder/typegen layer yet: decode log topics/data manually (TVM event hashing matches EVM keccak256, so ERC-20-style topic0 values apply)

Full example: `docs/examples/tron/01.trc20-transfers.example.ts` in the [pipes-sdk repo](https://github.com/subsquid/pipes-sdk).

## Bitcoin (No CLI Template)

The Pipes SDK supports Bitcoin natively via `@subsquid/pipes/bitcoin`, but the CLI cannot scaffold Bitcoin projects. Set it up manually and install `npm i '@subsquid/pipes@1.0.0'`. Official walkthrough: [Bitcoin quickstart](https://docs.sqd.dev/en/sdk/pipes-sdk/bitcoin/quickstart).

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
      range: { from: 900_000 },
    }),
})
```

Request methods: `addTransactionRequest` (`{inputs, outputs}` relation flags), `addInputRequest` (by `type`/`prevoutScriptPubKeyAddress`/`prevoutScriptPubKeyType`), `addOutputRequest` (by `scriptPubKeyAddress`/`scriptPubKeyType`), `includeAllBlocks`.

**Critical Bitcoin facts:**
- Values are **BTC floats** (Bitcoin Core convention), not satoshis — multiply by 1e8 for sats
- `scriptPubKeyType` gives the standard script classification (`pubkeyhash`, `witness_v0_keyhash`, `witness_v1_taproot`, `nulldata`, …)
- Coinbase inputs carry a `coinbase` hex field and no `txid`/`vout`/prevout data
- Testing helper: `mockBitcoinRpc` from `@subsquid/pipes/testing/bitcoin`

Full example: `docs/examples/bitcoin/01.utxo-decoder.example.ts` in the [pipes-sdk repo](https://github.com/subsquid/pipes-sdk).

## Hyperliquid Fills (No CLI Template)

The Pipes SDK supports Hyperliquid fills natively via `@subsquid/pipes/hyperliquid`, but there is **no CLI template yet**. Scaffold manually and install `npm i '@subsquid/pipes@1.0.0'`. See [HYPERLIQUID_GUIDE.md](HYPERLIQUID_GUIDE.md) for the complete walkthrough, or the official [Hyperliquid quickstart](https://docs.sqd.dev/en/sdk/pipes-sdk/hyperliquid/quickstart).

Quick pattern:
```typescript
import { hyperliquidFillsPortalStream, hyperliquidFillsQuery } from '@subsquid/pipes/hyperliquid'

const query = hyperliquidFillsQuery()
  .addRange({ from: 920000000 })
  .addFields({
    block: { number: true, timestamp: true },
    fill: { fillIndex: true, user: true, coin: true, px: true, sz: true, side: true, dir: true,
            closedPnl: true, fee: true, feeToken: true, crossed: true, startPosition: true },
  })
  .addFillRequest({ range: { from: 920000000 }, request: { coin: ['BTC', 'ETH', 'SOL'] } })

await hyperliquidFillsPortalStream({
  id: 'hl-perps-fills',
  portal: {
    url: 'https://portal.sqd.dev/datasets/hyperliquid-fills',
    finalized: true,
  },
  outputs: query,
})
```

**Critical:** `.addFillRequest()` requires a `range`; omitting it crashes. Dataset starts at block **750,000,000**. For a durable target, keep `finalized: true`, persist `fillIndex`, and identify a row by `(block.number, fillIndex)`.

## Supported Targets

CLI-scaffolded targets:
- **ClickHouse** — high-performance analytics (recommended)
- **PostgreSQL** — relational with Drizzle ORM

(The alpha CLI's `memory` sink option no longer exists in the beta schema.)

SDK-only targets (wire manually with `.pipeTo(...)` — see [SDK_FEATURES.md](SDK_FEATURES.md#target-configuration)):
- **BigQuery** — `@subsquid/pipes/targets/bigquery`, auto-created partitioned tables, fork-safe DELETEs — full setup in [BIGQUERY_TARGET.md](BIGQUERY_TARGET.md)
- **Parquet** — `@subsquid/pipes/targets/parquet`, finalized-only rotating files for DuckDB/Spark/Athena
- **Google Pub/Sub:** `@subsquid/pipes/targets/pubsub`, BigQuery CDC rows with fork compensation; see [SDK_FEATURES.md](SDK_FEATURES.md#google-pubsub-beta2)
