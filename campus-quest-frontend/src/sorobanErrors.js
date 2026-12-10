export class AppError extends Error {
  constructor(code, userMessage, { retryable = true, cause } = {}) {
    super(userMessage, cause ? { cause } : undefined)
    this.name = 'AppError'
    this.code = code
    this.userMessage = userMessage
    this.retryable = retryable
  }
}

export function extractErrorMessage(err) {
  if (!err) return ''
  if (typeof err === 'string') return err
  if (err instanceof AppError) return err.userMessage
  if (typeof err.userMessage === 'string' && err.userMessage) return err.userMessage
  if (typeof err.message === 'string' && err.message) return err.message
  if (err.error && typeof err.error.message === 'string') return err.error.message
  return ''
}

export function isUserRejection(err) {
  if (!err) return false
  if (err instanceof AppError && (err.code === 'USER_REJECTED' || err.code === 'RESTORE_REJECTED')) {
    return true
  }
  const msg = extractErrorMessage(err).toLowerCase()
  const code = err?.code ?? err?.error?.code
  if (code === -4) return true
  return (
    msg.includes('reject') ||
    msg.includes('declined') ||
    msg.includes('user denied') ||
    msg.includes('cancelled') ||
    msg.includes('canceled') ||
    msg.includes('closed modal') ||
    msg.includes('modal closed') ||
    msg.includes('abort')
  )
}

export function mapWalletError(err, context = 'connect') {
  if (err instanceof AppError) return err

  const raw = extractErrorMessage(err)
  const lower = raw.toLowerCase()
  const code = err?.code ?? err?.error?.code

  if (isUserRejection(err)) {
    const message =
      context === 'sign'
        ? 'Transaction signature was cancelled in your wallet. Nothing was submitted.'
        : 'Wallet connection was cancelled.'
    return new AppError('USER_REJECTED', message, { cause: err })
  }

  if (
    lower.includes('not installed') ||
    lower.includes('not available') ||
    lower.includes('not detected') ||
    lower.includes('no wallet') ||
    lower.includes('is not connected') ||
    lower.includes('extension')
  ) {
    return new AppError(
      'WALLET_UNAVAILABLE',
      'Wallet extension is unavailable or not installed. Please install or unlock Freighter and try again.',
      { cause: err }
    )
  }

  if (
    code === -3 ||
    lower.includes('not allowed') ||
    lower.includes('request access') ||
    lower.includes('permission') ||
    lower.includes('locked') ||
    lower.includes('please set the wallet') ||
    lower.includes('no wallet has been connected')
  ) {
    return new AppError(
      'WALLET_LOCKED',
      'Wallet session is locked or expired. Please unlock and reconnect your wallet.',
      { cause: err }
    )
  }

  return new AppError(
    'WALLET_ERROR',
    context === 'sign'
      ? 'Could not sign the transaction with your wallet. Please try again.'
      : 'Wallet connection failed. Please check your wallet and try again.',
    { cause: err }
  )
}

