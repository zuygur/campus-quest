import crypto from 'node:crypto'
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk'
import {
  fromBase64Url,
  getHeader,
  isPlainObject,
  isProductionRequest,
  timingSafeEqualStrings,
  toBase64Url,
} from './_security.js'

export const CHALLENGE_TIMEOUT_SECONDS = 120
export const MAX_CHALLENGE_WINDOW_SECONDS = 180
export const CHALLENGE_CLOCK_SKEW_SECONDS = 10
export const SESSION_TTL_SECONDS = 4 * 60 * 60
export const QR_TOKEN_TTL_SECONDS = 45
export const SESSION_COOKIE_NAME = 'cq_org_session'

const SESSION_HMAC_DOMAIN = 'CQ_ORG_SESS_V1'
const QR_HMAC_DOMAIN = 'CQ_QR_V1'
const MAX_TRACKED_CHALLENGES = 1000

// NOTE: In-memory challenge replay tracking only guards against duplicate reuse
// within the same warm Vercel serverless isolate. Without persistent storage,
// global single-use challenge enforcement across cold/concurrent instances is
// bounded instead by the short 120-second challenge window.
const usedChallenges = new Map()

export function resetOrganizerAuthState() {
  usedChallenges.clear()
}

export function recordOrRejectChallengeHash(txHash, expiresAtMs, nowMs) {
  for (const [hash, expMs] of usedChallenges.entries()) {
    if (expMs <= nowMs) {
      usedChallenges.delete(hash)
    }
  }

  const existingExp = usedChallenges.get(txHash)
  if (existingExp && existingExp > nowMs) {
    return false
  }

  if (usedChallenges.size >= MAX_TRACKED_CHALLENGES) {
    const oldest = usedChallenges.keys().next().value
    if (oldest !== undefined) {
      usedChallenges.delete(oldest)
    }
  }

  usedChallenges.set(txHash, expiresAtMs)
  return true
}

export function resolveAuthDomain(req) {
  const configured = process.env.AUTH_HOME_DOMAIN
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim().toLowerCase()
  }

  const vercelUrl = process.env.VERCEL_URL
  if (typeof vercelUrl === 'string' && vercelUrl.trim()) {
    const cleaned = vercelUrl
      .trim()
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
    if (/^[a-zA-Z0-9.-]+(:\d+)?$/.test(cleaned)) {
      return cleaned.toLowerCase()
    }
  }

  const host = getHeader(req, 'host')
  if (typeof host === 'string' && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(host.trim())) {
    return host.trim().toLowerCase()
  }

  return 'campus-quest.local'
}

export function resolveNetworkPassphrase() {
  const configured = process.env.STELLAR_NETWORK_PASSPHRASE
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim()
  }
  return Networks.TESTNET
}

export function getChallengeKeypair() {
  const secret = process.env.AUTH_CHALLENGE_SECRET
  if (typeof secret !== 'string' || !secret.trim()) {
    return null
  }
  try {
    return Keypair.fromSecret(secret.trim())
  } catch {
    return null
  }
}

export function getSessionSecret() {
  const secret = process.env.SESSION_HMAC_SECRET
  if (typeof secret !== 'string' || secret.trim().length < 16) {
    return null
  }
  return secret.trim()
}

export function getQrHmacSecret() {
  const secret = process.env.QR_HMAC_SECRET
  if (typeof secret !== 'string' || secret.trim().length < 16) {
    return null
  }
  return secret.trim()
}

export function signSessionToken(walletAddress, secret, nowSec) {
  const payload = {
    v: 1,
    sub: walletAddress,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
    jti: toBase64Url(crypto.randomBytes(16)),
  }
  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sigB64 = toBase64Url(
    crypto
      .createHmac('sha256', secret)
      .update(`${SESSION_HMAC_DOMAIN}:${payloadB64}`)
      .digest()
  )
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: payload.exp,
  }
}

export function extractCookieValue(cookieHeader, cookieName) {
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return null
  }
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex <= 0) continue
    const name = part.slice(0, eqIndex).trim()
    if (name === cookieName) {
      return part.slice(eqIndex + 1).trim()
    }
  }
  return null
}

