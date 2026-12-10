import crypto from 'node:crypto'
import { StrKey } from '@stellar/stellar-sdk'

export const DEFAULT_MAX_BODY_BYTES = 16 * 1024
export const MAX_RATE_LIMIT_IPS = 500

export function setNoStoreSecurityHeaders(res) {
  res.setHeader?.('Cache-Control', 'no-store, max-age=0')
  res.setHeader?.('Pragma', 'no-cache')
  res.setHeader?.('X-Content-Type-Options', 'nosniff')
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function getHeader(req, headerName) {
  const headers = req?.headers
  if (!headers || typeof headers !== 'object') return undefined
  const target = headerName.toLowerCase()
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return Array.isArray(val) ? val[0] : val
    }
  }
  return undefined
}

export function isOriginAllowed(req) {
  const origin = getHeader(req, 'origin')
  if (!origin) return true

  let parsedOrigin
  try {
    parsedOrigin = new URL(String(origin))
  } catch {
    return false
  }

  const configuredOrigins = process.env.ALLOWED_ORIGINS
  if (configuredOrigins) {
    const allowlist = configuredOrigins
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
    return allowlist.includes(parsedOrigin.origin.toLowerCase())
  }

  const hostHeader = getHeader(req, 'host')
  if (hostHeader) {
    return parsedOrigin.host.toLowerCase() === String(hostHeader).toLowerCase()
  }

  return true
}

export function extractClientIp(req, overrideIp) {
  if (typeof overrideIp === 'string' && overrideIp.trim()) {
    return overrideIp.trim().slice(0, 64)
  }

  const realIp = getHeader(req, 'x-real-ip')
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 64)
  }

  const forwarded = getHeader(req, 'x-forwarded-for')
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const firstHop = forwarded.split(',')[0]?.trim()
    if (firstHop) return firstHop.slice(0, 64)
  }

  const socketAddr = req?.socket?.remoteAddress || req?.ip
  if (typeof socketAddr === 'string' && socketAddr.trim()) {
    return socketAddr.trim().slice(0, 64)
  }

  return 'unknown'
}

export function parseJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const contentType = getHeader(req, 'content-type')
  if (contentType && !String(contentType).toLowerCase().includes('application/json')) {
    return {
      ok: false,
      status: 415,
      error: 'Unsupported media type. Use application/json.',
    }
  }

  let body = req?.body
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: 'Request payload exceeds size limit.',
      }
    }
    try {
      body = body.trim() ? JSON.parse(body) : {}
    } catch {
      return {
        ok: false,
        status: 400,
        error: 'Malformed JSON payload.',
      }
    }
  }

  if (body === undefined || body === null) {
    body = {}
  }

  if (!isPlainObject(body)) {
    return {
      ok: false,
      status: 400,
      error: 'Request body must be a JSON object.',
    }
  }

  try {
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: 'Request payload exceeds size limit.',
      }
    }
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'Invalid request payload.',
    }
  }

  return { ok: true, status: 200, body }
}

/**
 * NOTE: In-memory rate limiters are best-effort within a single warm Vercel
 * serverless isolate. Cold starts and concurrent isolates do not share memory,
 * so strict global enforcement requires external storage or platform WAF limits.
 */
