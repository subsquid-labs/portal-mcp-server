# Changelog

## [Unreleased]

## [0.8.8] - Unreleased

Hyperliquid analytics, candles, time series, wallet summaries, and timestamp lookups now deduplicate market trading volume to single-sided taker trades, report taker opening notional bias and builder fees explicitly, map Hyperliquid sell sides accurately, send Unix seconds to Portal timestamp lookups, keep cursor-paged rankings deterministic across ties, and stop reporting `has_more: false` on tool errors.

### Fixes

- **Hyperliquid single-sided market volume.** `portal_hyperliquid_get_analytics`, `portal_hyperliquid_get_ohlc` (when unfiltered by `user`), and `portal_get_time_series` (`metric: "volume"`) now request `crossed` and deduplicate market volume to single-sided taker trades (`crossed=true`) instead of summing both maker and taker fills (2x). Analytics still reports two-sided per-account fill notional separately in `total_fill_notional_usd` and per-coin `fill_notional_usd`, while `top_traders_by_volume` and user-filtered OHLC continue to sum each trader's own maker and taker fills. `portal_hyperliquid_query_fills` (`response_format: "summary"`) now reports `taker_volume_usd` and `taker_fills` alongside page fill notional and discloses page-only scope.
- **Hyperliquid directional bias, builder fees, and liquidation notice.** `portal_hyperliquid_get_analytics` now computes `long_short_ratio` from taker opening USD notional (`Open Long` vs `Open Short` where `crossed=true`) so passive maker fills do not invert directional labels, exposes the unweighted all-rows count ratio separately in `open_fill_count_ratio`, tracks `builderFee` separately in `builder_fees_usd` / `builder_fees_by_token`, and clarifies in the liquidation notice that Portal fills omit Hyperliquid liquidation metadata needed to distinguish market liquidations from ordinary closes.
- **Hyperliquid timestamp filtering and lookup units.** `portal_hyperliquid_get_analytics` now filters explicit `from_timestamp` / `to_timestamp` windows against `fill.time` and discloses inclusive-second semantics. `timestampToBlock` now sends Unix seconds (instead of milliseconds) to Portal's `/timestamps/{ts}/block` endpoint for `hyperliquid-fills` and `tron-mainnet`, avoiding 404 fallbacks on every lookup.
- **Hyperliquid wallet movement direction and schema resource.** `portal_get_wallet_summary` now maps Hyperliquid ask side `'A'` to `direction: "out"` and bid side `'B'` to `direction: "in"` instead of labelling all fills `'in'`. `sqd://schema/hyperliquid` now lists all 20 accepted `hyperliquid-fills` fields, adding `cloid`, `builder`, and `twapId`.
- **Deterministic tie-breaking on ranked cursor pages.** `portal_hyperliquid_get_analytics` now sums per-trader and per-coin volume and realized PnL in exact decimals, sorts all ranked sections (`volume_by_coin`, `top_traders_by_volume`, `top_pnl_winners`, `top_pnl_losers`) on unrounded values with a deterministic `coin` / `user` tiebreak before rounding for display, and applies deterministic tiebreaks to ranked sections in `portal_solana_get_analytics`, `portal_evm_get_analytics`, `portal_get_time_series`, `portal_get_wallet_summary`, and `portal_hyperliquid_query_fills` summaries so tied rows cannot repeat or drop across cursor page boundaries.
- **Honest pagination metadata on tool errors.** `formatToolError` now reports `_pagination: { kind: "not_applicable" }` instead of `{ has_more: false }`, so a transient `429` or `529` error mid-walk never tells an agent the result set is exhausted. When a retryable error occurs on a call that passed a `cursor`, the error echoes `_pagination.retry_cursor` and includes an executable retry action with that cursor.
- **Analytical tools.** Fixed minor bugs in analytical tools.
- **Portal API compatibility and MCP SDK 2.5.0.** Updated `@modelcontextprotocol/server` and `@modelcontextprotocol/client` to `2.5.0`, added optional `PORTAL_API_KEY` bearer authentication for keyed Portal endpoints, added structured handling for Portal's `403` authorization/permission error taxonomy (including `payment_required`) and non-retryable `api_error` responses, preserved Portal's built-in block-time model for early Solana mainnet timestamp lookups, and refreshed chain explorer metadata.
- **Bundled SQD skills `v1.1.1`.** Updated the bundled `portal` (1.6.6), `pipes-sdk` (1.6.6), `migrate-to-portal` (1.2.5), and `squid-perf` (1.1.16) skills to `subsquid-labs/skills@v1.1.1`, adding Pipes SDK `1.0.0`, Portal `v0.17.0`, and Substrate/Tron migration guidance.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.7...v0.8.8

## [0.8.7] - 2026-11-26

Portal requests now absorb transient `429`, `529`, and `5xx` errors with bounded exponential retries, admission-slot yielding, and shared metadata/timestamp caching before surfacing errors to clients. This release also adds MCP Skills (SEP-2640), `2026-07-28` cache hints, server icons and a well-known Server Card, live progress notifications, capability-gated form elicitation, automatic SQD Explorer activation for MCP Apps hosts, direct single-transaction and Bitcoin address lookups, Tron parity across convenience tools, non-EVM schema resources, smaller tool envelopes, a browser setup page on the MCP endpoint, and per-platform Gemini release archives.

### Improvements

