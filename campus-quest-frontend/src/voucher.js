import { Networks } from '@stellar/stellar-sdk'
import { AppError, mapWalletError } from './sorobanErrors'
import { signTransaction, verifyActiveWallet } from './wallet'

export const QR_REFRESH_INTERVAL_MS = 15_000
export const QR_LIFETIME_SECONDS = 45
const API_REQUEST_TIMEOUT_MS = 8000

export function isVoucherClaimEnabled(env = import.meta.env) {
  const raw = String(env?.VITE_ENABLE_VOUCHER_CLAIM ?? 'false').trim().toLowerCase()
  return raw === 'true'
}

export function getQuestAbiMode(env = import.meta.env) {
  return isVoucherClaimEnabled(env) ? 'voucher' : 'legacy'
}

export function parseClaimInput(rawInput) {
  if (typeof rawInput !== 'string') return null
  const trimmed = rawInput.trim()
  if (!trimmed) return null

  if (trimmed.includes('://') || trimmed.startsWith('/?') || trimmed.startsWith('?')) {
    try {
      const url = trimmed.includes('://')
        ? new URL(trimmed)
        : new URL(trimmed, 'https://campus-quest.local')
      return parseClaimParamsFromSearch(url.search)
    } catch {
      return null
    }
  }

  if (/^[A-Za-z0-9_-]{10,512}\.[A-Za-z0-9_-]{10,512}$/.test(trimmed)) {
    return { questId: null, qrToken: trimmed }
  }

  return null
}

export function parseClaimParamsFromSearch(search) {
  if (typeof search !== 'string' || !search.trim()) return null
  try {
    const params = new URLSearchParams(search)
    const rawQuest = params.get('claimQuest')
    const rawQr = params.get('qr')
    if (!rawQuest || !rawQr) return null

    const trimmedQuest = rawQuest.trim()
    const trimmedQr = rawQr.trim()
    if (!/^\d+$/.test(trimmedQuest)) return null
    const questId = Number(trimmedQuest)
    if (!Number.isSafeInteger(questId) || questId < 0) return null
    if (!trimmedQr || trimmedQr.length > 512) return null

    return { questId, qrToken: trimmedQr }
  } catch {
    return null
  }
}

export function buildClaimUrl(origin, questId, qrToken) {
  const base = origin || 'https://campus-quest.local'
  const url = new URL(base)
  url.searchParams.set('claimQuest', String(questId))
  url.searchParams.set('qr', qrToken)
  return url.toString()
}

