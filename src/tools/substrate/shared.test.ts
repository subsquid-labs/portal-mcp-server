import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { flattenSubstrateCalls, flattenSubstrateEvents, getSubstrateCallSortKey } from './shared.js'

describe('substrate shared flattening and sorting', () => {
  const multiExtrinsicBlock = {
    header: { number: 100, hash: '0xblock100', timestamp: 1_700_000_000_000 },
    extrinsics: [
      { index: 1, success: true },
      { index: 2, success: true },
    ],
    calls: [
      { extrinsicIndex: 1, address: [], name: 'Utility.batch', success: true },
      { extrinsicIndex: 1, address: [0], name: 'Balances.transferKeepAlive', success: true },
      { extrinsicIndex: 2, address: [], name: 'Staking.bond', success: true },
      { extrinsicIndex: 2, address: [0], name: 'System.remark', success: true },
    ],
    events: [
      { index: 0, extrinsicIndex: 1, callAddress: [], name: 'Utility.BatchCompleted' },
      { index: 1, extrinsicIndex: 1, callAddress: [0], name: 'Balances.Transfer' },
      { index: 2, extrinsicIndex: 2, callAddress: [], name: 'Staking.Bonded' },
    ],
  }

  it('scopes call, call_stack, subcalls, and events by extrinsicIndex', () => {
    const events = flattenSubstrateEvents([multiExtrinsicBlock], {
      include_extrinsic: true,
      include_call: true,
      include_stack: true,
    })

    const transferEvent = events.find((event) => event.name === 'Balances.Transfer')
    assert.equal((transferEvent?.call as { name?: string })?.name, 'Balances.transferKeepAlive')
    assert.deepEqual(
      ((transferEvent?.call_stack as Array<{ name?: string }>) ?? []).map((entry) => entry.name),
      ['Utility.batch'],
    )

    const bondedEvent = events.find((event) => event.name === 'Staking.Bonded')
    assert.equal((bondedEvent?.call as { name?: string })?.name, 'Staking.bond')

    const calls = flattenSubstrateCalls([multiExtrinsicBlock], {
      include_subcalls: true,
      include_extrinsic: true,
      include_stack: true,
      include_events: true,
      call_names: ['Utility.batch'],
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.name, 'Utility.batch')
    assert.deepEqual(
      ((calls[0]?.subcalls as Array<{ name?: string }>) ?? []).map((entry) => entry.name),
      ['Balances.transferKeepAlive'],
    )
    assert.deepEqual(
      ((calls[0]?.events as Array<{ name?: string }>) ?? []).map((entry) => entry.name),
      ['Utility.BatchCompleted'],
    )
  })

  it('sorts calls numerically by extrinsicIndex and call address path', () => {
    const items = [
      { extrinsicIndex: 10, address: [] },
      { extrinsicIndex: 2, address: [10] },
      { extrinsicIndex: 2, address: [2] },
      { extrinsicIndex: 2, address: [] },
    ]
    const ordered = items
      .slice()
      .sort((left, right) => getSubstrateCallSortKey(left).localeCompare(getSubstrateCallSortKey(right)))

    assert.deepEqual(ordered, [
      { extrinsicIndex: 2, address: [] },
      { extrinsicIndex: 2, address: [2] },
      { extrinsicIndex: 2, address: [10] },
      { extrinsicIndex: 10, address: [] },
    ])
  })
})
