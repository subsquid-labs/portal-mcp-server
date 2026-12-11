import assert from 'node:assert/strict'
import { it } from 'node:test'

import {
  normalizeHyperliquidFillResult,
  normalizeTronInternalTransactionResult,
  normalizeTronTransactionResult,
} from './normalized-results.js'

it('keeps Hyperliquid PnL in the quote asset when the fee uses another token', () => {
  const fill = normalizeHyperliquidFillResult({ fee: '-0.25', feeToken: 'HYPE', closedPnl: '-0.0949' })
  assert.equal(fill.fee_unit, 'HYPE')
  assert.equal(fill.closedPnl, '-0.0949')
  assert.equal(fill.closed_pnl_unit, 'quote asset')
})

it('omits fee_unit when feeToken is absent on Hyperliquid fills', () => {
  const fill = normalizeHyperliquidFillResult({ px: '100', fee: '0.1', builderFee: '0.01' })
  assert.equal(fill.price_unit, 'quote asset per base asset')
  assert.equal('fee_unit' in fill, false)
  assert.equal('builder_fee_unit' in fill, false)
})

it('normalizes Tron TriggerSmartContract call_value, recipient, ParticipateAssetIssueContract SUN, and empty-tokenId internals', () => {
  const trigger = normalizeTronTransactionResult({
    hash: '0xabc',
    type: 'TriggerSmartContract',
    parameter: {
      value: {
        owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        contract_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        call_value: 2_500_000,
      },
    },
  })
  assert.equal(trigger.amount_sun, '2500000')
  assert.equal(trigger.amount_trx, '2.5')
  assert.equal(trigger.recipient, '41a614f803b6fd780986a42c78ec9c7f77e6ded13c')
  assert.equal(typeof trigger.recipient_base58, 'string')

  const participate = normalizeTronTransactionResult({
    hash: '0xdef',
    type: 'ParticipateAssetIssueContract',
    parameter: {
      value: {
        owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        to_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
        asset_name: '31303030303031',
        amount: 5_000_000,
      },
    },
  })
  assert.equal(participate.amount_sun, '5000000')
  assert.equal(participate.amount_trx, '5')
  assert.equal(participate.asset_amount, undefined)

  const internal = normalizeTronInternalTransactionResult({
    tx_hash: '0x123',
    internalTransactionIndex: 0,
    callValueInfo: [{ tokenId: '', callValue: 1_500_000 }],
  })
  assert.equal(internal.amount_trx, '1.5')
})
