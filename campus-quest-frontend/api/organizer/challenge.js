import { StrKey, WebAuth } from '@stellar/stellar-sdk'
import {
  CHALLENGE_TIMEOUT_SECONDS,
  getChallengeKeypair,
  resolveAuthDomain,
  resolveNetworkPassphrase,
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

export function resetChallengeRateLimit() {
  defaultLimiter.reset()
}

export default async function handler(req, res, options = {}) {
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now()
  const precheck = enforcePrechecks(req, res, {
    rateLimiter: defaultLimiter,
    now: nowMs,
    maxBytes: 4 * 1024,
    options,
  })
  if (!precheck.ok) return

  const walletAddress =
    typeof precheck.body.walletAddress === 'string'
      ? precheck.body.walletAddress.trim()
      : ''
  if (!walletAddress || !StrKey.isValidEd25519PublicKey(walletAddress)) {
    return res.status(400).json({ error: 'Valid organizer Stellar wallet address is required.' })
  }

  const allowlist = parseOrganizerAllowlist()
  const challengeKeypair = getChallengeKeypair()
  if (allowlist.size === 0 || !challengeKeypair) {
    return res.status(503).json({
      error: 'Organizer authentication service is not configured.',
    })
  }

  if (!allowlist.has(walletAddress)) {
    return res.status(403).json({
      error: 'Wallet address is not authorized as an organizer.',
    })
  }

  if (walletAddress === challengeKeypair.publicKey()) {
    return res.status(503).json({
      error: 'Organizer authentication configuration conflict.',
    })
  }

  try {
    const authDomain = resolveAuthDomain(req)
    const networkPassphrase = resolveNetworkPassphrase()
    const challengeXdr = WebAuth.buildChallengeTx(
      challengeKeypair,
      walletAddress,
      authDomain,
      CHALLENGE_TIMEOUT_SECONDS,
      networkPassphrase,
      authDomain
    )

    return res.status(200).json({
      challengeXdr,
      expiresInSeconds: CHALLENGE_TIMEOUT_SECONDS,
    })
  } catch {
    return res.status(500).json({
      error: 'Could not generate organizer login challenge.',
    })
  }
}
