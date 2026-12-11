import assert from 'node:assert/strict'
import { type TestContext, afterEach, describe, it } from 'node:test'

import { clearDatasetCaches } from '../cache/datasets.js'
import { ActionableError } from './errors.js'
import { resetPortalRateLimitState } from './fetch.js'
import {
  clearTimeframeCaches,
  describeTimeWindowInput,
  estimateBlockTime,
  getBlockTimestamp,
  parseTimeframeToSeconds,
  parseTimestampInput,
  resolveBlockAtTimestamp,
  resolveTimeframeOrBlocks,
  timeframeToBlocks,
  timestampToBlock,
} from './timeframe.js'

const NOW = 1_700_000_000
const originalFetch = globalThis.fetch

async function settleOnMockClock<T>(t: TestContext, pending: Promise<T>, stepMs = 50): Promise<T> {
  let settled = false
  pending.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )
  for (let step = 0; step < 2_000 && !settled; step++) {
    await new Promise((resolve) => setImmediate(resolve))
    if (!settled) t.mock.timers.tick(stepMs)
  }
  assert.ok(settled, 'lookup did not settle on the mocked clock')
  return pending
}

afterEach(() => {
  globalThis.fetch = originalFetch
  clearTimeframeCaches()
  clearDatasetCaches()
  resetPortalRateLimitState()
})

describe('parseTimeframeToSeconds', () => {
  it('parses compact windows', () => {
    assert.equal(parseTimeframeToSeconds('30m'), 1_800)
    assert.equal(parseTimeframeToSeconds('2h'), 7_200)
    assert.equal(parseTimeframeToSeconds('1d'), 86_400)
    assert.equal(parseTimeframeToSeconds('7d'), 604_800)
    assert.equal(parseTimeframeToSeconds('90s'), 90)
  })

  it('rejects input that is not a window', () => {
    assert.throws(() => parseTimeframeToSeconds('soon'))
    assert.throws(() => parseTimeframeToSeconds(''))
  })
})

describe('parseTimestampInput', () => {
  it('reads natural-language relative windows as the same instant', () => {
    for (const input of ['30m', 'past 30 minutes', '30 minutes ago']) {
      assert.deepEqual(parseTimestampInput(input, NOW), {
        timestamp: NOW - 1_800,
        source: 'relative',
        normalized_input: '30m ago',
      })
    }
    assert.deepEqual(parseTimestampInput('in last 38 mins', NOW), {
      timestamp: NOW - 38 * 60,
      source: 'relative',
      normalized_input: '38m ago',
    })
  })

  it('tells unix seconds from milliseconds and keeps ISO datetimes exact', () => {
    assert.equal(parseTimestampInput(1_700_000_000_000, NOW).source, 'unix_milliseconds')
    assert.equal(parseTimestampInput(1_700_000_000_000, NOW).timestamp, 1_700_000_000)
    assert.equal(parseTimestampInput(1_700_000_000, NOW).source, 'unix_seconds')
    assert.deepEqual(parseTimestampInput('2026-01-01T00:00:00Z', NOW), {
      timestamp: 1_767_225_600,
      source: 'iso_datetime',
      normalized_input: '2026-01-01T00:00:00.000Z',
    })
    assert.equal(parseTimestampInput('now', NOW).timestamp, NOW)
  })

  it('never returns a negative instant and rejects empty input', () => {
    assert.equal(parseTimestampInput('100 years ago', NOW).timestamp >= 0, true)
    assert.throws(() => parseTimestampInput('   ', NOW), /Timestamp cannot be empty/)
  })
})

describe('describeTimeWindowInput and timeframeToBlocks', () => {
  it('describes windows the way a person wrote them', () => {
    assert.equal(describeTimeWindowInput('30m'), 'last 30m')
    assert.equal(describeTimeWindowInput('past 30 minutes'), 'the past 30 minutes')
  })

  it('estimates blocks from the chain block time', () => {
    assert.equal(timeframeToBlocks('1h', 'bitcoin-mainnet'), 6)
    assert.equal(timeframeToBlocks('1h', 'ethereum-mainnet'), 300)
    assert.equal(timeframeToBlocks('2h', 'bitcoin-mainnet'), 2 * timeframeToBlocks('1h', 'bitcoin-mainnet'))
  })
})

