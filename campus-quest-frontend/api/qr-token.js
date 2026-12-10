import {
  getQrHmacSecret,
  getSessionSecret,
  signQrToken,
  verifySessionCookie,
} from './_organizerAuth.js'
import {
  createRateLimiter,
  enforcePrechecks,
  parseOrganizerAllowlist,
  parseQuestId,
} from './_security.js'

const defaultLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequestsPerIp: 20,
  globalMaxRequests: 120,
})

export function resetQrTokenRateLimit() {
  defaultLimiter.reset()
}

export default async function handler(req, res, options = {}) {
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now()
  const nowSec = Math.floor(nowMs / 1000)

  const precheck = enforcePrechecks(req, res, {
    rateLimiter: defaultLimiter,
    now: nowMs,
    maxBytes: 4 * 1024,
    options,
  })
  if (!precheck.ok) return

  const sessionSecret = getSessionSecret()
  const qrSecret = getQrHmacSecret()
  const allowlist = parseOrganizerAllowlist()
  if (!sessionSecret || !qrSecret || allowlist.size === 0) {
    return res.status(503).json({
      error: 'Organizer QR service is not configured.',
    })
  }

  const authCheck = verifySessionCookie(req, sessionSecret, nowSec)
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error })
  }

  if (!allowlist.has(authCheck.session.sub)) {
    return res.status(403).json({
      error: 'Organizer access has been revoked or is not authorized.',
    })
  }

  const questId = parseQuestId(precheck.body.questId)
  if (questId === null) {
    return res.status(400).json({ error: 'Valid non-negative questId is required.' })
  }

  const tokenData = signQrToken({
    questId,
    nowSec,
    secret: qrSecret,
  })

  return res.status(200).json(tokenData)
}