export function verifySessionCookie(req, secret, nowSec) {
  const cookieHeader = getHeader(req, 'cookie')
  const rawToken = extractCookieValue(cookieHeader, SESSION_COOKIE_NAME)
  if (!rawToken || rawToken.length > 512) {
    return { ok: false, status: 401, error: 'Organizer authentication required.' }
  }

  const parts = rawToken.split('.')
  if (parts.length !== 2) {
    return { ok: false, status: 401, error: 'Invalid organizer session.' }
  }

  const [payloadB64, sigB64] = parts
  const payloadBuf = fromBase64Url(payloadB64)
  const sigBuf = fromBase64Url(sigB64)
  if (!payloadBuf || !sigBuf) {
    return { ok: false, status: 401, error: 'Invalid organizer session.' }
  }

  const expectedSigB64 = toBase64Url(
    crypto
      .createHmac('sha256', secret)
      .update(`${SESSION_HMAC_DOMAIN}:${payloadB64}`)
      .digest()
  )
  if (!timingSafeEqualStrings(sigB64, expectedSigB64)) {
    return { ok: false, status: 401, error: 'Invalid organizer session.' }
  }

  let payload
  try {
    payload = JSON.parse(payloadBuf.toString('utf8'))
  } catch {
    return { ok: false, status: 401, error: 'Invalid organizer session.' }
  }

  if (
    !isPlainObject(payload) ||
    payload.v !== 1 ||
    typeof payload.sub !== 'string' ||
    !StrKey.isValidEd25519PublicKey(payload.sub) ||
    !Number.isSafeInteger(payload.iat) ||
    !Number.isSafeInteger(payload.exp)
  ) {
    return { ok: false, status: 401, error: 'Invalid organizer session.' }
  }

  if (payload.iat > nowSec + 30) {
    return { ok: false, status: 401, error: 'Invalid organizer session timestamp.' }
  }

  if (nowSec > payload.exp) {
    return { ok: false, status: 401, error: 'Organizer session expired.' }
  }

  return { ok: true, session: payload }
}

export function buildSessionCookieHeader(req, token) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ]
  if (isProductionRequest(req)) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function signQrToken({ questId, nowSec, secret }) {
  const payload = {
    v: 1,
    q: questId,
    iat: nowSec,
    exp: nowSec + QR_TOKEN_TTL_SECONDS,
  }
  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sigB64 = toBase64Url(
    crypto
      .createHmac('sha256', secret)
      .update(`${QR_HMAC_DOMAIN}:${payloadB64}`)
      .digest()
  )
  return {
    qrToken: `${payloadB64}.${sigB64}`,
    questId: payload.q,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  }
}

export function verifyQrToken(qrToken, secret, nowSec) {
  if (
    typeof secret !== 'string' ||
    !secret ||
    !Number.isSafeInteger(nowSec) ||
    typeof qrToken !== 'string' ||
    qrToken.length === 0 ||
    qrToken.length > 512
  ) {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  const parts = qrToken.split('.')
  if (parts.length !== 2) {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  const [payloadB64, sigB64] = parts
  const payloadBuf = fromBase64Url(payloadB64)
  const sigBuf = fromBase64Url(sigB64)
  if (!payloadBuf || !sigBuf) {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  const expectedSigB64 = toBase64Url(
    crypto
      .createHmac('sha256', secret)
      .update(`${QR_HMAC_DOMAIN}:${payloadB64}`)
      .digest()
  )
  if (!timingSafeEqualStrings(sigB64, expectedSigB64)) {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  let payload
  try {
    payload = JSON.parse(payloadBuf.toString('utf8'))
  } catch {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  if (
    !isPlainObject(payload) ||
    payload.v !== 1 ||
    typeof payload.q !== 'number' ||
    !Number.isSafeInteger(payload.q) ||
    payload.q < 0 ||
    typeof payload.iat !== 'number' ||
    !Number.isSafeInteger(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isSafeInteger(payload.exp) ||
    payload.iat < 0 ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > QR_TOKEN_TTL_SECONDS ||
    payload.iat > nowSec + 15
  ) {
    return { ok: false, status: 403, code: 'INVALID_QR', error: 'Invalid event QR token.' }
  }

  if (nowSec > payload.exp) {
    return {
      ok: false,
      status: 410,
      code: 'QR_EXPIRED',
      error: 'Event QR code has expired. Please scan the live QR code.',
    }
  }

  return {
    ok: true,
    payload: {
      v: 1,
      q: payload.q,
      iat: payload.iat,
      exp: payload.exp,
    },
  }
}
