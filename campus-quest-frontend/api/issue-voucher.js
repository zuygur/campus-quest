import { StrKey } from '@stellar/stellar-sdk'
import {
  getQrHmacSecret,
  resolveNetworkPassphrase,
  verifyQrToken,
} from './_organizerAuth.js'
import {
  createRateLimiter,
  enforcePrechecks,
  parseQuestId,
} from './_security.js'
import {
  VOUCHER_TTL_SECONDS,
  getVerifierKeypair,
  precheckHasCompletedQuest,
  resolveQuestContractId,
  signClaimVoucher,
} from './_voucher.js'

const defaultLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequestsPerIp: 15,
  globalMaxRequests: 120,
})

export function resetIssueVoucherRateLimit() {
  defaultLimiter.reset()
}

export default async function handler(req, res, options = {}) {
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now()
  const nowSec = Math.floor(nowMs / 1000)

  const precheck = enforcePrechecks(req, res, {
    rateLimiter: defaultLimiter,
    now: nowMs,
    maxBytes: 8 * 1024,
    options,
  })
  if (!precheck.ok) return

  const questId = parseQuestId(precheck.body.questId)
  if (questId === null) {
    return res.status(400).json({ error: 'Valid non-negative questId is required.' })
  }

  const studentAddress =
    typeof precheck.body.studentAddress === 'string'
      ? precheck.body.studentAddress.trim()
      : ''
  if (!studentAddress || !StrKey.isValidEd25519PublicKey(studentAddress)) {
    return res.status(400).json({ error: 'Valid student Stellar wallet address is required.' })
  }

  const qrToken =
    typeof precheck.body.qrToken === 'string' ? precheck.body.qrToken.trim() : ''
  if (!qrToken || qrToken.length > 512) {
    return res.status(400).json({ error: 'Valid event qrToken is required.' })
  }

  const verifierKeypair = getVerifierKeypair()
  const qrSecret = getQrHmacSecret()
  if (!verifierKeypair || !qrSecret) {
    return res.status(503).json({
      error: 'Voucher issuance service is not configured.',
    })
  }

  const qrCheck = verifyQrToken(qrToken, qrSecret, nowSec)
  if (!qrCheck.ok) {
    return res.status(qrCheck.status).json({
      error: qrCheck.error,
      code: qrCheck.code,
    })
  }

  if (qrCheck.payload.q !== questId) {
    return res.status(400).json({
      error: 'QR token does not match the requested quest.',
      code: 'QUEST_MISMATCH',
    })
  }

  const contractId = resolveQuestContractId()
  const networkPassphrase = resolveNetworkPassphrase()

  const precheckFn = options.precheckCompletedFn ?? precheckHasCompletedQuest
  try {
    const alreadyCompleted = await precheckFn({
      questId,
      studentAddress,
      contractId,
      networkPassphrase,
      rpcServer: options.rpcServer,
    })
    if (alreadyCompleted) {
      return res.status(409).json({
        error: 'This wallet has already completed the quest.',
        code: 'ALREADY_COMPLETED',
      })
    }
  } catch {
    // Advisory RPC pre-check failures must not crash issuance; on-chain check is authoritative.
  }

  const expiresAt = nowSec + VOUCHER_TTL_SECONDS
  try {
    const signed = signClaimVoucher({
      verifierKeypair,
      networkPassphrase,
      contractId,
      questId,
      studentAddress,
      expiresAt,
    })

    return res.status(200).json({
      expiresAt: signed.expiresAt,
      signatureHex: signed.signatureHex,
    })
  } catch {
    return res.status(500).json({
      error: 'Could not issue claim voucher.',
    })
  }
}