export function createRateLimiter({
  windowMs = 60_000,
  maxRequestsPerIp = 15,
  globalMaxRequests = 120,
} = {}) {
  const store = {
    byIp: new Map(),
    globalTimestamps: [],
  }

  function reset() {
    store.byIp.clear()
    store.globalTimestamps = []
  }

  function checkAndRecord(clientIp, now, overrides = {}) {
    const effectiveWindow = overrides.windowMs ?? windowMs
    const effectiveMaxPerIp = overrides.maxRequestsPerIp ?? maxRequestsPerIp
    const effectiveGlobalMax = overrides.globalMaxRequests ?? globalMaxRequests
    const windowStart = now - effectiveWindow

    store.globalTimestamps = store.globalTimestamps.filter((ts) => ts > windowStart)
    if (store.globalTimestamps.length >= effectiveGlobalMax) {
      const oldest = store.globalTimestamps[0]
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + effectiveWindow - now) / 1000)
      )
      return { allowed: false, retryAfterSec }
    }

    const existing = store.byIp.get(clientIp) || []
    const active = existing.filter((ts) => ts > windowStart)
    if (active.length >= effectiveMaxPerIp) {
      store.byIp.set(clientIp, active)
      const oldest = active[0]
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldest + effectiveWindow - now) / 1000)
      )
      return { allowed: false, retryAfterSec }
    }

    if (!store.byIp.has(clientIp) && store.byIp.size >= MAX_RATE_LIMIT_IPS) {
      for (const [ip, timestamps] of store.byIp.entries()) {
        const stillActive = timestamps.filter((ts) => ts > windowStart)
        if (stillActive.length === 0) {
          store.byIp.delete(ip)
        }
      }
      if (store.byIp.size >= MAX_RATE_LIMIT_IPS) {
        const oldestKey = store.byIp.keys().next().value
        if (oldestKey !== undefined) {
          store.byIp.delete(oldestKey)
        }
      }
    }

    active.push(now)
    store.byIp.set(clientIp, active)
    store.globalTimestamps.push(now)
    return { allowed: true, retryAfterSec: 0 }
  }

  return { checkAndRecord, reset }
}

export function enforcePrechecks(req, res, { rateLimiter, now, maxBytes, options = {} }) {
  setNoStoreSecurityHeaders(res)

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' })
    return { ok: false }
  }

  if (!isOriginAllowed(req)) {
    res.status(403).json({ error: 'Origin not allowed' })
    return { ok: false }
  }

  const parsed = parseJsonBody(req, maxBytes)
  if (!parsed.ok) {
    res.status(parsed.status).json({ error: parsed.error })
    return { ok: false }
  }

  if (rateLimiter) {
    const limiter = options.rateLimiter ?? rateLimiter
    const clientIp = extractClientIp(req, options.clientIp)
    const rateCheck = limiter.checkAndRecord(clientIp, now, {
      windowMs: options.rateLimitWindowMs,
      maxRequestsPerIp: options.rateLimitMax,
      globalMaxRequests: options.globalLimitMax,
    })
    if (!rateCheck.allowed) {
      res.setHeader?.('Retry-After', String(rateCheck.retryAfterSec))
      res.status(429).json({
        error: 'Too many requests. Please wait before trying again.',
        rateLimited: true,
      })
      return { ok: false }
    }
  }

  return { ok: true, body: parsed.body }
}

export function toBase64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8')
  return buf.toString('base64url')
}

export function fromBase64Url(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) {
    return null
  }
  const buf = Buffer.from(str, 'base64url')
  // Reject non-canonical base64url strings (e.g. non-zero trailing pad bits).
  if (buf.toString('base64url') !== str) {
    return null
  }
  return buf
}

export function timingSafeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function parseQuestId(value) {
  if (typeof value === 'boolean' || value === null || value === undefined) {
    return null
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null
    return value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    if (!Number.isSafeInteger(parsed) || parsed < 0) return null
    return parsed
  }
  return null
}

export function parseOrganizerAllowlist(rawValue = process.env.ORGANIZER_ALLOWLIST) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return new Set()
  }
  const allowed = new Set()
  for (const part of rawValue.split(',')) {
    const addr = part.trim()
    if (addr && StrKey.isValidEd25519PublicKey(addr)) {
      allowed.add(addr)
    }
  }
  return allowed
}

export function isProductionRequest(req) {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL === '1'
  ) {
    return true
  }
  const proto = getHeader(req, 'x-forwarded-proto')
  return typeof proto === 'string' && proto.toLowerCase() === 'https'
}
