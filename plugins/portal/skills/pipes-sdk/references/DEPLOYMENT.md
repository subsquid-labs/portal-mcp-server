# Pipes: Deploy

The local examples use development credentials on loopback. For another database, the user configures credentials directly; see [CREDENTIALS.md](CREDENTIALS.md).

Deploy Subsquid Pipes indexers to ClickHouse, locally via Docker for development and testing, or to ClickHouse Cloud for production.

---

## Local Docker Deployment

For development and testing. Uses a local ClickHouse container.

### Quick Start

```bash
# Check for existing ClickHouse container
docker ps | grep clickhouse

# If none exists, create one:
docker run -d \
  --name clickhouse \
  -p 127.0.0.1:8123:8123 \
  -p 127.0.0.1:9000:9000 \
  -v clickhouse-data:/var/lib/clickhouse \
  -e CLICKHOUSE_PASSWORD=default \
  -e CLICKHOUSE_USER=default \
  clickhouse/clickhouse-server:26.8
```

> **CLI `1.0.0` Docker files:** Generated projects ship a production `Dockerfile` (`exec node dist/index.js` so `SIGTERM` triggers graceful shutdown, production dependencies only, committed `migrations/` only) and `docker-compose.yml` with the indexer service named **`pipe`** (`restart: on-failure:5`, `stop_grace_period: 40s`, `127.0.0.1` port bindings, named volumes, `clickhouse/clickhouse-server:26.8` or `postgres:18`). Note the env-var difference: the indexer reads **`CLICKHOUSE_DATABASE`**, while the ClickHouse server container reads **`CLICKHOUSE_DB`**.

### CORS Configuration (Required for Browser Dashboards)

If you are building a browser-based dashboard that queries ClickHouse directly via HTTP (port 8123), you **must** enable CORS headers. Without this, browsers will block all requests from your dashboard.

**Create a CORS config file:**
```bash
mkdir -p clickhouse-config

cat > clickhouse-config/cors.xml << 'EOF'
<clickhouse>
    <http_handlers>
        <rule>
            <methods>POST,GET,OPTIONS</methods>
            <headers>
                <header>
                    <name>Access-Control-Allow-Origin</name>
                    <value>*</value>
                </header>
                <header>
                    <name>Access-Control-Allow-Headers</name>
                    <value>origin, x-requested-with, x-clickhouse-format, x-clickhouse-user, x-clickhouse-key, content-type, authorization</value>
                </header>
                <header>
                    <name>Access-Control-Allow-Methods</name>
                    <value>POST, GET, OPTIONS</value>
                </header>
            </headers>
            <handler>
                <type>predefined_query_handler</type>
                <query>SELECT 1</query>
            </handler>
        </rule>
    </http_handlers>
    <http_options_response>
        <header>
            <name>Access-Control-Allow-Origin</name>
            <value>*</value>
        </header>
        <header>
            <name>Access-Control-Allow-Headers</name>
            <value>origin, x-requested-with, x-clickhouse-format, x-clickhouse-user, x-clickhouse-key, content-type, authorization</value>
        </header>
        <header>
            <name>Access-Control-Allow-Methods</name>
            <value>POST, GET, OPTIONS</value>
        </header>
    </http_options_response>
</clickhouse>
EOF
```

**Mount the config when creating the container:**
```bash
docker run -d \
  --name clickhouse \
  -p 127.0.0.1:8123:8123 \
  -p 127.0.0.1:9000:9000 \
  -v clickhouse-data:/var/lib/clickhouse \
  -v $(pwd)/clickhouse-config/cors.xml:/etc/clickhouse-server/config.d/cors.xml \
  -e CLICKHOUSE_PASSWORD=default \
  -e CLICKHOUSE_USER=default \
  clickhouse/clickhouse-server:26.8
```

**For an existing container**, copy the config and restart:
```bash
docker cp clickhouse-config/cors.xml clickhouse:/etc/clickhouse-server/config.d/cors.xml
docker restart clickhouse
```

**Note:** Use `Access-Control-Allow-Origin: *` for local development. For production, restrict to your dashboard's origin.

**macOS alternative: OrbStack**

