import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildPercentileSummary, calculatePercentile } from './statistics.js'

describe('calculatePercentile', () => {
  it('computes exact integer percentiles without float floor drift', () => {
    const values = Array.from({ length: 101 }, (_, index) => (index < 57 ? index : 1000))
    assert.equal(calculatePercentile(values, 29), 29)
    assert.equal(calculatePercentile(values, 57), 1000)
    assert.equal(calculatePercentile(values, 58), 1000)
  })

  it('avoids safe-integer overflow when interpolating across signed bounds', () => {
    const values = [-5_000_000_000_000_000, 5_000_000_000_000_000]
    assert.equal(calculatePercentile(values, 50), 0)
    assert.equal(calculatePercentile(values, 75), 2_500_000_000_000_000)
  })

  it('ignores non-finite values and returns undefined when none remain', () => {
    assert.equal(calculatePercentile([Number.NaN, 10, Number.POSITIVE_INFINITY, 20, 30], 50), 20)
    assert.equal(calculatePercentile([Number.NaN, Number.NEGATIVE_INFINITY], 50), undefined)
    assert.equal(buildPercentileSummary([Number.NaN]), undefined)
  })
})