- **Skills over MCP (SEP-2640).** The four bundled SQD skills (`portal`, `pipes-sdk`, `migrate-to-portal`, `squid-perf`) are now exposed via the `io.modelcontextprotocol/skills` extension (`skills/list`, `skills/get`, and `skill://` resource reads) over both stdio and Streamable HTTP, and are packaged in `dist/skills/`.
- **Discovery metadata, cache hints, and Server Card.** The server now advertises official SQD SVG `icons`, `title`, `description`, `websiteUrl`, and `2026-07-28` `cacheHints` (5-minute TTL on discovery and catalog reads). Over HTTP, `GET /.well-known/mcp/server-card.json` (and `/.well-known/mcp`) returns a machine-readable MCP Server Card describing transport, capabilities, skills, and unauthenticated access.
- **Smaller tool response envelopes.** Removed redundant duplicate tables, charts, metric cards, and follow-up actions from `_llm` while keeping a single lossless `primary_preview` row, capped and deduplicated `investigation.pivots`, and tightened `_tool_contract` and `next_steps` boilerplate while keeping `content[0].text` and `structuredContent` identical. Across all 31 tools, median response size dropped from 10,861 to 8,767 chars (-19.3%) and p90 dropped from 22,090 to 17,329 chars (-21.6%).
- **Streaming progress notifications.** When a client supplies `_meta.progressToken`, multi-chunk scans, timeframe resolutions, and retry waits emit throttled `notifications/progress` updates over stdio and Streamable HTTP (upgrading HTTP responses to SSE automatically).
- **Direct transaction lookups and Bitcoin address filter.** Added `transaction_hash` to `portal_evm_query_transactions`, `signature` to `portal_solana_query_transactions`, and `address` and `txid` to `portal_bitcoin_query_transactions` with early exit on exact matches.
- **Auto-enable SQD Explorer and missing tool coverage.** Unset `MCP_APP_ENABLED` now runs in `auto` mode, activating SQD Explorer automatically for hosts that explicitly declare `io.modelcontextprotocol/ui` (`text/html;profile=mcp-app`) over stdio (`2025` and `2026-07-28`) and modern `2026-07-28` HTTP per-request envelopes, while keeping data-only output for other clients and honoring `?app=0` / `MCP_APP_ENABLED=false` opt-outs (legacy stateless 2025 HTTP clients without per-request capability envelopes can opt in with `?app=1`). Added `portal_tron_query_transactions`, `portal_tron_query_logs`, and `portal_evm_query_traces` to the Explorer tool set.
- **Tron convenience parity and non-EVM schema resources.** `portal_get_recent_activity`, `portal_get_wallet_summary`, and `portal_get_time_series` (including `compare_previous`) now support `tron-mainnet` with millisecond-to-second timestamp normalization and adaptive chunking. Added `sqd://schema/bitcoin`, `sqd://schema/substrate`, `sqd://schema/hyperliquid`, and `sqd://schema/tron` resources.
- **Solana/Tron token resolution, ENS guidance, and OHLC pool recovery.** `portal_resolve_entity` now resolves Solana and Tron CoinGecko token lists, returns `unsupported_operation` (`client_input`) on chains without a token list instead of `internal_error`, and explains ENS `.eth` resolution limitations. Passing a token contract address to `portal_evm_get_ohlc` now detects the token and suggests top DEX Screener liquidity pools.
- **Capability-gated MCP form elicitation.** When a host advertises form elicitation support, oversized `portal_get_time_series` windows offer supported duration presets and ambiguous `token_symbols` in `portal_evm_query_token_transfers` let the user pick a single contract address or `"all"`. Clients without elicitation support keep the existing behavior unchanged.
- **Query and catalog UX polish.** Added `swap`, `execute`, and `multicall` aliases to EVM method filters and included valid alias lists in invalid-alias errors; fixed duplicate `"gas gas used"` wording in `portal_get_time_series`; ranked popular mainnets ahead of long-tail chains in `portal_list_networks`; parallelized `portal_evm_get_contract_deployment` scan chunks and included the approximate time span in the default-depth notice.
- **Endpoint page for browsers.** Opening the MCP endpoint, such as `https://portal.sqd.dev/mcp`, in a browser now shows a short page with the server name, version and links to the setup guides, instead of a JSON-RPC 405 error. MCP clients see no change: a GET that asks for `text/event-stream`, and any GET whose `Accept` header does not list `text/html`, still gets the 405 the Streamable HTTP transport specifies.
- **SQD guidance.** Bundled skills track SQD skills v1.1.0, which adds step-by-step EVM and Solana migration guides and folds the Pipes SDK compatibility notes into the main references. When the plugin already connects the SQD server, Portal setup confirms the tools instead of adding a second server. The RPC latency pattern describes the published `@subsquid/pipes` beta.11 sample shape.
- **Base starter prompt.** The Codex plugin, the plugin README and the directory submissions now ask about Base transactions in the past 30 minutes instead of 2 hours. Two hours on Base is about 36,000 blocks, past the 12,000-block limit of `portal_get_time_series`, so the listed tool refused the prompt and the fallback analytics scan took 17 to 33 seconds and failed when Portal was busy. The 30-minute window answers in about a second.
- **Hyperliquid starter prompt.** The fills prompt asks for the last 25 BTC fills instead of 200. `portal_hyperliquid_query_fills` returns 25 fills a page, so 200 took eight model turns, and Claude and Cursor gave up paging and pulled the fills from the Portal stream API instead. Cursor took 86 seconds for 200 and 24 seconds, from one call, for 25.
- **Smaller tool list for most hosts.** The hosted server leaves the shared output schema out of `tools/list` when the HTTP User-Agent names Claude, Cursor, Grok, Gemini, VS Code or Windsurf. The listing drops from about 38,500 to 23,400 tokens, loaded at the start of every session. ChatGPT, Codex and clients the server can't identify still get the schema, and tool results are the same either way.

### Fixes

- **Portal rate-limit and 5xx recovery.** Portal requests now retry transient `429`, `5xx` (excluding `501`/`505`), `408`, `409`, and transient socket errors up to five times with equal-jitter exponential backoff inside a shared 18-second budget capped by the enclosing tool deadline, honoring numeric and HTTP-date `Retry-After` headers. Weighted tool admission slots yield during direct and shared-lookup backoff sleeps so parallel HTTP calls do not fail with `overloaded`, while `429` paces concurrent callers behind per-dataset/endpoint cooldowns and `529` keeps backoff per request so healthy parallel calls stay fast. Dataset catalog, `start_block`, head, and timestamp lookups now share in-flight requests and cache verified block timestamps and timestamp-to-block resolutions (with stale-on-error fallback for the catalog and live heads on `portal_get_network_info`), timeframe lookups no longer mark the timestamp endpoint down on `429`/`529` and fall back to an estimate when an overload outlasts their retry budget, HTTP disconnects abort in-flight Portal requests promptly, multi-fetch tools carry outer deadlines, `portal_evm_get_ohlc` and wallet summaries participate in bounded retry recovery, `overloaded` is reported in `mcp_tool_outcomes_total`, and retries are counted in `mcp_portal_api_retries_total`.
- **Portal overload retries.** A `529` answer from Portal is now retried on a short jittered backoff, 150 ms growing to 500 ms, up to ten times inside the same 18-second budget and tool deadline. Waiting for the advertised `Retry-After` left room for one retry. Timestamp lookups retry a `529` the same way inside their own budget before they fall back to an estimate. When the retries run out, the error still gives the client Portal's `Retry-After`.
- **Time series timestamp windows.** `from_timestamp` and `to_timestamp` now set the chart's span. The span used to come from `duration`, 6 hours by default, so a 2-hour window was backfilled with 4 hours of earlier blocks and counted them, and a 24-hour window dropped everything older than 6 hours. The answer names the window's start and end instead of "last 6h", and `duration` is ignored when `from_timestamp` is set.

