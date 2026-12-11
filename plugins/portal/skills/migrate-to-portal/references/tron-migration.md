# Tron migration steps

The Tron branch of `../SKILL.md`: `@subsquid/tron-processor` `1.x` replaces the v2 gateway with `.setPortal()` and keeps data requests, field selection, the data model, handlers and database unchanged. Upstream guide: <https://docs.sqd.dev/en/sdk/squid-sdk/tron/guides/migration/gateway-to-portal>.

The Tron HTTP API endpoint keeps its role: it serves blocks above the Portal's finalized head so a real-time squid stays real-time.

## Step 1 — Upgrade the processor

```bash
npm install @subsquid/tron-processor@^1
```

Version 1 removes `.setGateway()` and the `GatewaySettings` type.

## Step 2 — Replace the gateway with Portal

```diff
 const processor = new TronBatchProcessor()
-  .setGateway('https://v2.archive.subsquid.io/network/tron-mainnet')
+  .setPortal('https://portal.sqd.dev/datasets/tron-mainnet')
   .setHttpApi({
     url: assertNotNull(process.env.TRON_HTTP_API),
     strideConcurrency: 1,
     strideSize: 1,
   })
```

- **Passing settings (`requestTimeout`, API key):** `.setPortal()` accepts a URL or `PortalSettings`. `PortalSettings` has no `apiKey` field and no longer reads `SQD_API_KEY`, so drop both. For a dedicated Portal that expects a key, pass `headers: { 'x-api-key': key }` on `PortalSettings` (with the user supplying the key).
- **Finalized-only squids (no `.setHttpApi()`):** leave `.setHttpApi()` omitted; the processor follows Portal's finalized head.

## Step 3 — Check your HTTP API endpoint

Although request load on the HTTP API drops sharply (it only serves blocks above Portal's head):

- Keyless public Tron endpoints heavily rate-limit or reject requests with `403`/`429`. Use a private endpoint in production.
- **Internal transactions** above Portal's head come from the HTTP API. Many public nodes do not record internal transactions and return none — if your squid indexes internal transactions, confirm your node records them.

## Step 4 — Smoke-test and deploy

Build and run locally:

```bash
npm run build
node -r dotenv/config lib/main.js
```

The processor logs `using archive data source` while reading from Portal, then `using chain RPC data source` once it reaches Portal's head and switches to the HTTP API. **No re-sync is needed:** deploy over the existing database.

## Common errors

| Symptom | Cause | Fix |
|---|---|---|
| `Property 'setGateway' does not exist on type 'TronBatchProcessor'` | v1 replaced `.setGateway()` with `.setPortal()` | Switch to `.setPortal('https://portal.sqd.dev/datasets/tron-mainnet')` |
| `Module '"@subsquid/tron-processor"' has no exported member 'GatewaySettings'` | Removed in v1 | Use `PortalSettings` |
| `'apiKey' does not exist in type 'PortalSettings'` | `PortalSettings` has no `apiKey` field | Remove `apiKey`; for a dedicated Portal pass `headers: { 'x-api-key': ... }` |
| `No data source was specified` | Neither Portal nor HTTP API is set | Add `.setPortal()` and/or `.setHttpApi()` |
| HTTP 403 or 429 from HTTP API | Public Tron endpoint refuses or rate-limits keyless traffic | Switch to a private Tron HTTP API endpoint |

Reference template: <https://github.com/subsquid-labs/tron-example>
