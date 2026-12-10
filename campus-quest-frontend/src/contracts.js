import {
  Account,
  Contract,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  humanizeEvents,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk'
import { signTransaction, verifyActiveWallet } from './wallet'
import { AppError, isUserRejection, mapContractError } from './sorobanErrors'

export const TOKEN_ID = 'CCEFBQAXYQCHVQOZNH67T56XCLH37HDUQATSDY7FLBHTRI5LJRCQSKKP'
export const QUEST_ID = 'CDQA6Y5IQ526AW6WVW7K6RHU3HRQB7WQJ5N5VEZXSNWU73FKQ6DKAVXY'

// Kept unchanged pending explicit approval of the fee strategy.
export const DEFAULT_TX_FEE = '1000000'
// 90s timeBounds accommodates wallet approval latency plus Testnet ledger finality;
// RPC confirmation polling itself remains bounded at 30s / 20 attempts.
export const TX_TIMEOUT_SECONDS = 90
const DEFAULT_POLL_ATTEMPTS = 20
const DEFAULT_POLL_INTERVAL_MS = 1500
const DEFAULT_POLL_TIMEOUT_MS = 30_000

const defaultRpcServer = new rpc.Server('https://soroban-testnet.stellar.org')

function collectReadableValues(value, out) {
  if (value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed) out.push(trimmed)
    return
  }
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    out.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectReadableValues(item, out)
    }
    return
  }
  if (typeof value === 'object') {
    if (value.type === 'contract' && value.code !== undefined) {
      out.push(`contract error #${value.code}`)
      return
    }
    if (value.type === 'system' && value.value) {
      out.push(`system error ${value.value}`)
      return
    }
    for (const val of Object.values(value)) {
      collectReadableValues(val, out)
    }
  }
}

function decodeTxResultCode(txResult) {
  try {
    const codeName = txResult?.result?.()?.switch?.()?.name
    switch (codeName) {
      case 'txInsufficientBalance':
        return 'insufficient xlm balance'
      case 'txInsufficientFee':
        return 'transaction fee too low'
      case 'txBadSeq':
        return 'bad transaction sequence'
      case 'txBadAuth':
      case 'txBadAuthExtra':
        return 'unauthorized bad auth'
      case 'txTooLate':
        return 'transaction expired'
      default:
        return codeName ? String(codeName) : ''
    }
  } catch {
    return ''
  }
}

function decodeEventsList(events, parts) {
  if (!Array.isArray(events)) return
  for (const evt of events) {
    if (!evt) continue
    if (typeof evt === 'string') {
      parts.push(evt)
      continue
    }
    try {
      const [decoded] = humanizeEvents([evt])
      if (decoded) {
        collectReadableValues(decoded.topics, parts)
        collectReadableValues(decoded.data, parts)
      }
    } catch {
      // Ignore malformed/unsupported XDR diagnostic events rather than leaking raw objects.
    }
  }
}