- **Gemini install.** `gemini extensions install https://github.com/subsquid-labs/portal-mcp-server` failed with "Configuration file not found" since v0.8.5, because Gemini CLI only picks a release asset named for the platform or a release's only asset, and releases also carry `sqd.mcpb`. Releases now include `darwin.`, `linux.`, and `win32.` copies of the Gemini archive.

### Documentation

- The README installs the Codex plugin from the GitHub marketplace, so it works without a clone.

## [0.8.6] - 2026-11-11

Portal scans recover from interruptions without replaying records, and analytics disclose unavailable evidence and fee conversions. This release updates MCP compatibility and bundled SQD guidance, and gives live tests bounded rate-limit recovery.

### Improvements

- **Rate-aware live tests.** Direct Portal reference checks share bounded retries that honor rate-limit delays, including overloads and HTTP `Retry-After` dates. Timestamp verification retries transient failures and limits concurrent probes. Exhausted retries and data mismatches still fail, and the offline gate verifies recovery and failure behavior without network access.
- **Current MCP Apps SDK.** Upgraded the Explorer to MCP Apps SDK 2.1.0. Removed the fixed bundle-size budgets from the build and App contract gate; resource byte counts and integrity checks remain available.
- **Current MCP dependencies.** Updated the MCP runtime SDK, HTTP routing, and input validation dependencies. Local Explorer builds also rebuild when the dependency lockfile changes.
- **Current network catalog.** Refreshed the Explorer's chain metadata from Portal and removed fixed network-count claims from plugin descriptions. Use `portal_list_networks` for current availability.
- **SQD guidance.** Refreshed the bundled skills from the official SQD source, including Portal setup, current Pipes SDK compatibility, and the BigQuery target. Existing tool-permission and credential-handling rules remain in place.
- **Plugin permissions.** Bundled skills follow the user's existing tool permissions, and ClickHouse examples use explicit local development settings. The offline gate now checks plugin permissions, credential handling, and static assets.
- **Release reporting.** Added optional publication tracking with a read-only connection preview.
- **Claude plugin directory listing.** The plugin manifest declares the SQD logo as its icon and links the SQD privacy policy, and the plugin README states what the plugin sends and where. The directory listing notes moved to `distribution/DIRECTORY_SUBMISSION.md`, outside the installed package, and `npm run test:claude-plugin` checks the plugin files against the directory's file rules.
- **Readable squid-perf report.** The report template is plain HTML that draws its own charts instead of a packed bundle with Chart.js. Reports stay self-contained, work offline, and are about half their previous size.

### Fixes

- **Wallet counterparty evidence.** EVM wallet results expose the exact asset-movement counterparty table in the Explorer alongside the ranking.
- **Base time windows.** Updated the block estimate for Denim's 200 ms blocks. Base mainnet and Sepolia charts default to 15 minutes and suggest a shorter window when a request exceeds the scan limit. Estimated windows require an indexed head timestamp and refuse ranges crossing the Denim cadence change; verified historical timestamp queries remain available.
- **Interrupted streams.** Adaptive scans resume after the last completed block when a size limit or timeout interrupts delivery. Buffered scans can discard an attempt and split safely. Grouped contract charts retain their reduced chunk size between passes within the shared recovery budget. Failures without a safe checkpoint return an explicit error instead of replaying records and inflating totals. Errors retain their cause and delivery metadata. Stream byte limits apply before processing records, and failed readers release the upstream response.
- **Hyperliquid analytics.** Position flips are no longer labelled as liquidations. Liquidation metrics are explicitly unavailable because Portal fills do not expose the required marker. Long-only activity has a long-biased interpretation and an undefined ratio, and PnL rankings include only traders with the matching profit or loss sign. Volume is identified as per-account fill notional rather than deduplicated market volume.
- **Hyperliquid fee units.** Analytics, fill summaries, and wallet summaries request fee tokens and keep signed fees grouped by token. USD totals are unavailable when amounts or units are missing, invalid, or require conversion. Wallet cards and answer guidance use the explicit USD total and fee status. Realized PnL is labelled in the quote asset independently of the fee token. The Explorer no longer shows an always-unavailable liquidation card.
- **Solana program counts.** A failed optional instruction scan discards its partial counts and marks program rankings unavailable in every response format. Transaction analytics remain available.
- **Cached analytics windows.** Hyperliquid and Solana analytics cache entries use the resolved block window, so an older result cannot be presented with newer coverage or freshness bounds.

### Documentation

- Clarified contributor guidance and updated API documentation references.
- The Pipes SDK setup guide links to the official nvm, Bun, and Docker install guides instead of piping install scripts into a shell.
- The bundled skills leave API keys and passwords for the user to supply. The Portal migration skill points to SQD's gateway API key guide instead of wiring the key into the squid. The Pipes SDK deployment guide no longer reads the ClickHouse password out of a container or the shell, and the Hyperliquid guide no longer loads it from a `.env` file.

## [0.8.5] - 2026-09-05

SQD Portal MCP 0.8.5 adds native Tron and EVM trace queries, a one-click Claude Desktop bundle, toolsets for trimming the catalog, and an opt-in beta of the SQD Explorer that fits its host. It corrects a set of cases where a tool reported a result as more complete than the data supported, and gives operators cost guardrails and request traces.

### New

