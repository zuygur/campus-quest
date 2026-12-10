import {
  KitEventType,
  StellarWalletsKit,
  Networks as WalletKitNetworks,
} from '@creit.tech/stellar-wallets-kit'
import { FreighterModule } from '@creit.tech/stellar-wallets-kit/modules/freighter'
import { AlbedoModule } from '@creit.tech/stellar-wallets-kit/modules/albedo'
import { xBullModule } from '@creit.tech/stellar-wallets-kit/modules/xbull'
import { RabetModule } from '@creit.tech/stellar-wallets-kit/modules/rabet'
import { Networks } from '@stellar/stellar-sdk'
import { AppError, mapWalletError } from './sorobanErrors'

StellarWalletsKit.init({
  network: WalletKitNetworks.TESTNET,
  modules: [
    new FreighterModule(),
    new AlbedoModule(),
    new xBullModule(),
    new RabetModule(),
  ],
})

export async function assertTestnetNetwork() {
  try {
    const net = await StellarWalletsKit.getNetwork()
    if (net?.networkPassphrase && net.networkPassphrase !== Networks.TESTNET) {
      throw new AppError(
        'NETWORK_MISMATCH',
        'Your wallet is connected to the wrong Stellar network. Please switch to Stellar Testnet and try again.',
        { retryable: false }
      )
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    // Some wallet extensions do not expose getNetwork until an account is active;
    // only fail hard on explicit network mismatch or unavailable wallet.
    const mapped = mapWalletError(err, 'connect')
    if (mapped.code === 'WALLET_UNAVAILABLE' || mapped.code === 'WALLET_LOCKED') {
      throw mapped
    }
  }
}

export async function verifyActiveWallet(expectedAddress) {
  await assertTestnetNetwork()

  if (!expectedAddress) {
    throw new AppError('WALLET_LOCKED', 'Please connect your wallet first.')
  }

  try {
    const res = await StellarWalletsKit.fetchAddress()
    if (res?.address && res.address !== expectedAddress) {
      throw new AppError(
        'ACCOUNT_MISMATCH',
        'Your active wallet account changed. Please switch back or reconnect your wallet.',
        { retryable: false }
      )
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    throw mapWalletError(err, 'sign')
  }
}

export async function connectWallet() {
  try {
    const { address } = await StellarWalletsKit.authModal()
    if (!address) {
      throw new AppError(
        'WALLET_LOCKED',
        'No wallet address was returned. Please unlock your wallet and try again.'
      )
    }
    await assertTestnetNetwork()
    return address
  } catch (err) {
    throw mapWalletError(err, 'connect')
  }
}

export async function disconnectWallet() {
  try {
    await StellarWalletsKit.disconnect()
  } catch {
    // Ignore errors when wallet session is already closed.
  }
}

export async function signTransaction(xdr, networkPassphrase = Networks.TESTNET, address) {
  try {
    const opts = { networkPassphrase }
    if (address) {
      opts.address = address
    }
    const result = await StellarWalletsKit.signTransaction(xdr, opts)
    if (!result?.signedTxXdr) {
      throw new AppError(
        'WALLET_ERROR',
        'Your wallet did not return a signed transaction.'
      )
    }
    return result
  } catch (err) {
    throw mapWalletError(err, 'sign')
  }
}

export function subscribeToWalletEvents({
  onAccountChange,
  onNetworkChange,
  onDisconnect,
} = {}) {
  const unsubState = StellarWalletsKit.on(KitEventType.STATE_UPDATED, (event) => {
    const payload = event?.payload
    if (!payload) return
    if (payload.networkPassphrase && payload.networkPassphrase !== Networks.TESTNET) {
      onNetworkChange?.(payload.networkPassphrase)
    }
    if (payload.address !== undefined) {
      onAccountChange?.(payload.address)
    }
  })

  const unsubDisconnect = StellarWalletsKit.on(KitEventType.DISCONNECT, () => {
    onDisconnect?.()
  })

  return () => {
    unsubState?.()
    unsubDisconnect?.()
  }
}