export function mapContractError(err, fallback = 'The operation could not be completed. Please try again.') {
  if (err instanceof AppError) return err

  const raw = extractErrorMessage(err)
  const lower = raw.toLowerCase()

  if (isUserRejection(err)) {
    return new AppError(
      'USER_REJECTED',
      'Transaction signature was cancelled in your wallet. Nothing was submitted.',
      { cause: err }
    )
  }

  if (lower.includes('insufficient xlm balance')) {
    return new AppError(
      'INSUFFICIENT_XLM_FEE',
      'Insufficient Testnet XLM balance to cover the transaction fee.',
      { retryable: false, cause: err }
    )
  }

  if (lower.includes('transaction fee too low')) {
    return new AppError(
      'INSUFFICIENT_FEE',
      'Transaction fee was below the network requirement. Please try again.',
      { cause: err }
    )
  }

  if (lower.includes('bad transaction sequence')) {
    return new AppError(
      'TX_BAD_SEQ',
      'Account sequence changed before submission. Please retry.',
      { cause: err }
    )
  }

  if (lower.includes('transaction expired')) {
    return new AppError(
      'TX_EXPIRED',
      'The transaction expired before reaching the network. Please try again.',
      { cause: err }
    )
  }

  if (lower.includes('insufficient balance')) {
    return new AppError(
      'INSUFFICIENT_BALANCE',
      'Insufficient Campus Token balance for this reward.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('quest already completed') ||
    lower.includes('contract error #5') ||
    lower.includes('error(contract, #5)')
  ) {
    return new AppError(
      'QUEST_ALREADY_COMPLETED',
      'You have already completed this quest.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('verifier') && lower.includes('not configured') ||
    lower.includes('contract error #2') ||
    lower.includes('error(contract, #2)')
  ) {
    return new AppError(
      'VERIFIER_NOT_CONFIGURED',
      'Quest verification is not configured on-chain yet. Please contact the organizer.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('voucher expired') ||
    lower.includes('contract error #3') ||
    lower.includes('error(contract, #3)')
  ) {
    return new AppError(
      'VOUCHER_EXPIRED',
      'Your claim voucher expired before confirmation. Please scan the live QR code again.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('invalid voucher signature') ||
    lower.includes('contract error #4') ||
    lower.includes('error(contract, #4)') ||
    lower.includes('verify_sig_ed25519') ||
    lower.includes('error(crypto')
  ) {
    return new AppError(
      'INVALID_VOUCHER_SIGNATURE',
      'Claim voucher signature could not be verified. Please scan a fresh QR code from the organizer.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('quest not found') ||
    lower.includes('contract error #6') ||
    lower.includes('error(contract, #6)')
  ) {
    return new AppError(
      'QUEST_NOT_FOUND',
      'This quest could not be found on-chain.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('invalid quest') ||
    lower.includes('contract error #7') ||
    lower.includes('error(contract, #7)')
  ) {
    return new AppError(
      'INVALID_QUEST',
      'This quest configuration is invalid and cannot be claimed.',
      { retryable: false, cause: err }
    )
  }

  if (lower.includes('reward not found')) {
    return new AppError(
      'REWARD_NOT_FOUND',
      'This reward is no longer available.',
      { retryable: false, cause: err }
    )
  }

  if (lower.includes('quest already exists')) {
    return new AppError(
      'QUEST_EXISTS',
      'A quest with this ID already exists.',
      { retryable: false, cause: err }
    )
  }

  if (lower.includes('reward already exists')) {
    return new AppError(
      'REWARD_EXISTS',
      'A reward with this ID already exists.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('title cannot be empty') ||
    lower.includes('reward amount must be positive') ||
    lower.includes('cost must be positive') ||
    lower.includes('amount must be positive')
  ) {
    return new AppError(
      'INVALID_INPUT',
      'Invalid input values. Please check the title and positive numeric amounts.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('minter not set') ||
    lower.includes('not initialized') ||
    lower.includes('contract error #1') ||
    lower.includes('error(contract, #1)')
  ) {
    return new AppError(
      'CONTRACT_NOT_CONFIGURED',
      'Contract configuration is incomplete on-chain. Please contact the administrator.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('unauthorized') ||
    lower.includes('not authorized') ||
    lower.includes('require_auth') ||
    lower.includes('missing signature') ||
    lower.includes('invalid action') ||
    lower.includes('invalidauth') ||
    lower.includes('auth failed')
  ) {
    return new AppError(
      'UNAUTHORIZED',
      'This action is not authorized for the connected wallet.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('account not found') ||
    (lower.includes('not found') && lower.includes('account')) ||
    err?.response?.status === 404
  ) {
    return new AppError(
      'ACCOUNT_NOT_FUNDED',
      'Your Stellar Testnet account was not found. Please fund it with Testnet XLM and try again.',
      { retryable: false, cause: err }
    )
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network error') ||
    lower.includes('networkerror') ||
    lower.includes('econn') ||
    lower.includes('etimedout') ||
    lower.includes('timeout') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504')
  ) {
    return new AppError(
      'NETWORK_ERROR',
      'Unable to reach Stellar Testnet RPC. Please check your connection and try again.',
      { cause: err }
    )
  }

  return new AppError('CONTRACT_ERROR', fallback, { cause: err })
}

const U64_MAX = (1n << 64n) - 1n

export function parseU64Input(value, label = 'ID') {
  if (typeof value === 'bigint') {
    if (value < 0n || value > U64_MAX) {
      throw new AppError('INVALID_INPUT', `${label} must be a non-negative whole number.`, {
        retryable: false,
      })
    }
    return value
  }

  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
      throw new AppError('INVALID_INPUT', `${label} must be a non-negative whole number.`, {
        retryable: false,
      })
    }
    return BigInt(value)
  }

  const trimmed = String(value ?? '').trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new AppError('INVALID_INPUT', `${label} must be a non-negative whole number.`, {
      retryable: false,
    })
  }

  const parsed = BigInt(trimmed)
  if (parsed > U64_MAX) {
    throw new AppError('INVALID_INPUT', `${label} is too large.`, { retryable: false })
  }
  return parsed
}

export function parsePositiveI128Input(value, label = 'Amount') {
  let parsed
  if (typeof value === 'bigint') {
    parsed = value
  } else if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new AppError('INVALID_INPUT', `${label} must be a positive whole number.`, {
        retryable: false,
      })
    }
    parsed = BigInt(value)
  } else {
    const trimmed = String(value ?? '').trim()
    if (!/^\d+$/.test(trimmed)) {
      throw new AppError('INVALID_INPUT', `${label} must be a positive whole number.`, {
        retryable: false,
      })
    }
    parsed = BigInt(trimmed)
  }

  if (parsed <= 0n) {
    throw new AppError('INVALID_INPUT', `${label} must be greater than zero.`, {
      retryable: false,
    })
  }

  return parsed
}