- **Tron queries.** `portal_tron_query_transactions` returns native TRX transfers, TRC-10 transfers, and smart-contract calls with inline logs and internal transactions. `portal_tron_query_logs` returns TVM event logs by contract and topic, with the parent transaction hash on every row. Addresses are accepted as Base58, 41-prefixed hex, or 20-byte hex, and results carry both forms. Malformed addresses and filters that do not fit the chosen transaction kind are rejected before any request.
- **EVM traces.** `portal_evm_query_traces` returns internal calls, contract creations, self-destructs, and block rewards. Filter by trace type, caller, callee, selector or method alias, deployer, or created contract, or pass a transaction hash with its block for the full internal call tree. Rows carry the parent transaction hash, a deterministic id, and flattened action and result fields. The catalog now holds 31 tools.
- **Claude Desktop bundle.** Every release includes `sqd.mcpb`. Open it and Claude Desktop installs the server with one click. An optional setting turns on the SQD Explorer beta. Node 22 or newer is required on the machine.
- **Toolsets.** Every tool belongs to one of nine toolsets: `discovery`, `convenience`, `evm`, `solana`, `bitcoin`, `substrate`, `hyperliquid`, `tron`, and `debug`. `MCP_TOOLSETS` or `MCP_TOOLS` trims a deployment's catalog, and `?toolsets=` or an `X-MCP-Toolsets` header narrows one HTTP connection without ever widening it. Prompts, guide resources, and the server instructions describe only the tools that are active.
- **SQD Explorer beta, opt in.** The Explorer is labelled Beta and stays off by default. `MCP_APP_ENABLED=true` turns it on for a deployment, `?app=1` and `?app=0` override that for one connection, and `/health` reports the deployment setting. The inline card reports its exact height so hosts no longer pad it, structural colours follow the host's theme in light and dark, and full screen opens a two-column workspace. Addresses, hashes, and blocks link to the public explorer for their network, and network chips show the chain logo and display name.
- **Cost guardrails.** `MCP_GUARDRAIL_MODE` (`off`, `shadow`, or `enforce`) with per-class ceilings on scan blocks, window seconds, and upstream bytes through `MCP_GUARDRAIL_<CLASS>_<LIMIT>`. Shadow mode counts what enforcing would cut without changing a response. Nothing changes until a ceiling is set. Four Prometheus counters report admitted, would-block, blocked, and fail-open decisions.
- **Traces.** Set `OTEL_EXPORTER_OTLP_ENDPOINT` and each tool call is exported as one trace: the request, the wait for an admission slot, every Portal fetch attempt, and result formatting. A `traceparent` on the HTTP request or in the call's `_meta` joins the caller's trace, and each Portal request carries its own. The OpenTelemetry packages are optional peers, and nothing is loaded when the endpoint is unset. Span attributes never carry arguments, addresses, hashes, or cursors.
- **Per-caller fairness.** One caller holds at most `MCP_TOOL_CLIENT_WEIGHT_SHARE` percent of the tool budget and `MCP_TOOL_CLIENT_MAX_QUEUE` queued calls, and receives a retryable `overloaded` result with `reason: client_share` beyond that while other callers keep flowing. `MCP_TRUST_PROXY` and `MCP_TRUSTED_PROXY_PREFIXES` control how the caller address is read behind a proxy. Calls slower than `MCP_SLOW_REQUEST_MS` log one line with their timings.

### Improvements

- **Explorer charts.** Lines, areas, bars, and candles all draw through one charting engine and share axes, hover, gap handling, and palette. A missing bucket leaves a gap instead of a line drawn through it. Zoom, hidden series, and scroll position survive a follow-up query. Ranked panels show ten rows with a Show all control, tables page ten rows with search, and JSON and CSV export go through the host. The tool contract advertises only the chart controls that exist.
- **Bitcoin fees.** `portal_bitcoin_get_analytics` sums fees in exact satoshis over the newest 36 blocks of the analysed window and names that block set. The `fees_btc` time series returns per-bucket fees that reconcile to the window total, and series declare their bucket alignment.
- **Hyperliquid fill summaries.** `portal_hyperliquid_query_fills` with `response_format: "summary"` returns the fill count, unique traders and coins, volume, fees, realized PnL, the direction breakdown, and the top coins by volume.
- **Network catalog.** `portal_list_networks` matches the same nicknames the query tools accept, so `btc` finds `bitcoin-mainnet`.
- **Time-series metrics by chain family.** The `metric` description of `portal_get_time_series` names which metrics each chain family computes.
- **Hardened HTTP transport.** The server binds loopback by default, checks `Host` and `Origin` on every route, bounds header, request, and keep-alive time, caps request bodies, and answers `/ready` only once the dataset catalog has loaded and Portal is reachable. The Docker image's health check uses `/ready`.
- **Traceable builds.** `/health` and the `_server` block of every result carry the git commit the image was built from. Docker Hub `latest` now means the latest release tag, and `main` builds publish `edge` and `sha-<commit>`.
- **Smaller catalog.** The tool catalog a client loads per session is about a fifth smaller, with no change in tool behaviour.
- **Third-party text is data.** Token, pallet, program, and coin names from external sources are listed in `_tool_contract.untrusted_fields`, are cleaned and quoted before they appear in prose, and stay byte-identical in structured fields. CSV export neutralises formula prefixes.
- **Contributing.** `SECURITY.md`, `CONTRIBUTING.md`, a code of conduct, issue and pull request templates, and `AGENTS.md` with the build and test commands. `docs/explorer-design.md` records the Explorer's design rules.

### Fixes

