import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getTokenListChainForDataset } from './entity-resolution.js'

describe('entity-resolution token list chain mapping', () => {
  it('maps EVM, Solana, and Tron datasets to CoinGecko token-list chains', () => {
    assert.equal(getTokenListChainForDataset('ethereum-mainnet'), 'ethereum')
    assert.equal(getTokenListChainForDataset('base-mainnet'), 'base')
    assert.equal(getTokenListChainForDataset('solana-mainnet'), 'solana')
    assert.equal(getTokenListChainForDataset('tron-mainnet'), 'tron')
  })

  it('returns undefined for chains without a CoinGecko token list or EVM/non-EVM testnets', () => {
    assert.equal(getTokenListChainForDataset('bitcoin-mainnet'), undefined)
    assert.equal(getTokenListChainForDataset('polkadot'), undefined)
    assert.equal(getTokenListChainForDataset('solana-devnet'), undefined)
    assert.equal(getTokenListChainForDataset('tron-shasta'), undefined)
    assert.equal(getTokenListChainForDataset('tron-nile'), undefined)
    assert.equal(getTokenListChainForDataset('ethereum-sepolia'), undefined)
    assert.equal(getTokenListChainForDataset('base-sepolia'), undefined)
    assert.equal(getTokenListChainForDataset('arbitrum-sepolia'), undefined)
    assert.equal(getTokenListChainForDataset('optimism-sepolia'), undefined)
    assert.equal(getTokenListChainForDataset('polygon-amoy'), undefined)
  })
})
