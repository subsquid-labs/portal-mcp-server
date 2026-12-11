import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyResponseFormat,
  compactHyperliquidFills,
  summarizeBitcoinOutputs,
  summarizeHyperliquidFills,
  summarizeTraces,
  summarizeTransactions,
  summarizeTronTransactions,
} from './response-modes.js'

/**
 * Normalized Hyperliquid fills carry exact decimal amounts as text, the shape
 * `normalizeHyperliquidFillResult` produces. The summary aggregates have to
 * treat those strings as numbers.
 */
const NORMALIZED_FILLS = [
  {
    chain_kind: 'hyperliquid',
    record_type: 'fill',
    user: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00',
    coin: 'BTC',
    px: '95000.0',
    sz: '0.1',
    side: 'A',
    dir: 'Close Long',
    fee: '0.95',
    feeToken: 'USDC',
    closedPnl: '12.5',
    block_number: 750000007,
  },
  {
    chain_kind: 'hyperliquid',
    record_type: 'fill',
    user: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00',
    coin: 'BTC',
    px: '95100.0',
    sz: '0.2',
    side: 'B',
    dir: 'Open Long',
    fee: '-1.9',
    feeToken: 'USDC',
    closedPnl: '-2.5',
    block_number: 750000007,
  },
  {
    chain_kind: 'hyperliquid',
    record_type: 'fill',
    user: '0x1111111111111111111111111111111111111111',
    coin: 'ETH',
    px: '3000.0',
    sz: '1.0',
    side: 'A',
    dir: 'Close Long',
    fee: '3',
    feeToken: 'USDC',
    block_number: 750000007,
  },
]

describe('summarizeHyperliquidFills', () => {
  it('aggregates exact decimal text without throwing', () => {
    const summary = summarizeHyperliquidFills(NORMALIZED_FILLS)

    assert.equal(summary.total_fills, 3)
    assert.equal(summary.unique_traders, 2)
    assert.equal(summary.unique_coins, 2)
    // 95000 * 0.1 + 95100 * 0.2 + 3000 * 1
    assert.equal(summary.total_volume_usd, 31520)
    // signed fees: 0.95 - 1.9 + 3, because a negative fee is a maker rebate
    assert.equal(summary.total_fees_usd, 2.05)
    // 12.5 - 2.5, with the third fill carrying no closedPnl
    assert.equal(summary.total_realized_pnl, 10)
    assert.deepEqual(summary.direction_breakdown, { 'Close Long': 2, 'Open Long': 1 })
    assert.deepEqual(summary.top_coins_by_volume, [
      { coin: 'BTC', volume_usd: 28520 },
      { coin: 'ETH', volume_usd: 3000 },
    ])
  })

  it('keeps volume and PnL available when fee data is missing or unparseable', () => {
    const summary = summarizeHyperliquidFills([
      { coin: 'BTC', px: 'n/a', sz: '1.0', fee: undefined, closedPnl: '' },
      { coin: 'BTC', px: '100', sz: '2', fee: '0.5', closedPnl: '1.25' },
    ])

    assert.equal(summary.total_volume_usd, 200)
    assert.equal(summary.total_fees_usd, null)
    assert.equal(summary.total_realized_pnl, 1.25)
    assert.equal(Number.isFinite(summary.total_realized_pnl), true)
  })

  it('keeps signed fee totals in their source tokens when USD conversion is unavailable', () => {
    const summary = summarizeHyperliquidFills([
      { ...NORMALIZED_FILLS[0], fee: '0.1', feeToken: 'USDC' },
      { ...NORMALIZED_FILLS[0], fee: '0.2', feeToken: 'USDC' },
      { ...NORMALIZED_FILLS[0], fee: '-0.25', feeToken: 'HYPE' },
    ])
    assert.equal(summary.total_fees_usd, null)
    assert.equal(summary.fees_status, 'unavailable')
    assert.deepEqual(summary.fees_by_token, [
      { fee_token: 'HYPE', total_fees: '-0.25' },
      { fee_token: 'USDC', total_fees: '0.3' },
    ])
  })

  for (const feeToken of [undefined, null, true, {}, '', ' ']) {
    it(`leaves USD fees unavailable for feeToken ${JSON.stringify(feeToken)}`, () => {
      const summary = summarizeHyperliquidFills([{ ...NORMALIZED_FILLS[0], feeToken }])
      assert.equal(summary.total_fees_usd, null)
      assert.equal(summary.fees_status, 'unavailable')
      assert.equal(summary.unknown_fee_token_fills, 1)
    })
  }

  it('reports taker_volume_usd separately when crossed flags are present and keeps volume_usd consistent with fill notional', () => {
    const summary = summarizeHyperliquidFills([
      { ...NORMALIZED_FILLS[0], crossed: true },
      { ...NORMALIZED_FILLS[0], user: '0x2222222222222222222222222222222222222222', crossed: false },
    ])
    assert.equal(summary.volume_basis, 'page_fill_notional')
    assert.equal(summary.total_volume_usd, 19000)
    assert.equal(summary.taker_volume_usd, 9500)
    assert.equal(summary.taker_fills, 1)
    assert.deepEqual(summary.top_coins_by_volume, [{ coin: 'BTC', volume_usd: 19000, taker_volume_usd: 9500 }])

    const makerOnly = summarizeHyperliquidFills([{ ...NORMALIZED_FILLS[0], crossed: false }])
    assert.equal(makerOnly.total_volume_usd, 9500)
    assert.equal(makerOnly.taker_volume_usd, 0)
    assert.deepEqual(makerOnly.top_coins_by_volume, [{ coin: 'BTC', volume_usd: 9500, taker_volume_usd: 0 }])
  })

  it('reports an empty page instead of aggregates', () => {
    assert.deepEqual(summarizeHyperliquidFills([]), { count: 0, summary: 'No fills found' })
  })
})

