---
name: migrate-to-portal
description: Migrate a Squid SDK indexer (EVM, Solana, Substrate, or Tron) from the retiring v2 archive gateway to SQD Portal. Use when a squid still calls setGateway, setArchive, setDataSource, lookupArchive or v2.archive.subsquid.io (hard shutdown January 10, 2027), when a self-hosted squid gets 401 from the v2 gateway, or when TypeScript breaks on EvmBatchProcessor, evmLog, SolanaRpcClient, SubstrateBatchProcessor, TronBatchProcessor, block.height or block.header.slot after a @subsquid/* upgrade.
license: Apache-2.0
metadata:
  author: subsquid
  version: "1.2.5"
  category: documentation
---

# Migrate a Squid to Portal

Moves an existing Squid SDK indexer from the v2 archive gateway onto SQD Portal. EVM and Solana switch to `@subsquid/*-stream` + `run()` with explicit field selection; Substrate (`@subsquid/substrate-processor@^9`) and Tron (`@subsquid/tron-processor@^1`) replace `.setGateway()` with `.setPortal()` in place. Each chain's steps live in its own reference. Upstream announcement: <https://docs.sqd.dev/announcements/v2-gateway-retirement>.

**Hard shutdown: January 10, 2027 at 12:00 UTC.** All remaining `v2.archive.subsquid.io` gateways shut down permanently on that date — affecting **both SQD Cloud and self-hosted squids, even with a gateway API key**. A squid that looks healthy today because it follows live blocks over RPC can still fail on its next restart or catch-up if any v2 URL remains in code, deployed config, environment variables, scheduled backfills, or Substrate `specVersions` metadata URLs.

## 1. Pre-flight

1. **Identify the chain and audit all v2 references.**
   ```bash
   grep -RE --exclude-dir=node_modules --exclude-dir=lib --exclude-dir=.git \
     "@subsquid/(evm-processor|solana-stream|substrate-processor|tron-processor|archive-registry)|v2\.archive\.subsquid\.io|setGateway|setArchive|setDataSource|lookupArchive" \
     --include="*.ts" --include="*.js" --include="*.sh" --include="*.json" --include="*.yaml" --include="*.yml" --include=".env*" .
   ```
   - `@subsquid/evm-processor` → EVM branch
   - `@subsquid/solana-stream@^0.x` → Solana branch
   - `@subsquid/substrate-processor@^8` (or earlier) → Substrate branch
   - `@subsquid/tron-processor@^0.x` → Tron branch

   Also check deployed env vars, scheduled backfill scripts, and Substrate `typegen.json` `specVersions` URLs (`https://v2.archive.subsquid.io/metadata/<network>`).

2. **Confirm the dataset is served and staying.** First look the chain up in the retirement notices at <https://docs.sqd.dev/announcements> and <https://docs.sqd.dev/changelog>; a dataset can answer `200` today with an end date already announced. Then map the old `https://v2.archive.subsquid.io/network/<slug>` to Portal:
   ```bash
   curl -s -w '\n%{http_code}\n' https://portal.sqd.dev/datasets/<slug>/metadata
   # {"dataset":"ethereum-mainnet","aliases":[],"real_time":true,"start_block":0}
   # 200
   ```
   `200` means Portal serves it; read `real_time` from the body. `404` means the slug was renamed or retired: search <https://portal.sqd.dev/datasets>. Retired so far: 67 low-usage datasets (2026-08-20), Moonbeam, Moonriver, Polygon zkEVM and Taiko (2026-09-22), Blast and Abstract (2026-10-20), Gravity Alpha and Enjin (2026-11-04). A retired dataset has no Portal target, so the squid moves to an RPC-only source or a private Portal instead; tell the user before changing code, and tell them the end date of a dataset that has one. Note `real_time` too: a `false` dataset does not follow the chain head (on 2026-12-11, 72 of the 106 public datasets, including all Substrate datasets, some days behind), which decides whether an RPC fallback/endpoint stays wired alongside Portal.

3. **Inventory direct RPC calls in the batch handler (EVM/Solana).** `new abi.Contract(ctx, header, address)` or `Multicall(...)` means the migration includes the RPC-client step.

4. **Decide real-time or finalized-only.** A v2 source with `.setRpcEndpoint()` (EVM/Substrate), `.setHttpApi()` (Tron), or `.setRpc()` (Solana) next to `.setGateway()` was real-time. A gateway-only source (or Substrate with `disabled: true` / `useArchiveOnly()`) processed finalized data only.

5. **Check for Portal-beta code (EVM).** An EVM squid that already calls `.setPortal(...)` next to `.setRpcEndpoint()` migrates the same way: that `.setPortal` call is removed with the rest of the old processor setup.

6. **Work on a branch,** with Node.js 22 or later.

Done when you can state the chain, the Portal slug that answered and has no announced retirement (or the end date the user accepted) with its `real_time` value, real-time or finalized-only, whether the handler reads from RPC, and any non-code v2 references (env vars, backfills, `specVersions`).

## 2. Run the chain's steps

| Chain | Steps | Worked diff / Template |
|---|---|---|
| EVM | `references/evm-migration.md` | `references/evm-example-diff.md` |
| Solana | `references/solana-migration.md` | `references/solana-example-diff.md` |
| Substrate | `references/substrate-migration.md` | [`squid-substrate-template`](https://github.com/subsquid-labs/squid-substrate-template) |
| Tron | `references/tron-migration.md` | [`tron-example`](https://github.com/subsquid-labs/tron-example) |

**Temporary bridge only (`references/v2-auth.md`):** adding a gateway API key only unblocks self-hosted EVM v2 `401` errors until the **January 10, 2027 12:00 UTC** hard shutdown — after that date every v2 gateway stops responding even with a key. Always migrate to Portal unless the user explicitly asks for that short-term bridge first.

Done when every step in the chain's reference is applied to the project.

## 3. Set hot-block support on the store (EVM and Solana)

Substrate (`substrate-processor@^9`) and Tron (`tron-processor@^1`) keep their existing database configuration — skip to Step 4. For EVM (`@subsquid/evm-stream`) and Solana (`@subsquid/solana-stream`):

| The v2 source was | Store | Portal endpoint the data source reads |
|---|---|---|
| Real-time (gateway plus RPC) | `new TypeormDatabase()`; `supportHotBlocks: true` is the default | `/stream` |
| Finalized-only (gateway alone) | `new TypeormDatabase({ supportHotBlocks: false })` | `/finalized-stream` |

Hot-block support lets the store roll back forked blocks once the indexer reaches the chain head. Finalized-only suits append-only destinations. Other store backends take the same option.

## 4. Verify

1. No v2 code, config, env var, backfill script, or metadata URL is left:
   ```bash
   # All chains (must print no non-comment lines):
   grep -RnE --exclude-dir=node_modules --exclude-dir=lib --exclude-dir=.git \
     "v2\.archive\.subsquid\.io|setGateway|setArchive|setDataSource|lookupArchive|SolanaRpcClient|@subsquid/(evm-processor|archive-registry)" \
     --include="*.ts" --include="*.js" --include="*.sh" --include="*.json" --include="*.yaml" --include="*.yml" --include=".env*" .
   # EVM squids only (should also drop setRpcEndpoint and setFinalityConfirmation):
   grep -RnE "setRpcEndpoint|setFinalityConfirmation" src
   ```
   (Substrate squids keep `.setRpcEndpoint()` for runtime metadata and live blocks; Tron squids keep `.setHttpApi()`.) Also verify deployed SQD Cloud secrets/env vars and external scheduled backfill jobs carry no `v2.archive.subsquid.io` URL.
2. `npx tsc --noEmit` exits `0`. Look up remaining errors in `references/common-errors.md` (or the chain's reference).
3. A local run processes blocks: build and start the squid (`npm run build`, `npx squid-typeorm-migration apply`, `node --require=dotenv/config lib/main.js`), and watch progress past the configured start block while rows land in the store. Before switching production, back up your checkpoint and spot-check block hashes and records over a short already-indexed range, then restart and confirm it catches up without calling v2.

Done when all three hold and deployed Cloud secrets / environment variables have been checked for v2 URLs.

## 5. Deploy on the existing database

**EVM, Substrate, and Tron squids keep their existing database with no re-sync required.**
- **Substrate & Tron:** the database schema and processor state are unchanged — deploy the upgraded processor directly over the existing database.
- **EVM:** `EvmBatchProcessor` and `run()` from `@subsquid/batch-processor` share `squid_processor.status` / `squid_processor.hot_block` and `@subsquid/evm-objects` produces the same entity IDs (`log.id`, `transaction.id`, ...). On start it logs `last processed block was N`, resumes at `N + 1`, and Portal verifies the hash of `N`. Continuing requires:
  - the same database, `stateSchema`, and `supportHotBlocks` value;
  - `@subsquid/batch-processor` `1.1.1` or later when keeping hot blocks (`1.1.0` and earlier can exit with `Unable to process fork` on orphaned hot blocks);
  - no schema or handler change needing a re-sync on its own;
  - checking two pre-existing traps: squids synced with `evm-processor < 1.9.0` stored IDs as `<height>-<index>-<hash>` (new rows use `<height>-<hash>-<index>`), and larger Portal batches can expose handlers that register factory children only after the batch loop.
- **Solana:** a database that stored block heights in its status row needs the [re-sync workaround](https://docs.sqd.dev/en/sdk/squid-sdk/solana/guides/migration/solana-resync-workaround) before continuing on slots (allow time to resync).

Deploy accordingly:
- On [SQD Cloud](https://docs.sqd.dev/en/cloud/overview), [re-deploy](https://docs.sqd.dev/en/cloud/reference/cli/deploy) into the same slot without `--hard-reset` (or re-sync in a new slot and move the production tag with [zero-downtime updates](https://docs.sqd.dev/en/cloud/resources/slots-and-tags#zero-downtime-updates)).
- Done when the log shows the processor continuing past the last stored block without calling v2 and with no gap in rows.

## After the migration

- **Dedicated Portal with an API key.** Migrate to the public Portal first, then add `x-api-key` read from the environment: on `@subsquid/evm-stream` / `@subsquid/solana-stream`, pass `.setPortal({ url, http: { headers: { 'x-api-key': key }, retryAttempts: Infinity } })` (`http` replaces HTTP client settings as a whole); on `@subsquid/substrate-processor@^9` and `@subsquid/tron-processor@^1`, pass `.setPortal({ url, headers: { 'x-api-key': key } })`. The user supplies the key; don't ask for it, read it or write it into the project. Guides: [EVM](https://docs.sqd.dev/en/sdk/squid-sdk/evm/guides/migration/portal-api-key), [Solana](https://docs.sqd.dev/en/sdk/squid-sdk/solana/guides/migration/portal-api-key).
- **Portal with RPC failover.** `@subsquid/squid-sdk` (`0.9.x`, checked `0.9.1` on 2026-12-11 via `npm view @subsquid/squid-sdk version`) builds a fallback data source over Portal and RPC endpoints that fails over from a lost Portal in ~13 s (5 retries), retries RPC after 1 s and 3 s honoring `Retry-After`, waits `switchUpProbationMs` (3 min default) before switching back, and exposes `sqd_fallback_source_refusals`: [fallback reference](https://docs.sqd.dev/en/sdk/squid-sdk/evm/reference/evm-fallback).
- **portal** skill: query the same datasets directly. **squid-perf** skill: compare sync time between deployments.
