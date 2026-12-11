# Substrate migration steps

The Substrate branch of `../SKILL.md`: `@subsquid/substrate-processor` `9.x` replaces the v2 gateway with `.setPortal()` and keeps the rest of the processor API, handlers, types and database unchanged. Upstream guide: <https://docs.sqd.dev/en/sdk/squid-sdk/substrate/guides/migration/gateway-to-portal>.

The chain RPC endpoint keeps its role: `SubstrateBatchProcessor` still requires an archive RPC for runtime metadata and uses it to serve blocks above the Portal's finalized head.

## Step 1 — Upgrade the processor

```bash
npm install @subsquid/substrate-processor@^9
```

Version 9 removes `.setGateway()`, `.setArchive()`, `.setDataSource()`, and the `GatewaySettings`, `ArchiveSettings` and `DataSource` types.

## Step 2 — Replace the gateway with Portal

Check that your network has a Portal dataset (`curl -sI https://portal.sqd.dev/datasets/<slug>/metadata` answers `200`; Substrate datasets are finalized-history only).

```diff
 export const processor = new SubstrateBatchProcessor()
-  .setGateway('https://v2.archive.subsquid.io/network/kusama')
+  .setPortal('https://portal.sqd.dev/datasets/kusama')
   .setRpcEndpoint({
     url: assertNotNull(process.env.RPC_KUSAMA_HTTP),
     rateLimit: 10,
   })
```

- **Migrating from `.setDataSource({ archive, chain })`:** split it into `.setPortal('https://portal.sqd.dev/datasets/<slug>')` and `.setRpcEndpoint(chain)`.
- **Passing settings (`requestTimeout`, API key):** `.setPortal()` takes a URL or `PortalSettings`. `PortalSettings` has no `apiKey` field and no longer reads `SQD_API_KEY`, so remove both. For a dedicated Portal that expects a key, pass `headers: { 'x-api-key': key }` on `PortalSettings` (with the user supplying the key).
- **Finalized-only squids (`.setRpcDataIngestionSettings({ disabled: true })` or `.useArchiveOnly()`):** keep that setting as-is; `.setRpcEndpoint()` is still required for runtime metadata.

### Networks without a Portal dataset

Drop `.setGateway()` (and `.setArchive()` / `.setDataSource()`) and keep `.setRpcEndpoint()` to index directly from chain RPC. If the squid disabled RPC ingestion (`.setRpcDataIngestionSettings({ disabled: true })` or `.useArchiveOnly()`), remove that call too — otherwise startup fails with `Portal is required when RPC data ingestion is disabled`.

## Step 3 — Check behaviour differences

- **Unfiltered typed requests:** in v9, `addEvmLog({})`, `addEthereumTransaction({})`, and `addContractsContractEmitted({})` without filters match **only** `EVM.Log` events, `Ethereum.transact` calls, and `Contracts.ContractEmitted` events on both Portal and RPC. In v8, RPC ingestion matched every event or call. If your handler relied on extra items, request them explicitly with `addEvent()` or `addCall()`.
- **Gear `MessageQueued` with `programId`:** `addGearMessageQueued({ programId })` downloads all `Gear.MessageQueued` events in matching blocks from Portal and filters by `programId` client-side.
- **Field selection:** stays unchanged; the processor selects the fields it needs internally.

## Step 4 — Remove v2 from typegen metadata

Check `typegen.json` (or your `squid-substrate-typegen` config) for `specVersions` pointing at `https://v2.archive.subsquid.io/metadata/<network>`. Generate a local spec-versions JSONL file from your chain RPC with `@subsquid/substrate-metadata-explorer` and point `specVersions` at that file so development-time typegen no longer depends on the v2 host.

## Step 5 — Smoke-test and deploy

Build and run locally:

```bash
npm run build
node -r dotenv/config lib/main.js
```

The processor logs `using archive data source` while reading from Portal, then `using chain RPC data source` once it reaches Portal's head. **No re-sync is needed:** deploy over the existing database.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `Property 'setGateway' does not exist on type 'SubstrateBatchProcessor'` (or `setArchive` / `setDataSource`) | v9 replaced gateway calls with `.setPortal()` | Switch to `.setPortal()` (and `.setRpcEndpoint()` if splitting `setDataSource`) |
| `Module '"@subsquid/substrate-processor"' has no exported member 'GatewaySettings'` | Removed in v9 | Use `PortalSettings` |
| `'apiKey' does not exist in type 'PortalSettings'` | `PortalSettings` has no `apiKey` field | Remove `apiKey`; for a dedicated Portal pass `headers: { 'x-api-key': ... }` |
| `Chain RPC endpoint is always required. Use .setRpcEndpoint() to specify it.` | RPC is required for runtime metadata | Keep `.setRpcEndpoint()` |
| `Portal is required when RPC data ingestion is disabled` | RPC ingestion disabled with no Portal set | Add `.setPortal()` or re-enable RPC ingestion |
| HTTP 404 from `portal.sqd.dev` | Network has no Portal dataset | Drop `.setPortal()` and index from `.setRpcEndpoint()` alone |

Reference template: <https://github.com/subsquid-labs/squid-substrate-template>