async function fetchApiJson(
  url,
  body,
  { fetchFn = globalThis.fetch, signal, credentials = 'same-origin' } = {}
) {
  const controller = new AbortController()
  const abortFromCaller = () => controller.abort()
  signal?.addEventListener?.('abort', abortFromCaller, { once: true })
  const timeoutId = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS)

  try {
    const response = await fetchFn(url, {
      method: 'POST',
      credentials,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    let data = null
    try {
      data = await response.json()
    } catch {
      data = null
    }

    return { response, data }
  } catch (err) {
    if (err?.name === 'AbortError' && signal?.aborted) {
      throw new AppError('REQUEST_ABORTED', 'Request was cancelled.')
    }
    throw new AppError(
      'API_UNAVAILABLE',
      'Verification service is temporarily unavailable. Please try again.',
      { cause: err }
    )
  } finally {
    clearTimeout(timeoutId)
    signal?.removeEventListener?.('abort', abortFromCaller)
  }
}

export async function authenticateOrganizerSession(
  walletAddress,
  {
    fetchFn = globalThis.fetch,
    verifyWalletFn = verifyActiveWallet,
    signFn = signTransaction,
  } = {}
) {
  await verifyWalletFn(walletAddress)

  const { response: chRes, data: chData } = await fetchApiJson(
    '/api/organizer/challenge',
    { walletAddress },
    { fetchFn }
  )

  if (!chRes.ok) {
    if (chRes.status === 403) {
      throw new AppError(
        'ORGANIZER_UNAUTHORIZED',
        'This wallet address is not authorized as an event organizer.',
        { retryable: false }
      )
    }
    if (chRes.status === 429) {
      throw new AppError(
        'RATE_LIMITED',
        'Too many organizer login attempts. Please wait a moment and try again.'
      )
    }
    throw new AppError(
      'API_UNAVAILABLE',
      chData?.error || 'Could not start organizer authentication.'
    )
  }

  if (!chData || typeof chData.challengeXdr !== 'string' || !chData.challengeXdr.trim()) {
    throw new AppError('API_ERROR', 'Server returned an invalid login challenge.')
  }

  await verifyWalletFn(walletAddress)
  let signedResult
  try {
    signedResult = await signFn(chData.challengeXdr, Networks.TESTNET, walletAddress)
  } catch (err) {
    throw err instanceof AppError ? err : mapWalletError(err, 'sign')
  }
  if (signedResult?.signerAddress && signedResult.signerAddress !== walletAddress) {
    throw new AppError(
      'ACCOUNT_MISMATCH',
      'Organizer challenge was signed by a different wallet account.',
      { retryable: false }
    )
  }

  await verifyWalletFn(walletAddress)

  const { response: sessRes, data: sessData } = await fetchApiJson(
    '/api/organizer/session',
    { challengeXdr: signedResult.signedTxXdr },
    { fetchFn }
  )

  if (!sessRes.ok) {
    if (sessRes.status === 403) {
      throw new AppError(
        'ORGANIZER_UNAUTHORIZED',
        'This wallet address is not authorized as an event organizer.',
        { retryable: false }
      )
    }
    if (sessRes.status === 401) {
      throw new AppError(
        'SESSION_AUTH_FAILED',
        sessData?.error || 'Organizer login challenge expired or failed verification.'
      )
    }
    if (sessRes.status === 429) {
      throw new AppError(
        'RATE_LIMITED',
        'Too many organizer login attempts. Please wait a moment and try again.'
      )
    }
    throw new AppError(
      'API_UNAVAILABLE',
      sessData?.error || 'Could not establish organizer session.'
    )
  }

  if (
    !sessData?.authenticated ||
    sessData.organizerAddress !== walletAddress ||
    !Number.isSafeInteger(sessData.expiresAt)
  ) {
    throw new AppError('API_ERROR', 'Server returned an invalid organizer session.')
  }

  return {
    organizerAddress: sessData.organizerAddress,
    expiresAt: sessData.expiresAt,
  }
}

export async function fetchOrganizerQrToken(
  questId,
  { fetchFn = globalThis.fetch, signal } = {}
) {
  const { response, data } = await fetchApiJson(
    '/api/qr-token',
    { questId: Number(questId) },
    { fetchFn, signal }
  )

  if (!response.ok) {
    if (response.status === 401) {
      throw new AppError(
        'ORGANIZER_SESSION_EXPIRED',
        'Your organizer session has expired. Please authenticate again.',
        { retryable: false }
      )
    }
    if (response.status === 403) {
      throw new AppError(
        'ORGANIZER_UNAUTHORIZED',
        'Organizer access is unauthorized or has been revoked.',
        { retryable: false }
      )
    }
    if (response.status === 429) {
      throw new AppError(
        'RATE_LIMITED',
        'QR token refresh rate limit reached. Please pause and retry shortly.'
      )
    }
    throw new AppError(
      'API_UNAVAILABLE',
      data?.error || 'Could not fetch rotating QR token.'
    )
  }

  if (
    !data ||
    typeof data.qrToken !== 'string' ||
    !data.qrToken.trim() ||
    !Number.isSafeInteger(data.expiresAt) ||
    !Number.isSafeInteger(data.issuedAt)
  ) {
    throw new AppError('API_ERROR', 'Server returned a malformed QR token payload.')
  }

  return {
    qrToken: data.qrToken,
    questId: data.questId,
    issuedAt: data.issuedAt,
    expiresAt: data.expiresAt,
  }
}

export async function requestQuestVoucher(
  questId,
  studentAddress,
  qrToken,
  { fetchFn = globalThis.fetch, signal, nowFn = () => Date.now() } = {}
) {
  const { response, data } = await fetchApiJson(
    '/api/issue-voucher',
    {
      questId: Number(questId),
      studentAddress,
      qrToken,
    },
    { fetchFn, signal }
  )

  if (!response.ok) {
    const code = data?.code
    if (response.status === 410 || code === 'QR_EXPIRED') {
      throw new AppError(
        'QR_EXPIRED',
        'This event QR code has expired. Please scan the live QR code.',
        { retryable: false }
      )
    }
    if (response.status === 403 || code === 'INVALID_QR') {
      throw new AppError(
        'INVALID_QR',
        'This event QR code is invalid. Please scan the live QR code displayed by the organizer.',
        { retryable: false }
      )
    }
    if (code === 'QUEST_MISMATCH') {
      throw new AppError(
        'QUEST_MISMATCH',
        'This QR code is for a different quest.',
        { retryable: false }
      )
    }
    if (response.status === 409 || code === 'ALREADY_COMPLETED') {
      throw new AppError(
        'QUEST_ALREADY_COMPLETED',
        'You have already completed this quest.',
        { retryable: false }
      )
    }
    if (response.status === 429) {
      throw new AppError(
        'RATE_LIMITED',
        'Too many claim requests right now. Please wait a moment and try again.'
      )
    }
    throw new AppError(
      'VOUCHER_UNAVAILABLE',
      data?.error || 'Could not issue a claim voucher. Please try again.'
    )
  }

  const expiresAt = data?.expiresAt
  const signatureHex = data?.signatureHex
  if (
    !Number.isSafeInteger(expiresAt) ||
    typeof signatureHex !== 'string' ||
    !/^[0-9a-fA-F]{128}$/.test(signatureHex)
  ) {
    throw new AppError(
      'INVALID_VOUCHER_RESPONSE',
      'Verification service returned a malformed voucher response.',
      { retryable: false }
    )
  }

  const nowSec = Math.floor(nowFn() / 1000)
  if (expiresAt <= nowSec) {
    throw new AppError(
      'VOUCHER_EXPIRED',
      'Issued claim voucher is already expired. Please scan the live QR code again.',
      { retryable: false }
    )
  }

  return {
    expiresAt,
    signatureHex: signatureHex.toLowerCase(),
  }
}
