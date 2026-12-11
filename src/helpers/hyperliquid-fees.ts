import {
  EXACT_DECIMAL_ZERO,
  type ExactDecimal,
  addExactDecimals,
  formatExactDecimal,
  parseExactDecimal,
} from './exact-decimal.js'

export const HYPERLIQUID_FEE_NOTICE =
  'A USD fee total is unavailable for missing, invalid, non-USDC, or numerically unrepresentable fees. Amounts remain grouped by their reported fee tokens without exchange-rate conversion.'

type TokenFeeTotals = {
  amount: ExactDecimal
  invalidFees: number
}

export type HyperliquidFeeAccumulator = {
  byToken: Map<string, TokenFeeTotals>
  unknownTokenFills: number
  invalidFeeFills: number
}

export function createHyperliquidFeeAccumulator(): HyperliquidFeeAccumulator {
  return { byToken: new Map(), unknownTokenFills: 0, invalidFeeFills: 0 }
}

export function accumulateHyperliquidFee(totals: HyperliquidFeeAccumulator, fill: Record<string, unknown>): void {
  const token = typeof fill.feeToken === 'string' && fill.feeToken.trim() !== '' ? fill.feeToken : undefined
  const amount = parseExactDecimal(fill.fee)
  if (!amount) totals.invalidFeeFills += 1
  if (token === undefined) {
    totals.unknownTokenFills += 1
    return
  }
  if (amount && amount.coefficient === 0n && token !== 'USDC') {
    return
  }

  let tokenTotals = totals.byToken.get(token)
  if (!tokenTotals) {
    tokenTotals = { amount: EXACT_DECIMAL_ZERO, invalidFees: 0 }
    totals.byToken.set(token, tokenTotals)
  }
  if (amount) tokenTotals.amount = addExactDecimals(tokenTotals.amount, amount)
  else tokenTotals.invalidFees += 1
}

export function summarizeHyperliquidFees(totals: HyperliquidFeeAccumulator) {
  const feesByToken = [...totals.byToken.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([feeToken, tokenTotals]) => ({
      fee_token: feeToken,
      total_fees: tokenTotals.invalidFees === 0 ? formatExactDecimal(tokenTotals.amount) : null,
    }))
  const usdc = totals.byToken.get('USDC')
  const isEmptyClean = totals.byToken.size === 0 && totals.unknownTokenFills === 0 && totals.invalidFeeFills === 0
  const usdcTotal = isEmptyClean
    ? 0
    : totals.unknownTokenFills === 0 && totals.invalidFeeFills === 0 && totals.byToken.size === 1 && usdc
      ? Number(formatExactDecimal(usdc.amount))
      : Number.NaN
  const usdTotal = Number.isFinite(usdcTotal) ? Number.parseFloat(usdcTotal.toFixed(2)) : null

  return {
    total_fees_usd: usdTotal,
    fees_status: usdTotal === null ? ('unavailable' as const) : ('available' as const),
    fees_by_token: feesByToken,
    unknown_fee_token_fills: totals.unknownTokenFills,
    invalid_fee_fills: totals.invalidFeeFills,
    ...(usdTotal === null ? { fee_notice: HYPERLIQUID_FEE_NOTICE } : {}),
  }
}

export type HyperliquidBuilderFeeAccumulator = HyperliquidFeeAccumulator & {
  presentFills: number
  nonZeroFills: number
}

export function createHyperliquidBuilderFeeAccumulator(): HyperliquidBuilderFeeAccumulator {
  return {
    ...createHyperliquidFeeAccumulator(),
    presentFills: 0,
    nonZeroFills: 0,
  }
}

export function accumulateHyperliquidBuilderFee(
  totals: HyperliquidBuilderFeeAccumulator,
  fill: Record<string, unknown>,
): void {
  if (fill.builderFee === undefined || fill.builderFee === null) return
  if (typeof fill.builderFee === 'string' && fill.builderFee.trim() === '') return
  totals.presentFills += 1
  const token = typeof fill.feeToken === 'string' && fill.feeToken.trim() !== '' ? fill.feeToken : undefined
  const amount = parseExactDecimal(fill.builderFee)
  if (!amount) {
    totals.invalidFeeFills += 1
  } else if (amount.coefficient !== 0n) {
    totals.nonZeroFills += 1
  }
  if (token === undefined) {
    totals.unknownTokenFills += 1
    return
  }
  if (amount && amount.coefficient === 0n && token !== 'USDC') {
    return
  }

  let tokenTotals = totals.byToken.get(token)
  if (!tokenTotals) {
    tokenTotals = { amount: EXACT_DECIMAL_ZERO, invalidFees: 0 }
    totals.byToken.set(token, tokenTotals)
  }
  if (amount) tokenTotals.amount = addExactDecimals(tokenTotals.amount, amount)
  else tokenTotals.invalidFees += 1
}

export function summarizeHyperliquidBuilderFees(totals: HyperliquidBuilderFeeAccumulator) {
  if (totals.presentFills === 0) {
    return {
      builder_fees_usd: 0 as number | null,
      builder_fees_status: 'available' as 'available' | 'unavailable',
      builder_fees_by_token: [] as Array<{ fee_token: string; total_fees: string | null }>,
      builder_fee_fills: 0,
    }
  }

  const summary = summarizeHyperliquidFees(totals)
  return {
    builder_fees_usd: summary.total_fees_usd,
    builder_fees_status: summary.fees_status,
    builder_fees_by_token: summary.fees_by_token,
    builder_fee_fills: totals.nonZeroFills,
  }
}