const BASE_DENIM_TIMESTAMP = 1_793_901_600
const BASE_HEAD_TIMESTAMP = BASE_DENIM_TIMESTAMP + 3 * 86_400
const BASE_HEAD_BLOCK = 100_000_000

function mockBaseTimestamps(options: { exactBoundary?: number; headAvailable?: boolean } = {}) {
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.endsWith('/head') || url.endsWith('/finalized-head')) {
      return Response.json({ number: BASE_HEAD_BLOCK, hash: '0x1234' })
    }
    if (url.endsWith('/metadata')) return Response.json({ start_block: 0 })
    if (url.includes('/timestamps/')) {
      return options.exactBoundary === undefined
        ? new Response('', { status: 404 })
        : Response.json({ block_number: 1_000 })
    }
    if (url.endsWith('/stream')) {
      const query = JSON.parse(String(init?.body))
      if (query.fromBlock === BASE_HEAD_BLOCK && options.headAvailable !== false) {
        return new Response(
          JSON.stringify({ header: { number: BASE_HEAD_BLOCK, timestamp: BASE_HEAD_TIMESTAMP } }) + '\n',
        )
      }
      const exactBoundary = options.exactBoundary
      if (exactBoundary !== undefined && query.fromBlock <= 1_000 && query.toBlock >= 1_000) {
        const records = [999, 1_000, 1_001]
          .filter((number) => number >= query.fromBlock && number <= query.toBlock)
          .map((number) => ({ header: { number, timestamp: exactBoundary + (number - 1_000) * 2 } }))
        return new Response(records.map((record) => JSON.stringify(record)).join('\n') + '\n')
      }
      return new Response('')
    }
    throw new Error(`Unexpected mocked Portal URL: ${url}`)
  }
}

describe('Base cadence estimates', () => {
  it('uses 200ms canonical blocks on both upgraded Base networks', () => {
    assert.equal(estimateBlockTime('base-mainnet', 'evm'), 0.2)
    assert.equal(estimateBlockTime('base-sepolia', 'evm'), 0.2)
    assert.equal(estimateBlockTime('base-custom', 'evm'), 2)
  })

  it('keeps exact historical timestamp boundaries across Denim', async () => {
    const target = BASE_DENIM_TIMESTAMP - 3_600
    mockBaseTimestamps({ exactBoundary: target })
    const result = await resolveBlockAtTimestamp('base-mainnet', target, {
      boundary: 'from',
      headBlock: BASE_HEAD_BLOCK,
      headTimestamp: BASE_HEAD_TIMESTAMP,
      verificationRetries: 0,
    })
    assert.equal(result.resolution, 'verified_boundary')
    assert.equal(result.block_number, 1_000)
  })

  it('keeps verified historical timeframe windows across Denim', async () => {
    mockBaseTimestamps({ exactBoundary: BASE_HEAD_TIMESTAMP - 30 * 86_400 })
    const result = await resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '30d' })
    assert.equal(result.from_block, 1_000)
    assert.equal(result.from_lookup?.resolution, 'verified_boundary')
    assert.equal(result.estimated_timeframe, undefined)
  })

  it('estimates recent Sepolia windows at the current cadence when exact lookup is unavailable', async () => {
    mockBaseTimestamps()
    const result = await resolveTimeframeOrBlocks({ dataset: 'base-sepolia', timeframe: '15m' })
    assert.equal(result.estimated_timeframe?.estimated_block_time_seconds, 0.2)
    assert.equal(result.to_block - result.from_block + 1, 4_500)
  })

  it('refuses estimated windows across Denim even after the timestamp failure cache activates', async () => {
    mockBaseTimestamps()
    for (let attempt = 0; attempt < 4; attempt++) {
      await assert.rejects(
        resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '30d' }),
        /cannot estimate.*Denim/i,
      )
    }
    const recent = await resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '15m' })
    assert.equal(recent.to_block - recent.from_block + 1, 4_500)
  })

  it('refuses an estimated historical timestamp across the cadence upgrade', async () => {
    mockBaseTimestamps()
    await assert.rejects(
      resolveBlockAtTimestamp('base-mainnet', BASE_DENIM_TIMESTAMP - 3_600, {
        headBlock: BASE_HEAD_BLOCK,
        headTimestamp: BASE_HEAD_TIMESTAMP,
        verificationRetries: 0,
      }),
      /cannot estimate.*Denim/i,
    )
  })

  it('refuses estimates reaching before the separate Sepolia activation', async () => {
    mockBaseTimestamps()
    await assert.rejects(
      resolveBlockAtTimestamp('base-sepolia', 1_792_605_600 - 3_600, {
        headBlock: BASE_HEAD_BLOCK,
        headTimestamp: BASE_HEAD_TIMESTAMP,
        verificationRetries: 0,
      }),
      /cannot estimate.*Denim/i,
    )
  })

  it('does not estimate a Base timeframe without a verified indexed head timestamp', async () => {
    mockBaseTimestamps({ headAvailable: false })
    await assert.rejects(
      resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '15m' }),
      /indexed head timestamp/i,
    )
  })
})

