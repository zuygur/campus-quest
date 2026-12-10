import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Networks } from '@stellar/stellar-sdk'

const mockKit = vi.hoisted(() => ({
  init: vi.fn(),
  authModal: vi.fn(),
  getNetwork: vi.fn(),
  fetchAddress: vi.fn(),
  signTransaction: vi.fn(),
  disconnect: vi.fn(),
  on: vi.fn(() => vi.fn()),
}))

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: mockKit,
  Networks: {
    TESTNET: 'Test SDF Network ; September 2015',
    PUBLIC: 'Public Global Stellar Network ; September 2015',
  },
  KitEventType: {
    STATE_UPDATED: 'STATE_UPDATE',
    DISCONNECT: 'DISCONNECT',
  },
}))

vi.mock('@creit.tech/stellar-wallets-kit/modules/freighter', () => ({
  FreighterModule: vi.fn(),
}))
vi.mock('@creit.tech/stellar-wallets-kit/modules/albedo', () => ({
  AlbedoModule: vi.fn(),
}))
vi.mock('@creit.tech/stellar-wallets-kit/modules/xbull', () => ({
  xBullModule: vi.fn(),
}))
vi.mock('@creit.tech/stellar-wallets-kit/modules/rabet', () => ({
  RabetModule: vi.fn(),
}))

import {
  connectWallet,
  disconnectWallet,
  signTransaction,
  subscribeToWalletEvents,
  verifyActiveWallet,
} from './wallet'

const TEST_ADDR = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'
const OTHER_ADDR = 'GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK'

describe('wallet reliability', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockKit.getNetwork.mockResolvedValue({
      network: 'TESTNET',
      networkPassphrase: Networks.TESTNET,
    })
    mockKit.fetchAddress.mockResolvedValue({ address: TEST_ADDR })
  })

  it('connects on Testnet and rejects network mismatch', async () => {
    mockKit.authModal.mockResolvedValueOnce({ address: TEST_ADDR })
    await expect(connectWallet()).resolves.toBe(TEST_ADDR)

    mockKit.authModal.mockResolvedValueOnce({ address: TEST_ADDR })
    mockKit.getNetwork.mockResolvedValueOnce({
      network: 'PUBLIC',
      networkPassphrase: Networks.PUBLIC,
    })
    await expect(connectWallet()).rejects.toMatchObject({ code: 'NETWORK_MISMATCH' })
  })

  it('maps user cancellation and unavailable wallet during connect', async () => {
    mockKit.authModal.mockRejectedValueOnce({ code: -4, message: 'Modal closed' })
    await expect(connectWallet()).rejects.toMatchObject({ code: 'USER_REJECTED' })

    mockKit.authModal.mockRejectedValueOnce(new Error('Freighter is not connected'))
    await expect(connectWallet()).rejects.toMatchObject({ code: 'WALLET_UNAVAILABLE' })
  })

  it('detects account mismatch before transaction signing', async () => {
    mockKit.fetchAddress.mockResolvedValueOnce({ address: OTHER_ADDR })
    await expect(verifyActiveWallet(TEST_ADDR)).rejects.toMatchObject({
      code: 'ACCOUNT_MISMATCH',
    })
  })

  it('passes active address to signTransaction and maps signature rejection', async () => {
    mockKit.signTransaction.mockResolvedValueOnce({ signedTxXdr: 'SIGNED_XDR' })
    const res = await signTransaction('RAW_XDR', Networks.TESTNET, TEST_ADDR)
    expect(res.signedTxXdr).toBe('SIGNED_XDR')
    expect(mockKit.signTransaction).toHaveBeenCalledWith('RAW_XDR', {
      networkPassphrase: Networks.TESTNET,
      address: TEST_ADDR,
    })

    mockKit.signTransaction.mockRejectedValueOnce(new Error('User declined signature'))
    await expect(signTransaction('RAW_XDR', Networks.TESTNET, TEST_ADDR)).rejects.toMatchObject({
      code: 'USER_REJECTED',
    })
  })

  it('subscribes to wallet account/network changes and disconnect events', () => {
    const handlers = {}
    const unsubA = vi.fn()
    const unsubB = vi.fn()
    mockKit.on.mockImplementation((type, cb) => {
      handlers[type] = cb
      return type === 'STATE_UPDATE' ? unsubA : unsubB
    })

    const onAccountChange = vi.fn()
    const onNetworkChange = vi.fn()
    const onDisconnect = vi.fn()
    const unsubscribe = subscribeToWalletEvents({
      onAccountChange,
      onNetworkChange,
      onDisconnect,
    })

    handlers.STATE_UPDATE({
      payload: { address: OTHER_ADDR, networkPassphrase: Networks.PUBLIC },
    })
    expect(onNetworkChange).toHaveBeenCalledWith(Networks.PUBLIC)
    expect(onAccountChange).toHaveBeenCalledWith(OTHER_ADDR)

    handlers.DISCONNECT({})
    expect(onDisconnect).toHaveBeenCalledTimes(1)

    unsubscribe()
    expect(unsubA).toHaveBeenCalledTimes(1)
    expect(unsubB).toHaveBeenCalledTimes(1)
  })

  it('disconnectWallet ignores kit errors safely', async () => {
    mockKit.disconnect.mockRejectedValueOnce(new Error('already disconnected'))
    await expect(disconnectWallet()).resolves.toBeUndefined()
  })
})