export function extractFailureDetail(txResponse) {
  const parts = []
  if (txResponse?.error) {
    parts.push(String(txResponse.error))
  }

  const resultCode =
    decodeTxResultCode(txResponse?.errorResult) || decodeTxResultCode(txResponse?.resultXdr)
  if (resultCode) {
    parts.push(resultCode)
  }

  decodeEventsList(txResponse?.diagnosticEventsXdr, parts)
  decodeEventsList(txResponse?.diagnosticEvents, parts)

  return parts.join(' ')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function cloneAccount(account) {
  return new Account(account.accountId(), account.sequenceNumber())
}

function buildContractInvokeTx(sourceAccount, contractId, method, args) {
  const contract = new Contract(contractId)
  const operation = contract.call(method, ...args)

  return new TransactionBuilder(cloneAccount(sourceAccount), {
    fee: DEFAULT_TX_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build()
}

function buildRestoreTx(sourceAccount, restorePreamble) {
  const sorobanData =
    restorePreamble.transactionData instanceof SorobanDataBuilder
      ? restorePreamble.transactionData.build()
      : restorePreamble.transactionData

  return new TransactionBuilder(cloneAccount(sourceAccount), {
    fee: DEFAULT_TX_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .setSorobanData(sorobanData)
    .addOperation(Operation.restoreFootprint({}))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build()
}

function assertSignedBySource(signedResult, signedTransaction, expectedAddress) {
  if (signedResult?.signerAddress && signedResult.signerAddress !== expectedAddress) {
    throw new AppError(
      'ACCOUNT_MISMATCH',
      'Transaction was signed by a different wallet account. Nothing was submitted.',
      { retryable: false }
    )
  }
  if (signedTransaction?.source && signedTransaction.source !== expectedAddress) {
    throw new AppError(
      'ACCOUNT_MISMATCH',
      'Signed transaction source account does not match the connected wallet. Nothing was submitted.',
      { retryable: false }
    )
  }
}

function getTxHashFromSend(sendResponse, signedTransaction) {
  if (sendResponse?.hash) return sendResponse.hash
  try {
    return signedTransaction?.hash?.()?.toString('hex') || ''
  } catch {
    return ''
  }
}

async function submitAndConfirm(
  signedTransaction,
  {
    rpcServer,
    pollAttempts,
    pollIntervalMs,
    pollTimeoutMs,
    sleepFn,
    nowFn,
    onStatus,
    isRestore = false,
  }
) {
  if (!isRestore) {
    onStatus?.('submitting')
  }

  const sendResponse = await rpcServer.sendTransaction(signedTransaction)

  if (sendResponse.status === 'TRY_AGAIN_LATER') {
    throw new AppError(
      isRestore ? 'RESTORE_FAILED' : 'TX_TRY_AGAIN_LATER',
      'The Soroban network is busy right now. Please try again in a few seconds.'
    )
  }

  if (sendResponse.status === 'ERROR') {
    const detail = extractFailureDetail(sendResponse)
    if (isRestore) {
      throw new AppError(
        'RESTORE_FAILED',
        'Could not restore expired on-chain state before executing your request. Please try again.'
      )
    }
    throw mapContractError(
      new Error(detail || 'Transaction submission failed'),
      'Transaction was rejected by the Stellar network.'
    )
  }

  const txHash = getTxHashFromSend(sendResponse, signedTransaction)

  if (sendResponse.status === 'DUPLICATE' && !txHash) {
    throw new AppError(
      isRestore ? 'RESTORE_FAILED' : 'TX_DUPLICATE',
      'This transaction was already submitted. Please refresh and check your state before retrying.'
    )
  }

  if (!isRestore) {
    onStatus?.('confirming')
  }

  const pollStart = nowFn()
  let txResponse = null
  let attempts = 0

  while (attempts < pollAttempts) {
    attempts += 1
    try {
      txResponse = await rpcServer.getTransaction(txHash)
      if (txResponse.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
        break
      }
    } catch {
      // Transient RPC/network errors during polling should not abandon a submitted transaction.
      txResponse = null
    }

    if (attempts >= pollAttempts || nowFn() - pollStart >= pollTimeoutMs) {
      break
    }
    await sleepFn(pollIntervalMs)
  }

  if (!txResponse || txResponse.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    if (isRestore) {
      throw new AppError(
        'RESTORE_TIMEOUT',
        'State restoration status is currently unknown because confirmation timed out. It may still confirm—please wait and refresh before retrying.'
      )
    }
    throw new AppError(
      'TX_TIMEOUT',
      'Transaction status is currently unknown because confirmation timed out on Stellar Testnet. It may still confirm—please refresh before retrying to avoid duplicate submissions.'
    )
  }

  if (txResponse.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    if (isRestore) {
      throw new AppError(
        'RESTORE_FAILED',
        'Could not restore expired on-chain state before executing your request. Please try again.'
      )
    }
    const detail = extractFailureDetail(txResponse)
    throw mapContractError(
      new Error(detail || 'Contract call did not succeed on the network.'),
      'The transaction failed on the Stellar network.'
    )
  }

  return { hash: txHash, txResponse }
}

async function executeRestoreFlow(
  sourceAccount,
  restorePreamble,
  sourceAddress,
  { rpcServer, signFn, pollAttempts, pollIntervalMs, pollTimeoutMs, sleepFn, nowFn, onStatus }
) {
  onStatus?.('restoring')

  const restoreTx = buildRestoreTx(sourceAccount, restorePreamble)

  let signedRestore
  try {
    signedRestore = await signFn(restoreTx.toXDR(), Networks.TESTNET, sourceAddress)
  } catch (err) {
    if (isUserRejection(err)) {
      throw new AppError(
        'RESTORE_REJECTED',
        'State restoration signature was cancelled. Your original action was not submitted.',
        { cause: err }
      )
    }
    throw err
  }

  const signedRestoreTx = TransactionBuilder.fromXDR(
    signedRestore.signedTxXdr,
    Networks.TESTNET
  )
  assertSignedBySource(signedRestore, signedRestoreTx, sourceAddress)

  return submitAndConfirm(signedRestoreTx, {
    rpcServer,
    pollAttempts,
    pollIntervalMs,
    pollTimeoutMs,
    sleepFn,
    nowFn,
    onStatus,
    isRestore: true,
  })
}

export async function callContract(contractId, method, args, sourceAddress, options = {}) {
  const {
    onStatus,
    rpcServer = defaultRpcServer,
    signFn = signTransaction,
    verifyWalletFn = verifyActiveWallet,
    pollAttempts = DEFAULT_POLL_ATTEMPTS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    pollTimeoutMs = DEFAULT_POLL_TIMEOUT_MS,
    sleepFn = sleep,
    nowFn = () => Date.now(),
  } = options

  try {
    await verifyWalletFn(sourceAddress)

    onStatus?.('preparing')

    let sourceAccount = await rpcServer.getAccount(sourceAddress)
    let builtTransaction = buildContractInvokeTx(sourceAccount, contractId, method, args)

    let simResponse = await rpcServer.simulateTransaction(builtTransaction)

    if (rpc.Api.isSimulationError(simResponse)) {
      throw mapContractError(new Error(simResponse.error || 'Simulation failed'))
    }

    if (rpc.Api.isSimulationRestore(simResponse)) {
      await executeRestoreFlow(sourceAccount, simResponse.restorePreamble, sourceAddress, {
        rpcServer,
        signFn,
        pollAttempts,
        pollIntervalMs,
        pollTimeoutMs,
        sleepFn,
        nowFn,
        onStatus,
      })

      // Reload account sequence number after restoration tx and re-simulate the original invocation.
      onStatus?.('preparing')
      sourceAccount = await rpcServer.getAccount(sourceAddress)
      builtTransaction = buildContractInvokeTx(sourceAccount, contractId, method, args)
      simResponse = await rpcServer.simulateTransaction(builtTransaction)

      if (rpc.Api.isSimulationError(simResponse)) {
        throw mapContractError(new Error(simResponse.error || 'Simulation failed'))
      }

      if (rpc.Api.isSimulationRestore(simResponse)) {
        throw new AppError(
          'RESTORE_FAILED',
          'Required on-chain state is still archived after restoration. Please try again.'
        )
      }
    }

    const preparedTransaction = rpc.assembleTransaction(builtTransaction, simResponse).build()

    // Re-verify active wallet account and network right before requesting the main signature.
    await verifyWalletFn(sourceAddress)

    onStatus?.('awaiting_signature')
    const signedResult = await signFn(preparedTransaction.toXDR(), Networks.TESTNET, sourceAddress)

    const signedTransaction = TransactionBuilder.fromXDR(
      signedResult.signedTxXdr,
      Networks.TESTNET
    )
    assertSignedBySource(signedResult, signedTransaction, sourceAddress)

    const { hash } = await submitAndConfirm(signedTransaction, {
      rpcServer,
      pollAttempts,
      pollIntervalMs,
      pollTimeoutMs,
      sleepFn,
      nowFn,
      onStatus,
      isRestore: false,
    })

    onStatus?.('confirmed')
    return { hash }
  } catch (err) {
    onStatus?.('failed')
    throw mapContractError(err)
  }
}

export async function readContract(contractId, method, args, sourceAddress, options = {}) {
  const { rpcServer = defaultRpcServer } = options

  try {
    const sourceAccount = new Account(sourceAddress, '0')
    const builtTransaction = buildContractInvokeTx(sourceAccount, contractId, method, args)

    const simulated = await rpcServer.simulateTransaction(builtTransaction)

    if (rpc.Api.isSimulationError(simulated)) {
      throw mapContractError(
        new Error(simulated.error || 'Simulation failed'),
        'Could not read data from the smart contract.'
      )
    }

    if (simulated.result?.retval) {
      return scValToNative(simulated.result.retval)
    }

    throw new AppError('SIMULATION_ERROR', 'Contract query returned no result.')
  } catch (err) {
    throw mapContractError(err, 'Could not read data from the smart contract.')
  }
}