describe('timeframe lookup caching and deduplication', () => {
  it('caches and deduplicates repeated block timestamp and timestamp-to-block lookups', async () => {
    let streamCalls = 0
    let timestampCalls = 0
    globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.includes('/timestamps/')) {
        timestampCalls++
        await new Promise((resolve) => setTimeout(resolve, 10))
        return Response.json({ block_number: 12_345 })
      }
      if (url.endsWith('/stream')) {
        streamCalls++
        await new Promise((resolve) => setTimeout(resolve, 10))
        return new Response(JSON.stringify({ header: { number: 12_345, timestamp: 1_775_000_000 } }) + '\n')
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const [b1, b2] = await Promise.all([
      timestampToBlock('ethereum-mainnet', 1_775_000_000),
      timestampToBlock('ethereum-mainnet', 1_775_000_000),
    ])
    const b3 = await timestampToBlock('ethereum-mainnet', 1_775_000_000)
    assert.deepEqual([b1, b2, b3], [12_345, 12_345, 12_345])
    assert.equal(timestampCalls, 1)

    const [t1, t2] = await Promise.all([
      getBlockTimestamp('ethereum-mainnet', 12_345),
      getBlockTimestamp('ethereum-mainnet', 12_345),
    ])
    const t3 = await getBlockTimestamp('ethereum-mainnet', 12_345)
    assert.deepEqual([t1, t2, t3], [1_775_000_000, 1_775_000_000, 1_775_000_000])
    assert.equal(streamCalls, 1)
  })

  it('preserves upstream rate_limited errors on Base timeframes without poisoning the timestamp endpoint', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let phase: 'rate_limited' | 'healthy' = 'rate_limited'
    const exactBoundary = BASE_HEAD_TIMESTAMP - 900
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/head')) return Response.json({ number: BASE_HEAD_BLOCK, hash: '0x1234' })
      if (url.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (phase === 'rate_limited') {
        return new Response('overloaded', { status: 529, headers: { 'Retry-After': '120' } })
      }
      if (url.includes('/timestamps/')) return Response.json({ block_number: 1_000 })
      if (url.endsWith('/stream')) {
        const query = JSON.parse(String(init?.body))
        if (query.fromBlock === BASE_HEAD_BLOCK) {
          return new Response(
            JSON.stringify({ header: { number: BASE_HEAD_BLOCK, timestamp: BASE_HEAD_TIMESTAMP } }) + '\n',
          )
        }
        const records = [999, 1_000, 1_001]
          .filter((number) => number >= query.fromBlock && number <= query.toBlock)
          .map((number) => ({ header: { number, timestamp: exactBoundary + (number - 1_000) * 2 } }))
        return new Response(records.map((record) => JSON.stringify(record)).join('\n') + '\n')
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    await assert.rejects(
      settleOnMockClock(t, resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '15m' })),
      (error: unknown) => error instanceof ActionableError && error.code === 'rate_limited',
    )

    // Once Portal recovers, the next call must still verify boundaries instead of
    // being stuck in the 5-minute timestamp-endpoint-down fallback.
    resetPortalRateLimitState()
    phase = 'healthy'
    const recovered = await settleOnMockClock(
      t,
      resolveTimeframeOrBlocks({ dataset: 'base-mainnet', timeframe: '15m' }),
    )
    assert.equal(recovered.from_block, 1_000)
    assert.equal(recovered.from_lookup?.resolution, 'verified_boundary')
  })

  it('verifies a non-Base timeframe once timestamp lookups recover from two 529 overloads', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    const headBlock = 900_000
    const headTimestamp = 1_790_000_000
    const exactBoundary = headTimestamp - 86_400
    let overloads = 2
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/head')) return Response.json({ number: headBlock, hash: '0xbtc' })
      if (url.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (overloads > 0) {
        overloads--
        return new Response('overloaded', { status: 529, headers: { 'Retry-After': '10' } })
      }
      if (url.includes('/timestamps/')) return Response.json({ block_number: 1_000 })
      if (url.endsWith('/stream')) {
        const query = JSON.parse(String(init?.body))
        if (query.fromBlock === headBlock) {
          return new Response(JSON.stringify({ header: { number: headBlock, timestamp: headTimestamp } }) + '\n')
        }
        const records = [999, 1_000, 1_001]
          .filter((number) => number >= query.fromBlock && number <= query.toBlock)
          .map((number) => ({ header: { number, timestamp: exactBoundary + (number - 1_000) * 2 } }))
        return new Response(records.map((record) => JSON.stringify(record)).join('\n') + '\n')
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const resolved = await settleOnMockClock(
      t,
      resolveTimeframeOrBlocks({ dataset: 'bitcoin-mainnet', timeframe: '24h' }),
    )
    assert.equal(resolved.estimated_timeframe, undefined)
    assert.equal(resolved.from_lookup?.resolution, 'verified_boundary')
    assert.equal(resolved.from_block, 1_000)
    assert.equal(overloads, 0, 'both 529 answers were served')
  })

  it('retries a persistent 529 on non-Base chains, then estimates without waiting for its Retry-After', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let streamCalls = 0
    globalThis.fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/head')) return Response.json({ number: 900_000, hash: '0xbtc' })
      if (url.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.includes('/timestamps/') || url.endsWith('/stream')) {
        if (url.endsWith('/stream')) streamCalls++
        return new Response('overloaded', { status: 529, headers: { 'Retry-After': '10' } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const startedAt = Date.now()
    const resolved = await settleOnMockClock(
      t,
      resolveTimeframeOrBlocks({ dataset: 'bitcoin-mainnet', timeframe: '24h' }),
    )
    assert.equal(resolved.estimated_timeframe?.resolution, 'estimated')
    assert.equal(resolved.to_block, 900_000)
    assert.ok(streamCalls > 1, `expected a retry, got ${streamCalls} stream calls`)
    assert.ok(Date.now() - startedAt < 10_000, `fell back after ${Date.now() - startedAt}ms`)
  })
})

describe('timestampToBlock units', () => {
  it('sends Unix seconds to Portal /timestamps/ for Hyperliquid and Tron', async () => {
    const requestedUrls: string[] = []
    globalThis.fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      return Response.json({ block_number: 1_040_163_814 })
    }

    await timestampToBlock('hyperliquid-fills', 1_781_784_000)
    await timestampToBlock('tron-mainnet', 1_781_784_000)

    assert.equal(requestedUrls.length, 2)
    assert.ok(requestedUrls[0].endsWith('/datasets/hyperliquid-fills/timestamps/1781784000/block'))
    assert.ok(requestedUrls[1].endsWith('/datasets/tron-mainnet/timestamps/1781784000/block'))
  })

  it('keeps Portal block-time model slots for early Solana mainnet without drifting on lagged recorded timestamps', async () => {
    let streamCalls = 0
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/head')) return Response.json({ number: 350_000_000, hash: '0xsol' })
      if (url.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.endsWith('/timestamps/1609459200/block')) return Response.json({ block_number: 58_456_832 })
      if (url.endsWith('/timestamps/1609459201/block')) return Response.json({ block_number: 58_456_835 })
      if (url.endsWith('/stream')) {
        streamCalls++
        const query = JSON.parse(String(init?.body))
        if (query.fromBlock === 350_000_000) {
          return new Response(JSON.stringify({ header: { number: 350_000_000, timestamp: 1_780_000_000 } }) + '\n')
        }
        throw new Error(`Should not refine early Solana model slot via stream (requested ${query.fromBlock})`)
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const from = await resolveBlockAtTimestamp('solana-mainnet', 1_609_459_200, { boundary: 'from' })
    const to = await resolveBlockAtTimestamp('solana-mainnet', 1_609_459_200, { boundary: 'to' })
    assert.equal(from.block_number, 58_456_832)
    assert.equal(from.resolution, 'verified_boundary')
    assert.equal(to.block_number, 58_456_834)
    assert.equal(to.resolution, 'verified_boundary')
    assert.equal(streamCalls, 1, 'should only fetch head timestamp, not refine model slots')
  })
})