- **The SQD Explorer renders in Claude.** The app resource declared a dedicated origin through `_meta.ui.domain` and the ChatGPT alias `openai/widgetDomain`. Claude validates that field against the connector URL and shows an error instead of the app when the value does not match, so every App-enabled result arrived as a failed widget with no chart, table, or numbers. The resource now claims no origin. The content security policy that limits it to SQD's chain-logo origins is unchanged, and no configuration change is needed.
- **Network names resolve exactly.** Aliases were matched as substrings, so `opbnb` could answer with Optimism data and `btc-testnet` with Bitcoin mainnet. Matching is now whole-name, and a network SQD does not carry returns `unknown_network`.
- **Time series answers only the metrics it computes.** Metrics a chain family does not compute used to return an all-zero series marked complete. They are now refused with `unsupported_operation`.
- **Long time-series windows are refused instead of run.** A window over 12,000 blocks is refused with the block count, the bound, and a duration that fits on that chain, instead of running for minutes. The limit is in blocks, so `24h` still works on Bitcoin and Ethereum.
- **Fast mode reports the window it read.** `mode: "fast"` on a long EVM window analyses the newest 1,500 blocks. It now marks the window incomplete and says how much was read; `mode: "deep"` reads all of it.
- **Partial reads are disclosed.** A scan that stops before the start of the requested window now reports `_coverage.window_complete: false` and names the blocks it searched. This covers the Tron query tools, token transfers, the contract-deployment search, and every tool that scans backward from the newest block. A wallet summary with a failed section no longer reports a complete result, and a Bitcoin fee series no longer gives two different answers about its window.
- **Oldest-first scans can be continued.** `scan_order: "earliest"` on logs, token transfers, and traces returns a working cursor. `_pagination.has_more` is true exactly when a cursor is present, and an oldest-first page describes itself as such.
- **Summaries add up the fields they need.** Trace, transaction, and fill summaries reported zero totals when the field preset omitted the fields they aggregate. A summary now reads the fields it sums.
- **Fill summaries return aggregates.** `portal_hyperliquid_query_fills` in summary format returned `internal_error`. It now returns the aggregates listed above.
- **Maker rebates are not fees.** Hyperliquid analytics sum fees signed, so a window whose makers were paid rebates no longer reports fees collected.
- **Token amounts use the token's decimals.** Unfiltered token-transfer results formatted every amount with 18 decimals, so a USDC transfer read as a tiny fraction. Amounts now use the token list, and an unknown token shows raw units with a notice.
- **Hyperliquid tools take Hyperliquid inputs only.** `hyperliquid-mainnet`, the EVM chain, is refused with a pointer to the EVM tools, and a `user`, `builder`, or `vault_address` filter that is not an address fails as `invalid_request` instead of returning an empty window.
- **Truncated entity matches say so.** `portal_resolve_entity` reports the total match count and marks the result incomplete when the list was cut to `limit`.
- **Prompts and guides follow the active toolset.** A trimmed deployment no longer lists, routes to, or suggests networks for tools it does not serve.
- **A caller cannot forge its fair share.** The admission key is the connection alone, the forwarded address is read only from a trusted proxy and counted from the right of `X-Forwarded-For`, and addresses are canonicalised before hashing.
- **Bitcoin page size.** The `limit` description of `portal_bitcoin_query_transactions` says when a full-format page with inline inputs and outputs can exceed the response budget.

### Upgrade notes

- Node 22 is the supported runtime.
- A non-loopback bind, including the Docker image, needs `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS`, or `*` behind a proxy that validates them.
- Set `MCP_CURSOR_SECRET` on any deployment with more than one process so cursors survive a restart or a load-balanced hop.
- Docker Hub `latest` is produced only by release tags. Pin a version tag in production.
- `portal_get_time_series` refuses windows over 12,000 blocks. Use a shorter duration on fast chains.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.4...v0.8.5

## [0.8.4] - 2026-08-31

SQD Portal MCP 0.8.4 corrects timestamp, identity, pagination, aggregate, wallet, candle, validation, and response-budget defects across every supported chain family, and checks the corrected answers against direct SQD Portal queries.

### Fixes

- **Time windows.** EVM, Solana, Bitcoin, Substrate, Hyperliquid, and Tron use the correct timestamp units, refine Portal boundary matches against observed block timestamps, disclose requested and actual bounds, and reject future or unverifiable explicit intervals.
- **Row identities.** Solana, Bitcoin, Substrate, and Hyperliquid rows carry deterministic primary ids, including nested Substrate events and calls. A missing or duplicate id now fails as an incomplete result instead of looking complete.
- **Wallet paging.** Solana and Hyperliquid wallet pages continue without overlap, Bitcoin inputs and outputs have distinct identities and their parent transaction hashes, and compact output no longer hides page activity.
- **Units and totals.** Bitcoin values are reported as BTC with exact satoshi companions, and EVM transaction totals include contract creation while destination rankings still exclude absent destinations.
- **Candles.** EVM OHLC volume uses integer-safe decimal arithmetic, summary totals cover only the returned candles, recent trades stay inside the resolved window, and final-bucket completeness is explicit.
- **Input validation.** Solana public keys and discriminators, Bitcoin addresses, Hyperliquid addresses, and Tron addresses fail before any Portal request when malformed or unsupported for the selected query.
- **Response budgets.** Public limits match measured response budgets, compact results are measured on their wire encoding, and Hyperliquid replica-command scans are bounded. Portal overloads return structured retry guidance.

### Improvements

- **Explorer identity.** Every applicable result names the SQD Blockchain Activity Explorer, advertises host readiness without claiming a render the server cannot observe, clears stale data on a failed follow-up, and pages large evidence tables inside the app.
- **Protocol.** Stateless MCP `2026-07-28` discovery, deterministic cache hints, and header-routed HTTP requests, with the compatibility path retained for clients on the previous revision.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.3...v0.8.4

## [0.8.3] - 2026-08-30

SQD Portal MCP 0.8.3 introduces the SQD Blockchain Activity Explorer, an MCP App that renders tool results inside hosts that support it, and adds evidence receipts, guided investigations, and adaptive tool scheduling. Every existing client keeps the same structured and text answers.

### New

- **SQD Blockchain Activity Explorer.** One self-contained MCP App presents exact metrics, multi-series charts, candle and volume views, evidence tables, timelines, coverage, freshness, partial results, errors, empty results, and continuation controls for 21 data tools. It uses standard MCP Apps metadata alongside ChatGPT compatibility aliases, loads no external assets, and keeps no persistent browser storage. Hosts without MCP App support receive the same `structuredContent` and compact JSON text.
- **Evidence receipts.** Material results include canonical tool arguments, a deterministic digest, source windows, row reconciliation, and an exact or semantic replay mode, so a moving relative query is never described as a frozen snapshot.
- **Guided investigations.** The `investigate-wallet`, `investigate-contract`, and `investigate-market` prompts produce reusable investigation plans and are discoverable alongside their MCP guide resources.
- **Evidence workspace.** Linked overview, chart, evidence, and investigation sections add range-focused follow-ups, searchable records, session-only history, and JSON or CSV export.

### Improvements