[OrbStack](https://orbstack.dev/) is a lightweight Docker Desktop replacement for macOS. It uses fewer resources and starts faster. If you use OrbStack, all `docker` commands work identically — no changes needed. The docker binary is at `/Applications/OrbStack.app/Contents/MacOS/xbin/docker`.

### Setup Steps

**Step 1: Detect or create container**

```bash
EXISTING=$(docker ps --filter "name=clickhouse" --format "{{.Names}}" | head -n 1)

if [ -z "$EXISTING" ]; then
  docker run -d \
    --name clickhouse \
    -p 127.0.0.1:8123:8123 -p 127.0.0.1:9000:9000 \
    -e CLICKHOUSE_PASSWORD=default \
    -e CLICKHOUSE_USER=default \
    clickhouse/clickhouse-server:26.8
  CONTAINER_NAME="clickhouse"
else
  CONTAINER_NAME=$EXISTING
fi
```

`clickhouse-client` inside the container signs in with the `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD` the container was started with, so the `docker exec` commands below pass no password. A container started here uses the local development password `default`. For an existing container, have the user configure the connection directly; do not ask for or recover its password.

**Step 2: Verify container health**

```bash
docker exec $CONTAINER_NAME clickhouse-client \
  --query "SELECT 1"
# Expected output: 1
```

**Step 3: Create database**

```bash
docker exec $CONTAINER_NAME clickhouse-client \
  --query "CREATE DATABASE IF NOT EXISTS $DATABASE_NAME"
```

**Step 4: Reset the confirmed pipe cursor** (only if deliberately reusing its data target)

```bash
docker exec $CONTAINER_NAME clickhouse-client \
  --query "SELECT id, current, finalized FROM $DATABASE_NAME.sync"
docker exec $CONTAINER_NAME clickhouse-client \
  --query "ALTER TABLE $DATABASE_NAME.sync DELETE WHERE id = '<confirmed-pipe-id>' SETTINGS mutations_sync=1"
```

**Step 5: Configure `.env`**

```env
CLICKHOUSE_URL=http://localhost:8123
CLICKHOUSE_DATABASE=<database-name>
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=<password>
```

Use the same injected secret for the indexer and container, following
[CREDENTIALS.md](CREDENTIALS.md). Replace generated demo passwords before shared
or hosted use. Validate authentication with `SELECT 1`; do not print `.env` or
container secrets to compare values.

**Step 6: Start indexer**

```bash
cd $PROJECT_PATH
npm run dev 2>&1 | tee indexer.log &
INDEXER_PID=$!
```

Check the first log line:
- `"Start indexing from block [start-block]"` — correct
- `"Resuming indexing from block [different-block]"` — wrong, clear the confirmed cursor row (Step 4) and restart

### Local Validation (30-Second Check)

```bash
sleep 30

ROW_COUNT=$(docker exec $CONTAINER_NAME clickhouse-client \
  --database "$DATABASE_NAME" \
  --query "SELECT COUNT(*) FROM $MAIN_TABLE")

echo "Rows: $ROW_COUNT"
# Expected: > 0
```

Sample data:

```bash
docker exec $CONTAINER_NAME clickhouse-client \
  --database "$DATABASE_NAME" \
  --query "SELECT * FROM $MAIN_TABLE LIMIT 3 FORMAT Vertical"
```

### MCP Setup (Local)

Have the user configure a new MCP server through their client's supported secret store or launch-time environment. Configure host `localhost`, port `8123`, the intended database, and the database user as non-secret settings. The user supplies the password directly through the secret provider. See [CREDENTIALS.md](CREDENTIALS.md#mcp-and-hosted-applications).

### Local Deployment Summary Template

```markdown
## ClickHouse Container
- Container: $CONTAINER_NAME (ports 8123/9000)
- Database: $DATABASE_NAME

## Indexer Status
- Start Block: $START_BLOCK
- Current Block: [latest-block]
- Events Indexed: [count]
- PID: $INDEXER_PID

## Commands
tail -f $PROJECT_PATH/indexer.log
docker exec $CONTAINER_NAME clickhouse-client \
  --database "$DATABASE_NAME" \
  --query "SELECT COUNT(*) as events, MAX(block_number) as block FROM $MAIN_TABLE"
kill $INDEXER_PID
```

---

## ClickHouse Cloud Deployment

For production deployments using [ClickHouse Cloud](https://clickhouse.cloud/).

### Required Information

```
SERVICE_URL:   https://[service-id].[region].aws.clickhouse.cloud:8443
DATABASE_NAME: [e.g., "pipes"]
USERNAME:      default
CREDENTIALS:   [configured secret provider / protected netrc file]
```

If the user doesn't have a Cloud service yet, direct them to https://clickhouse.cloud/.

### Setup Steps

**Step 1: Validate connection (MANDATORY)**

Provision the protected netrc file described in [CREDENTIALS.md](CREDENTIALS.md#clickhouse-cloud-over-http), and set `CLICKHOUSE_NETRC` to its path. The hostname must match the intended Cloud service.

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "SELECT 1" \
  --max-time 10
# Expected: 1
```

Common errors:
- Authentication failed → wrong password
- Connection timeout → check service status / firewall
- SSL error → verify HTTPS URL with port 8443

**Step 2: Create database**

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "CREATE DATABASE IF NOT EXISTS [database-name]"
```

**Step 3: Configure `.env`**

```env
CLICKHOUSE_URL=https://[service-id].[region].aws.clickhouse.cloud:8443
CLICKHOUSE_DATABASE=<database-name>
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=<actual-cloud-password>
```

**Step 4: Reset the confirmed pipe cursor** (only if deliberately reusing its data target)

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "SELECT id, current, finalized FROM [database-name].sync"
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "ALTER TABLE [database-name].sync DELETE WHERE id = '<confirmed-pipe-id>' SETTINGS mutations_sync=1"
```

**Step 5: Start indexer**

```bash
cd [project-path]
npm run dev
```

Check the first log line — same rule as local: `"Start indexing from block X"` is correct, `"Resuming indexing from block X"` means sync table conflict.

### Cloud Validation (30-Second Check)

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "SELECT COUNT(*) FROM [database-name].[main-table]"
# Expected: > 0
```

Sample data:

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "SELECT * FROM [database-name].[main-table] LIMIT 5 FORMAT Vertical"
```

Sync progress:

```bash
curl -X POST "https://[service-id].[region].aws.clickhouse.cloud:8443/" \
  --netrc-file "$CLICKHOUSE_NETRC" \
  -d "
SELECT
    COUNT(*) as total_events,
    MIN(block_number) as first_block,
    MAX(block_number) as latest_block,
    MAX(block_timestamp) as latest_time
FROM [database-name].[main-table]
FORMAT Vertical"
```

### MCP Setup (Cloud)

Have the user configure the MCP server with the Cloud hostname, port `8443`, TLS enabled, and the intended database/user. The user supplies the password directly through the client's supported secret store or launch-time environment. See [CREDENTIALS.md](CREDENTIALS.md#mcp-and-hosted-applications).

### Deploying the Indexer Application (Cloud Options)

ClickHouse Cloud is the database. The indexer process itself can run anywhere:

| Option | Best for |
|--------|----------|
| Local machine | Development / testing |
| Railway | Simple platform deployment |
| AWS / GCP / Azure | Full control, production scale |
| Docker / Kubernetes | Containerized workloads |

**Railway quick reference:**

For an authorized deployment, configure `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, and `CLICKHOUSE_USER` (plus optional `PORTAL_API_KEY` and `RPC_URL` if using `rpcFallback`) for the target service. Have the user supply `CLICKHOUSE_PASSWORD` through Railway's secret-variable interface or an approved secret manager. Deploy only when the user has authorized that deployment (for Pipes UI `1.0.0`, pass `PIPES_UI_CONFIG` pointing to `config.yaml` and `PORT`; there is no `METRICS_SERVER_URL` env var). Keep secret values out of CLI arguments and deployment summaries.

### Cloud Deployment Summary Template

```markdown
## Service Details
- URL: https://[service-id].[region].aws.clickhouse.cloud:8443
- Database: [database-name]

## Indexer Status
- Start Block: [block-number]
- Current Block: [latest-block]
- Events Indexed: [count]

## Quick Queries
SELECT COUNT(*) as total_events, MAX(block_number) as latest_block
FROM [database-name].[main-table];
```

---

## Common Issues & Troubleshooting

### Authentication Failed

**Error**: `Code: 516. DB::Exception: Authentication failed` or `password is incorrect`

**Fix**:
- Local: verify the configured credential source with `SELECT 1`; do not inspect or print container secrets
- Cloud: have the credential provider verify the configured secret for this service
- Update `.env` with the correct password

### Container Port Conflict (Local only)

**Error**: `port is already allocated`

**Fix**:
```bash
lsof -i :8123          # find conflict
docker stop clickhouse && docker rm clickhouse
# then re-run Step 1
```

### Database Doesn't Exist

**Error**: `Database [name] does not exist`

**Fix**: Run the Create Database step (Step 3 for local, Step 2 for cloud)

### Wrong Start Block ("Resuming indexing from block X")

**Cause**: The pipe resumed from a cursor row keyed by its source `id` or explicit target `settings.id`.

**Fix**:
1. Stop indexer
2. Inspect cursor ids and reset only the confirmed row (Step 4 in either workflow)
3. Restart indexer
4. Verify first log line shows correct start block
5. After restart, watch the first 10 seconds of logs:
   ```bash
   npm run dev 2>&1 | head -20
   ```
   Confirm it says `"Start indexing from block [your-configured-block]"` not `"Resuming indexing from block [old-block]"`.
6. After 30 seconds, verify data is flowing:
   ```bash
   docker exec $CONTAINER_NAME clickhouse-client \
     --database "$DATABASE_NAME" \
     --query "SELECT COUNT(*) FROM $MAIN_TABLE"
   ```

**Note on crash recovery**: If your indexer died mid-sync (not a wrong-block issue), `"Resuming indexing from block X"` is **expected and correct**. Only investigate if X doesn't match where you expect to be.

### Zero Data After 30 Seconds

**Investigation**:
```bash
# Local
tail -50 indexer.log | grep -i error

# Cloud — check logs
# Then verify:
```
1. Contract address is correct
2. Start block is before contract deployment
3. Event names match the ABI exactly
4. Contract is not a proxy (may need implementation ABI)

### Validate Table Names Before Running

If you suspect schema/code mismatches:

```bash
# Extract schema table names
grep "CREATE TABLE" migrations/*.sql | \
  awk '{print $3}' | sed 's/.*\.//' | sort > /tmp/schema_tables.txt

# Extract code table references
grep -rh "INSERT INTO\|FROM \|DELETE FROM" src/ | \
  grep -oE "(FROM|INTO) [a-z_.]+" | awk '{print $2}' | \
  sed 's/.*\.//' | sort -u > /tmp/code_tables.txt

diff /tmp/schema_tables.txt /tmp/code_tables.txt
# Empty output = no mismatches
```

---

## Best Practices

- **Prefer dedicated databases per indexer** (`uniswap_base`, `morpho_ethereum`). Current cursor rows are keyed by the source pipe `id` (or explicit target `settings.id`), but data-table names can still collide. Never drop a shared `sync` table to reset one pipe.
- **Local**: Use named containers (`clickhouse-dev`, `clickhouse-test`) and add `-v clickhouse-data:/var/lib/clickhouse` for data persistence
- **Cloud**: Store passwords in a password manager; use environment variables, not hardcoded values
- **Cloud cost**: Start with recent blocks for testing; monitor storage in the Cloud console

---

## Related Documentation

- [pipes-sdk SKILL.md](../SKILL.md) — scaffolding, troubleshooting, validation
- [PERFORMANCE.md](./PERFORMANCE.md) — sync speed optimization
- [STREAM_RESILIENCE.md](./STREAM_RESILIENCE.md) — long-running indexers (pm2, nohup)

## Official Subsquid Documentation

- **[llms.txt](https://docs.sqd.dev/llms.txt)** - Quick deployment reference
- **[skill.md](https://docs.sqd.dev/skill.md)** - Deployment guide
- **[Available Datasets](https://portal.sqd.dev/datasets)** - Network endpoints
