import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  accumulateHyperliquidBuilderFee,
  accumulateHyperliquidFee,
  createHyperliquidBuilderFeeAccumulator,
  createHyperliquidFeeAccumulator,
  summarizeHyperliquidBuilderFees,
  summarizeHyperliquidFees,
} from './hyperliquid-fees.js'

const summarize = (fills: Record<string, unknown>[]) => {
  const totals = createHyperliquidFeeAccumulator()
  for (const fill of fills) accumulateHyperliquidFee(totals, fill)
  return summarizeHyperliquidFees(totals)
}

test('known USDC fees preserve signed rebates and exact token amounts', () => {
  const result = summarize([
    { fee: '0.1', feeToken: 'USDC' },
    { fee: '0.2', feeToken: 'USDC' },
    { fee: '-0.4', feeToken: 'USDC' },
  ])
  assert.equal(result.total_fees_usd, -0.1)
  assert.equal(result.fees_status, 'available')
  assert.deepEqual(result.fees_by_token, [{ fee_token: 'USDC', total_fees: '-0.1' }])
  assert.equal(result.unknown_fee_token_fills, 0)
  assert.equal(result.invalid_fee_fills, 0)
})

test('zero fees are available when the source explicitly reports zero USDC', () => {
  assert.equal(summarize([{ fee: '0', feeToken: 'USDC' }]).total_fees_usd, 0)
})

test('known token units remain separate even when their sum would be zero', () => {
  const result = summarize([
    { fee: '1', feeToken: 'USDC' },
    { fee: '-1', feeToken: 'HYPE' },
  ])
  assert.equal(result.total_fees_usd, null)
  assert.equal(result.fees_status, 'unavailable')
  assert.deepEqual(result.fees_by_token, [
    { fee_token: 'HYPE', total_fees: '-1' },
    { fee_token: 'USDC', total_fees: '1' },
  ])
})

test('an amount with no known unit cannot be added to the known USDC total', () => {
  const result = summarize([{ fee: '1', feeToken: 'USDC' }, { fee: '2' }])
  assert.equal(result.total_fees_usd, null)
  assert.equal(result.unknown_fee_token_fills, 1)
  assert.deepEqual(result.fees_by_token, [{ fee_token: 'USDC', total_fees: '1' }])
})

test('an invalid amount makes that token total unavailable instead of reporting a partial sum', () => {
  const result = summarize([
    { fee: '1', feeToken: 'USDC' },
    { fee: 'invalid', feeToken: 'USDC' },
    { fee: '-0.5', feeToken: 'HYPE' },
  ])
  assert.equal(result.total_fees_usd, null)
  assert.equal(result.invalid_fee_fills, 1)
  assert.deepEqual(result.fees_by_token, [
    { fee_token: 'HYPE', total_fees: '-0.5' },
    { fee_token: 'USDC', total_fees: null },
  ])
})

test('token spelling is preserved without assuming an alias is USDC', () => {
  const result = summarize([{ fee: '1', feeToken: 'usdc' }])
  assert.equal(result.total_fees_usd, null)
  assert.deepEqual(result.fees_by_token, [{ fee_token: 'usdc', total_fees: '1' }])
})

test('exact token totals survive numbers too large for the numeric USD field', () => {
  const result = summarize([{ fee: '1e400', feeToken: 'USDC' }])
  assert.equal(result.total_fees_usd, null)
  assert.deepEqual(result.fees_by_token, [{ fee_token: 'USDC', total_fees: `1${'0'.repeat(400)}` }])
})

test('builder fees ignore absent fills and sum present USDC builder fees separately', () => {
  const totals = createHyperliquidBuilderFeeAccumulator()
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC', builderFee: null })
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC' })
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC', builderFee: '0.25' })
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC', builderFee: 1.5 })
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC', builderFee: '0' })

  const result = summarizeHyperliquidBuilderFees(totals)
  assert.equal(result.builder_fees_usd, 1.75)
  assert.equal(result.builder_fees_status, 'available')
  assert.equal(result.builder_fee_fills, 2)
  assert.deepEqual(result.builder_fees_by_token, [{ fee_token: 'USDC', total_fees: '1.75' }])
})

test('absent builder fees across all fills report zero with empty token breakdown', () => {
  const totals = createHyperliquidBuilderFeeAccumulator()
  accumulateHyperliquidBuilderFee(totals, { feeToken: 'USDC', builderFee: null })
  const result = summarizeHyperliquidBuilderFees(totals)
  assert.equal(result.builder_fees_usd, 0)
  assert.equal(result.builder_fees_status, 'available')
  assert.equal(result.builder_fee_fills, 0)
  assert.deepEqual(result.builder_fees_by_token, [])
})

test('zero non-USDC fees and empty builderFee strings do not mark USD totals unavailable', () => {
  const fees = summarize([
    { fee: '0.5', feeToken: 'USDC' },
    { fee: '0', feeToken: 'HYPE' },
  ])
  assert.equal(fees.total_fees_usd, 0.5)
  assert.equal(fees.fees_status, 'available')
  assert.deepEqual(fees.fees_by_token, [
    { fee_token: 'HYPE', total_fees: '0' },
    { fee_token: 'USDC', total_fees: '0.5' },
  ])

  const empty = summarize([])
  assert.equal(empty.total_fees_usd, 0)
  assert.equal(empty.fees_status, 'available')

  const builderTotals = createHyperliquidBuilderFeeAccumulator()
  accumulateHyperliquidBuilderFee(builderTotals, { feeToken: 'USDC', builderFee: '' })
  accumulateHyperliquidBuilderFee(builderTotals, { feeToken: 'HYPE', builderFee: '0' })
  accumulateHyperliquidBuilderFee(builderTotals, { feeToken: 'USDC', builderFee: '0.25' })
  const builderResult = summarizeHyperliquidBuilderFees(builderTotals)
  assert.equal(builderResult.builder_fees_usd, 0.25)
  assert.equal(builderResult.builder_fees_status, 'available')
})