- **Adaptive tool execution.** A weighted, cancellation-aware scheduler protects fast lookups from expensive concurrent analytics, shares identical analytics already in flight, promotes queued work fairly, bounds queue time, and returns structured overload guidance when saturated.
- **Faster repeated EVM candles.** Identical live OHLC requests reuse one short-lived snapshot, and freshness fields still identify the exact evidence returned.
- **Coverage and pagination agree.** Client-filtered EVM scans continue without gaps or duplicates, exhausted Bitcoin wallet sections stay exhausted, and candle cursors identify adjacent time windows correctly.
- **SQD design system.** Inter and JetBrains Mono, semantic dark surfaces, status fills, table typography, and right-side chart scales come from the current SQD design system. Charts render in chronological order and keep missing buckets as gaps.
- **Accessibility.** Keyboard point inspection, searchable and sortable evidence, and series toggles, on desktop and mobile layouts under light and dark host preferences.
- **Chart contracts.** Chart descriptors advertise point inspection and series toggles, and do not claim zoom, visual switching, or image export the app does not implement.
- **App and admission metrics.** Prometheus series cover result-to-render conversion, render payload size, app resource reads, bundle size, admission wait, active weight, queued work, and rejection reasons.
- **Bundled skills.** The plugin packages the current `subsquid-labs/skills` snapshot so Codex, Claude, Grok, Gemini, and Cursor discover the Portal, Pipes SDK, migration, and performance skills.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.2...v0.8.3

## [0.8.2] - 2026-08-29

SQD Portal MCP 0.8.2 keeps every returned row trustworthy under large responses, malformed streams, retries, and concurrent load.

### Improvements

- **No silent evidence loss.** An oversized result returns a structured `response_too_large` error with a safer limit to retry with, instead of dropping rows or nested arrays.
- **Exact continuation in dense blocks.** Same-block cursors accumulate their boundary offset, so many matching rows in one block no longer repeat across pages. Bitcoin wallet summaries filter exact address matches, stay below the response budget, and provide signed continuation cursors.
- **Bounded load admission.** Portal requests use a configurable active and queued budget, propagate cancellation while queued, and return a retryable overload result when capacity is exhausted.
- **Retry storm resistance.** Retries use full jitter, respect `Retry-After` as a minimum, release capacity before waiting, and stop inside one wall-clock budget.
- **Malformed-stream safety.** Truncated NDJSON, invalid JSON, and premature response termination can no longer look like complete results.
- **Fast EVM candles.** Exact time windows no longer trigger redundant historical backfill, and optional Uniswap v4 metadata lookup has its own cancellation-aware budget.
- **Capacity metrics.** Prometheus exposes active and queued Portal work, admission wait, and admission rejection rate.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.1...v0.8.2

## [0.8.1] - 2026-08-28

SQD Portal MCP 0.8.1 makes empty results, invalid inputs, upstream failures, and client cancellation easier for agents to act on, and gives operators outcome metrics that separate useful empty or partial answers from failures.

### Improvements

- **Consistent result contracts.** Network discovery, head lookups, Tron timestamps, time series, and Hyperliquid candles report pagination, coverage, ordering, freshness, and primary evidence the same way.
- **Actionable tool errors.** Expected validation and Portal failures return stable `isError` results with a bounded code, origin, retry guidance, and machine-readable next steps instead of generic protocol errors.
- **Cancellation-safe recovery.** Client cancellation stops active Portal work promptly, does not count as a tool error, releases in-flight accounting, and leaves the next request healthy.
- **Bounded retries.** Retry waits are finite and capped, skip the wait after the final attempt, and distinguish retryable Portal failures from invalid requests that fail immediately.
- **Outcome metrics without prompt capture.** Metrics distinguish data, empty, partial, error, and cancelled results, attribute failures to client input, upstream, server, or transport, and reduce client identity to bounded families and major versions. User questions and arbitrary client headers are never captured.
- **One release identity.** The package, the registry entry, and the Codex, Claude, Grok, Gemini, and Cursor manifests advance together and are checked against the same version.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.8.0...v0.8.1

## [0.8.0] - 2026-08-27

SQD Portal MCP 0.8.0 moves to the stable MCP SDK v2 and the stateless MCP `2026-07-28` protocol, adds plugins for Codex and Claude Code, and requires no SQD account or API key.

### New

- **Codex plugin.** A plugin wrapper for the hosted SQD endpoint with a repo-local marketplace, so Codex installs `portal@sqd` from this repository. Includes the official SQD logo and a composer icon.
- **Claude Code plugin.** The same package installs into Claude Code as `portal@sqd`. Grok Build reads it through its Claude-plugin compatibility path.
- **Custom connector setup.** Documented credential-free setup for Grok chat and ChatGPT.

### Improvements

- **MCP SDK v2 and stateless MCP 2026.** HTTP and stdio negotiate MCP `2026-07-28` and keep the SDK-managed compatibility path for clients on the previous revision. Developer guides and schemas are registered as resources with cache hints.
- **End-to-end cancellation.** Active Portal and enrichment requests stop promptly when a client cancels, including during retry backoff and response-body reads.
- **Complete request timeouts.** JSON and NDJSON timeouts cover the full response body instead of ending when headers arrive.
- **Isolated cache loads.** Cancelling one in-flight cached query no longer fails unrelated callers requesting the same data.
- **Bounded sparse log searches.** Large filtered latest-log queries inspect at most 25,000 recent blocks by default and disclose any unscanned portion of the window. `max_scan_blocks` opts into deeper coverage.
- **Faster wallet summaries.** EVM wallet sections scan concurrently, and a summary returns an explicitly marked partial result when one section is temporarily unavailable. Hyperliquid wallet summaries stay inside a disclosed 2,000-block window.
- **Bounded OHLC backfill.** Optional Uniswap v4 metadata discovery and historical candle backfill stay within interactive request budgets and return partial coverage rather than exceeding the MCP timeout.
- **Native Tron classification.** Tron networks use their native Portal timestamp query shape and return clear unsupported-tool guidance instead of malformed EVM requests.
- **Terminal metrics.** Every invocation records exactly one of `success`, `partial`, `tool_error`, `request_error`, or `cancelled`. Only actual failures increment the error counter.

### Removed

- The duplicate `/tools` HTTP catalog and bespoke session plumbing. Tool and resource discovery use the MCP protocol, and `/tools` and `/tools.json` return `404`.
- Unregistered tool implementations and helper modules that never appeared in the catalog.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.7.9...v0.8.0

## [0.7.9] - 2026-05-16

Portal MCP v0.7.9 is focused on developer and agent ergonomics for natural blockchain questions.