describe('applyResponseFormat', () => {
  it("returns fill aggregates rather than rows for 'summary'", () => {
    const result = applyResponseFormat(NORMALIZED_FILLS, 'summary', 'hyperliquid_fills')

    assert.equal(Array.isArray(result), false)
    assert.equal(result.total_fills, 3)
    assert.equal(result.total_volume_usd, 31520)
  })

  it("keeps the trading essentials for 'compact'", () => {
    const result = applyResponseFormat(NORMALIZED_FILLS, 'compact', 'hyperliquid_fills')

    assert.equal(Array.isArray(result), true)
    assert.equal(result.length, 3)
    assert.equal(result[0].coin, 'BTC')
    assert.equal(result[0].closedPnl, '12.5')
  })
})

describe('summarizeBitcoinOutputs', () => {
  it('sums decimal-text output values', () => {
    const summary = summarizeBitcoinOutputs([
      { scriptPubKeyAddress: 'bc1qexampleone', scriptPubKeyType: 'v0_p2wpkh', value: '0.5' },
      { scriptPubKeyAddress: 'bc1qexampletwo', scriptPubKeyType: 'v0_p2wpkh', value: '0.25' },
    ])

    assert.equal(summary.total_value_btc, 0.75)
    assert.equal(summary.unique_addresses, 2)
  })
})

describe('summarizeTraces', () => {
  it('counts a self-destruct balance in the value total', () => {
    const summary = summarizeTraces([
      { type: 'call', call_value: '0xde0b6b3a7640000', tx_hash: '0xaa' },
      { type: 'suicide', suicide_balance: '0x1bc16d674ec80000', tx_hash: '0xbb' },
    ])

    // 1 ETH forwarded by the call, 2 ETH swept by the self-destruct
    assert.equal(summary.total_value_eth, '3')
    assert.equal(summary.total_traces, 2)
  })

  it('reports an empty page instead of aggregates', () => {
    assert.deepEqual(summarizeTraces([]), { count: 0, summary: 'No traces found' })
  })

  it('excludes reverted traces from total_value_eth', () => {
    const summary = summarizeTraces([
      { type: 'call', call_value: '0xde0b6b3a7640000', success: true, tx_hash: '0xaa' },
      { type: 'call', call_value: '0x1bc16d674ec80000', success: false, tx_hash: '0xbb' },
    ])
    assert.equal(summary.total_value_eth, '1')
    assert.equal(summary.failed_traces, 1)
    assert.equal(summary.value_scope, 'gross_successful_trace_frames')
  })
})

describe('summarizeTransactions, compactHyperliquidFills, summarizeTronTransactions, and Bitcoin address ranking', () => {
  it('reads value_wei and gasUsed in summarizeTransactions', () => {
    const summary = summarizeTransactions([
      { from: '0xa', to: '0xb', value_wei: '1000000000000000000', gas: '100000', gasUsed: '21000', block_number: 10 },
      { from: '0xa', to: '0xc', value_wei: '500000000000000000', gas: '80000', gasUsed: '42000', block_number: 11 },
    ])
    assert.equal(summary.total_value_wei, '1500000000000000000')
    assert.equal(summary.total_gas, '63000')
    assert.equal(summary.gas_metric, 'gas_used')
    assert.equal(summary.total_gas_limit, '180000')
  })

  it('preserves Unix-second timestamp, feeToken, and builder fields in compactHyperliquidFills', () => {
    const rows = compactHyperliquidFills([
      {
        user: '0x1',
        coin: 'HYPE',
        px: '10',
        sz: '2',
        side: 'B',
        dir: 'Buy',
        fee: '0.01',
        feeToken: 'HYPE',
        fee_unit: 'HYPE',
        builder: '0xbuilder',
        builderFee: '0.002',
        twapId: 7,
        closedPnl: '0',
        timestamp: 1700000000,
        block_timestamp: 1700000000000,
        time: 1700000000123,
      },
    ])
    assert.equal(rows[0].timestamp, 1700000000)
    assert.equal(rows[0].feeToken, 'HYPE')
    assert.equal(rows[0].builder, '0xbuilder')
    assert.equal(rows[0].builderFee, '0.002')
    assert.equal(rows[0].twapId, 7)
  })

  it('sums numeric Tron fees and excludes failed Tron transactions from total_trx_transferred', () => {
    const summary = summarizeTronTransactions([
      { type: 'TransferContract', success: true, amount_sun: '2000000', fee: 100000, block_number: 1 },
      { type: 'TransferContract', success: false, amount_sun: '5000000', fee: 200000, block_number: 2 },
    ])
    assert.equal(summary.total_trx_transferred, '2')
    assert.equal(summary.total_fees_trx, '0.3')
    assert.equal(summary.successful_transactions, 1)
    assert.equal(summary.failed_transactions, 1)
  })

  it('ranks Bitcoin top_addresses by frequency instead of insertion order', () => {
    const summary = summarizeBitcoinOutputs([
      { scriptPubKeyAddress: 'bc1qfirst', scriptPubKeyType: 'v0_p2wpkh', value: '0.1' },
      { scriptPubKeyAddress: 'bc1qfrequent', scriptPubKeyType: 'v0_p2wpkh', value: '0.2' },
      { scriptPubKeyAddress: 'bc1qfrequent', scriptPubKeyType: 'v0_p2wpkh', value: '0.3' },
    ])
    assert.deepEqual(summary.top_addresses, ['bc1qfrequent', 'bc1qfirst'])
  })
})
