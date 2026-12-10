import { StrKey, WebAuth } from '@stellar/stellar-sdk'
import {
  CHALLENGE_CLOCK_SKEW_SECONDS,
  MAX_CHALLENGE_WINDOW_SECONDS,
  buildSessionCookieHeader,
  getChallengeKeypair,
  getSessionSecret,
  recordOrRejectChallengeHash,
  resetOrganizerAuthState,
  resolveAuthDomain,
  resolveNetworkPassphrase,
  signSessionToken,
} from '../_organizerAuth.js'
import {
  createRateLimiter,
  enforcePrechecks,
  parseOrganizerAllowlist,
} from '../_security.js'

const defaultLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequestsPerIp: 10,
  globalMaxRequests: 60,
})

export function resetOrganizerSessionState() {
  defaultLimiter.reset()
  resetOrganizerAuthState()
}

export default async function handler(req, res, options = {}) {
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now()
  const nowSec = Math.floor(nowMs / 1000)

  const precheck = enforcePrechecks(req, res, {
    rateLimiter: defaultLimiter,
    now: nowMs,
    maxBytes: 16 * 1024,
    options,
  })
  if (!precheck.ok) return

  const challengeXdr =
    typeof precheck.body.challengeXdr === 'string'
      ? precheck.body.challengeXdr.trim()
      : ''
  if (!challengeXdr || challengeXdr.length > 8192) {
    return res.status(400).json({ error: 'Signed SEP-10 challengeXdr is required.' })
  }

  const allowlist = parseOrganizerAllowlist()
  const challengeKeypair = getChallengeKeypair()
  const sessionSecret = getSessionSecret()
  if (allowlist.size === 0 || !challengeKeypair || !sessionSecret) {
    return res.status(503).json({
      error: 'Organizer session service is not configured.',
    })
  }

  const authDomain = resolveAuthDomain(req)
  const networkPassphrase = resolveNetworkPassphrase()
  const serverAccountId = challengeKeypair.publicKey()

  let readResult
  try {
    readResult = WebAuth.readChallengeTx(
      challengeXdr,
      serverAccountId,
      networkPassphrase,
      authDomain,
      authDomain
    )
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase()
    const isExpired = msg.includes('expired')
    return res.status(401).json({
      error: isExpired
        ? 'Login challenge expired. Please request a new challenge.'
        : 'Invalid SEP-10 login challenge.',
    })
  }

  const { tx, clientAccountID } = readResult
  if (!clientAccountID || !StrKey.isValidEd25519PublicKey(clientAccountID)) {
    return res.status(401).json({ error: 'Invalid organizer account in challenge.' })
  }

  // Enforce strict 120s-bounded timebounds rather than relying on SDK readChallengeTx's 300s grace window.
  const minTime = Number(tx?.timeBounds?.minTime)
  const maxTime = Number(tx?.timeBounds?.maxTime)
  if (
    !Number.isFinite(minTime) ||
    !Number.isFinite(maxTime) ||
    maxTime <= minTime ||
    maxTime - minTime > MAX_CHALLENGE_WINDOW_SECONDS
  ) {
    return res.status(401).json({ error: 'Invalid challenge expiration window.' })
  }
  if (nowSec < minTime - CHALLENGE_CLOCK_SKEW_SECONDS) {
    return res.status(401).json({ error: 'Challenge is not yet active.' })
  }
  if (nowSec > maxTime) {
    return res.status(401).json({
      error: 'Login challenge expired. Please request a new challenge.',
    })
  }

  if (!allowlist.has(clientAccountID)) {
    return res.status(403).json({
      error: 'Wallet address is not authorized as an organizer.',
    })
  }

  try {
    const verifiedSigners = WebAuth.verifyChallengeTxSigners(
      challengeXdr,
      serverAccountId,
      networkPassphrase,
      [clientAccountID],
      authDomain,
      authDomain
    )
    if (!verifiedSigners.includes(clientAccountID)) {
      return res.status(401).json({ error: 'Challenge signature verification failed.' })
    }
  } catch {
    return res.status(401).json({ error: 'Challenge signature verification failed.' })
  }

  const txHash = tx.hash().toString('hex')
  if (!recordOrRejectChallengeHash(txHash, maxTime * 1000, nowMs)) {
    return res.status(409).json({
      error: 'Challenge already used. Request a fresh login challenge.',
    })
  }

  const { token, expiresAt } = signSessionToken(clientAccountID, sessionSecret, nowSec)
  res.setHeader?.('Set-Cookie', buildSessionCookieHeader(req, token))

  return res.status(200).json({
    authenticated: true,
    organizerAddress: clientAccountID,
    expiresAt,
  })
}