### Highlights
- **Entity resolver** — added `portal_resolve_entity` so clients can resolve EVM token symbols/addresses, EVM contract aliases, pool identifiers, DeFi protocol names, and Hyperliquid coin names before building deterministic filters.
- **Token-list backed symbols** — `portal_evm_query_logs` and `portal_evm_query_token_transfers` now accept `token_symbols`; `portal_evm_query_transactions` accepts `from_token_symbols` and `to_token_symbols`, resolving them through open token-list data instead of hardcoded token address constants.
- **Token metadata cleanup** — removed baked-in common token and pool metadata from runtime helpers. Token decimals, symbols, and names now come from token-list lookups where available, with explicit fallback and stale-cache notices.
- **Token-list diagnostics** — token-list fetch outcomes, cache behavior, stale-cache use, and unsupported token-list networks are now easier to inspect during operations.
- **Shared bounded search** — EVM logs, ERC20 transfers, transaction scans, and contract deployment lookup now share bounded block-scan metadata and partial-window notices.
- **Investigation-ready responses** — queried and summary responses now include an `investigation` guide with primary evidence paths, pivot fields, follow-up filters, and limitations so agents can trace onchain incidents without new tools.
- **Incident prompt routing** — tool descriptions and routing tests now explicitly cover suspicious-wallet triage, stolen-token movement, hack/incident traces, and exact transaction evidence using the existing 28-tool surface.
- **Cross-VM investigator parity** — added regression coverage for Solana program investigations, Bitcoin address-flow summaries, and Hyperliquid trader/coin questions.
- **Unified response envelope** — all current tools now emit the same `answer`, `display`, `next_steps`, `investigation`, `_llm.answer_sequence`, `_freshness`, `_pagination`, `_coverage`, `_ordering`, `_execution`, and `_tool_contract` contract from the central formatter.
- **Response-size budget** — `npm run test:quality` now runs cold and warm passes, validates every envelope key/type, and fails per-tool median/p95 response-size regressions against the committed v0.7.9 live baseline.
- **Natural-language time windows** — shared timestamp parsing now accepts compact and natural forms such as `past 30 minutes`, `in the past 1h`, `in last 38 mins`, `last hour`, and `30 minutes ago` across timeframe, duration, `from_timestamp`, and `to_timestamp` paths.
- **Completeness-safe live answers** — bucketed Base, Solana, and Hyperliquid outputs now preserve continuous bucket rows in the tested windows, low-limit Solana/Hyperliquid recent queries stay bounded, and any partial analysis or preview page is disclosed in the top-level answer instead of only in metadata.
- **Odd-window bucket alignment** — Hyperliquid time series/OHLC and EVM OHLC now align emitted bucket timestamps to the full rounded bucket span, so windows like `in last 38 mins` with `5m` intervals return populated buckets instead of empty-looking rows.
- **Long-window bucket completeness** — `past 6h` and `past 24h` bucketed checks now prefer complete scans over partial charts: Solana uses smaller concurrent slot chunks, Base grouped contract trends chunk large transaction windows, and Hyperliquid fill scans request block numbers so partial Portal subranges can be continued instead of silently skipping buckets.
- **Complete-window defaults** — wallet, contract, ranked-contract, and time-series convenience tools now default to complete requested-window analysis; bounded previews remain only as an explicit compatibility option for callers that already send it.
- **Wallet fund-flow triage** — `portal_get_wallet_summary` now returns `fund_flow` by default across supported VMs, with inbound/outbound movement, asset flow rows, counterparties, largest observed movements, and next evidence pivots for investigations.
- **ERC721 mint lookup hardening** — `portal_evm_query_logs` now guides latest pass/NFT mint prompts to Transfer-from-zero filters, decodes ERC721 token IDs from `topic3`, returns the parent tx hash in decoded output, and refuses unbounded historical mint scans instead of timing out or returning incomplete zero-result answers.
- **Developer discovery refresh** — updated the tool guide and HTTP catalog surface for the new `28`-tool registry (`25` public, `3` advanced/debug).

### Factual UX and safety hardening
- **Estimated-window provenance** — relative timeframe fallbacks now carry machine-readable estimated block-window provenance in `_freshness.estimated_timeframe`, plus user-facing notices when timestamp lookup was unsupported or unavailable.
- **Coverage honesty** — bounded contract-activity previews now distinguish requested and analyzed block bounds and mark partial windows as incomplete instead of presenting fast-mode scans as full-window analysis.
- **No temporary API-key path** — removed the provisional MCP bearer-token branch; the server stays credential-free.
- **Redacted errors** — actionable errors now strip URL query strings, redact authorization-like fields, and summarize Portal query bodies instead of echoing full request material.
- **Signed cursors** — pagination cursors are HMAC-signed and revalidated on decode, so edited or unsigned cursors fail with actionable guidance.
- **Structured tool results** — tools now return the unified envelope in MCP `structuredContent` while keeping an equivalent compact JSON text fallback for older clients.
- **Executable next steps** — safe pagination follow-ups now identify executable tool calls with explicit cursor arguments; descriptive suggestions are marked non-executable.
- **Limit schema cleanup** — Solana transaction, Bitcoin transaction, and Hyperliquid fill limits are capped at 200, and EVM transaction/log descriptions now match their actual 200-item caps.

### Release packaging
- **Smaller npm package** — the published tarball is limited to the runtime build, README, changelog, license, and package metadata.
- **Package-content check** — the release gate now verifies that source, test, plan, workflow, dashboard, lockfile, and local tooling artifacts stay out of the npm package.

## [0.7.8] - 2026-05-07

Portal MCP v0.7.8 is focused on query correctness, faster analytics, and release discipline. It keeps the interactive visual app work out of this release track so the tool/runtime updates can be reviewed independently.

### Highlights
- **EVM transaction type search** — `portal_evm_query_transactions` now exposes `transaction_type` and `scan_order`, enabling prompts such as “first Ethereum mainnet tx type 0x1 from block 12,244,000” without manual block-by-block clicking.
- **EVM investigator queries** — added method/event aliases, earliest/latest event and token-transfer scans, top-N transaction ranking by value/gas, richer client-side transaction filters, and `portal_evm_get_contract_deployment` for deployer/deployment-tx lookups.
- **EVM investigator regression suite** — added `test:evm-investigator` to exercise real prompts for first/last typed transactions, sighashes, failed txs, contract creation, thresholds, event aliases, deployment lookup, rankings, and top sender/receiver aggregation.
- **Faster analytics windows** — added short-lived query caching and larger safe EVM time-series chunks so repeated analytics and comparison calls avoid redundant Portal scans.
- **Compact continuation UX** — improved next-step and pagination metadata so clients can continue older result pages without reverse-engineering cursors.
- **OHLC metadata improvements** — seeded known pool/token metadata for common Uniswap and Base pools so candle outputs can infer human-readable prices more often.
- **HTTP introspection** — added `/tools` and `/tools.json` catalog endpoints plus `/mcp` as an HTTP alias, with unknown routes returning fast JSON 404s.
- **HTTP operations fixes** — canonicalized dataset labels, protected optional operational endpoints by default, and added an HTTP smoke test for deployment-facing endpoints.
- **Real-time timestamp windows** — relative timeframes now anchor to the latest indexed block or slot timestamp and use Portal timestamp lookup on real-time datasets, including Solana and Hyperliquid fills windows.
- **Release-note discipline** — release scripts now require a hand-written changelog entry before tagging instead of dumping raw commit subjects into `CHANGELOG.md`.

### Post-release hardening
- **Contract deployment lookup stability** — `portal_evm_get_contract_deployment` now uses Portal-side `createResultAddress` filtering, supports known aliases such as BAYC/Bored Apes, caps broad historical scans, and returns actionable empty-window guidance instead of risking MCP disconnects.
- **Bitcoin inline IO hydration** — `portal_bitcoin_query_transactions` now attaches requested inputs/outputs only for returned transaction blocks with compact fields, avoiding oversized 1h inline IO scans.
- **Developer tool guide** — exposed structured tool-selection metadata through `sqd://tools`, `sqd://tools/{name}`, and enriched HTTP `/tools` output so client builders can discover examples, categories, and starting points without reading source.

**Full Changelog**: https://github.com/subsquid-labs/portal-mcp-server/compare/v0.7.7...v0.7.8

## [0.7.7] - 2026-04-10

### Breaking surface changes
- Redesigned the public MCP surface around user jobs instead of older mixed naming.
- Standardized public params on `network` and discovery filters on `vm`.
- Removed legacy public tool names and aliases from the exposed registry.
- Settled on `23` public tools plus `3` advanced/debug tools.

### Added
- Added Substrate support with `portal_substrate_query_events`, `portal_substrate_query_calls`, and `portal_substrate_get_analytics`.
- Added EVM OHLC via `portal_evm_get_ohlc`.
- Added EVM OHLC support for Uniswap v2-style swaps, Uniswap v3 swaps, Uniswap v4 PoolManager swaps, Aerodrome Slipstream swaps, and Uniswap v2 Sync-derived CPMM candles where factual.
- Added cursorable OHLC history windows for both EVM and Hyperliquid candle tools.
- Added `mode: "fast" | "deep"` to the heavier convenience, analytics, and OHLC tools.
- Added `from_timestamp` and `to_timestamp` support across the remaining convenience and analytics tools.
- Added percentile sections to analytics tools where they materially help interpretation.
- Added grouped trends and compare-period outputs with chart metadata and gap diagnostics.
- Added shared chart/table descriptors so clients can render ranked tables, time series, and candles without parsing the payload heuristically.
- Added richer LLM-facing response hints including `answer`, `display`, `next_steps`, `_execution`, `_tool_contract`, `_ui`, and `_llm`.
- Added deterministic `_freshness`, `_coverage`, `_ordering`, and `_pagination` metadata across the main public tools.
- Added compact and summary response modes for analytics tools.
- Added compact-by-default behavior for raw query tools so normal chat usage stays within context limits more reliably.
- Added live routing, conversation, negative, quality, and Substrate test suites.

### Changed
- Consolidated the public surface around discovery, recent activity, wallet summary, time series, VM-specific raw queries, VM-specific analytics, and OHLC.
- Merged older specialized time-series and comparison workflows into a smaller public entry surface.
- Reworked `portal_get_wallet_summary` into a true cross-chain convenience tool with shared top-level sections.
- Reworked `portal_get_recent_activity` into a normalized recent activity feed across supported VMs.
- Reworked `portal_get_time_series` into the main public trend/comparison tool.
- Improved dataset/network info with indexed head, finalized head, and lag reporting.
- Improved Hyperliquid analytics with short-lived caching and in-flight deduplication for repeated calls.
- Improved Solana analytics first-run latency by tightening default fast-path windows.
- Improved chart responses with explicit gap diagnostics and better descriptors for renderers.
- Improved public tool descriptions and examples for LLM selection and follow-up behavior.
- Trimmed default payload sizes for chart and analytics responses to stay closer to chat-sized budgets.
- Kept advanced tools available, but clearly separated them from the core public surface.

### Fixed
- Fixed partial-range scanning issues in aggregate and analytics paths where a partial Portal subrange could be treated as complete.
- Fixed Solana analytics continuation so live scans do not stop early on partial subranges.
- Fixed Hyperliquid OHLC window backfill and continuation behavior for longer durations.
- Fixed Hyperliquid OHLC bucket coverage for live windows, including the flaky `6h -> 15m` case.
- Fixed chain-mismatch UX so unsupported network/tool combinations return actionable guidance instead of vague failures.
- Fixed several raw query payloads to preserve useful inline context while still defaulting to compact mode.
- Fixed EVM OHLC defaults so recent trade tapes do not crowd the response unnecessarily.
- Fixed Hyperliquid analytics compact mode so it is meaningfully smaller than full mode.

### Testing and release process
- Expanded the live manifest to cover the current `26`-tool registry.
- Added dumb-user conversation tests to catch prompt phrasing and routing problems earlier.
- Added negative tests for unsupported-chain paths and bad tool choices.
- Added response-size and latency budget checks in `test:quality`.
- Made truncation a test failure instead of a warning.
- Wired CI to run the full `npm run test:ci` suite before the Docker build step.

### Docs and repo cleanup
- Rewrote the README around the actual public surface and usage patterns.
- Split public tools from advanced/debug tools in the docs.
- Removed obsolete development files.

## [0.7.6] - 2026-04-09

### Added
- Added `portal_hyperliquid_get_ohlc` for trade-fill OHLC candles on `hyperliquid-fills`.
- Added chart-oriented OHLC output with `chart.kind: "candlestick"`, volume metadata, and automatic interval selection for common durations.

### Fixed
- Fixed Hyperliquid filtered stream walking so empty intermediate chunks do not stop later matching ranges from being scanned.
- Improved Hyperliquid OHLC backfill logic so chart windows are covered more reliably for longer durations.

### Changed
- Updated Hyperliquid docs and live tool-manifest coverage for the new OHLC tool.
- Bumped release version to `0.7.6`.
