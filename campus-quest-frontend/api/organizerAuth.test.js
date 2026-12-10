// @vitest-environment node
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, Networks, Transaction, TransactionBuilder, Operation, BASE_FEE } from '@stellar/stellar-sdk'
import challengeHandler, { resetChallengeRateLimit } from './organizer/challenge.js'
import sessionHandler, { resetOrganizerSessionState } from './organizer/session.js'
import qrTokenHandler, { resetQrTokenRateLimit } from './qr-token.js'
import {
  QR_TOKEN_TTL_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  signQrToken,
  verifyQrToken,
} from './_organizerAuth.js'

const TEST_ORG_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 10))
const TEST_OTHER_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11))
const TEST_CHALLENGE_SERVER_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12))

const ENV_KEYS = [
  'AUTH_CHALLENGE_SECRET',
  'SESSION_HMAC_SECRET',
  'QR_HMAC_SECRET',
  'ORGANIZER_ALLOWLIST',
  'AUTH_HOME_DOMAIN',
  'NODE_ENV',
  'VERCEL',
  'VERCEL_ENV',
  'ALLOWED_ORIGINS',
]

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
}

describe('Organizer authentication & rotating QR endpoints', () => {
  const savedEnv = {}

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k]
    }
    process.env.AUTH_CHALLENGE_SECRET = TEST_CHALLENGE_SERVER_KP.secret()
    process.env.SESSION_HMAC_SECRET = 'test-session-hmac-secret-at-least-32-bytes'
    process.env.QR_HMAC_SECRET = 'test-qr-hmac-secret-at-least-32-bytes-long'
    process.env.ORGANIZER_ALLOWLIST = TEST_ORG_KP.publicKey()
    process.env.AUTH_HOME_DOMAIN = 'campus-quest.test'
    delete process.env.ALLOWED_ORIGINS

    resetChallengeRateLimit()
    resetOrganizerSessionState()
    resetQrTokenRateLimit()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
  })

  async function authenticateOrganizer({ nowMs = Date.now(), prod = false } = {}) {
    if (prod) {
      process.env.NODE_ENV = 'production'
    }
    const chRes = createMockRes()
    await challengeHandler(
      {
        method: 'POST',
        headers: { host: 'campus-quest.test', 'x-forwarded-for': '198.51.100.1' },
        body: { walletAddress: TEST_ORG_KP.publicKey() },
      },
      chRes,
      { now: () => nowMs }
    )
    expect(chRes.statusCode).toBe(200)

    const tx = new Transaction(chRes.body.challengeXdr, Networks.TESTNET)
    tx.sign(TEST_ORG_KP)

    const sessRes = createMockRes()
    await sessionHandler(
      {
        method: 'POST',
        headers: { host: 'campus-quest.test', 'x-forwarded-for': '198.51.100.1' },
        body: { challengeXdr: tx.toEnvelope().toXDR('base64') },
      },
      sessRes,
      { now: () => nowMs }
    )
    expect(sessRes.statusCode).toBe(200)
    const cookieHeader = sessRes.headers['Set-Cookie']
    const cookiePair = cookieHeader.split(';')[0]
    return { chRes, sessRes, cookieHeader, cookiePair }
  }

  it('rejects invalid wallet addresses, non-allowlisted wallets, and missing server config', async () => {
    const badRes = createMockRes()
    await challengeHandler(
      { method: 'POST', body: { walletAddress: 'NOT_A_KEY' } },
      badRes
    )
    expect(badRes.statusCode).toBe(400)

    const unauthRes = createMockRes()
    await challengeHandler(
      { method: 'POST', body: { walletAddress: TEST_OTHER_KP.publicKey() } },
      unauthRes
    )
    expect(unauthRes.statusCode).toBe(403)

    const savedSecret = process.env.AUTH_CHALLENGE_SECRET
    delete process.env.AUTH_CHALLENGE_SECRET
    const missingRes = createMockRes()
    await challengeHandler(
      { method: 'POST', body: { walletAddress: TEST_ORG_KP.publicKey() } },
      missingRes
    )
    expect(missingRes.statusCode).toBe(503)
    expect(JSON.stringify(missingRes.body)).not.toContain(savedSecret)
  })

  it('issues a valid SEP-10 challenge tx and establishes an HttpOnly Secure Strict session cookie', async () => {
    const fixedMs = 1_735_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(fixedMs)

    const { chRes, sessRes, cookieHeader } = await authenticateOrganizer({
      nowMs: fixedMs,
      prod: true,
    })

    expect(chRes.body.expiresInSeconds).toBe(120)
    expect(chRes.headers['Cache-Control']).toContain('no-store')

    const parsedTx = new Transaction(chRes.body.challengeXdr, Networks.TESTNET)
    expect(parsedTx.sequence).toBe('0')

    expect(sessRes.body).toMatchObject({
      authenticated: true,
      organizerAddress: TEST_ORG_KP.publicKey(),
    })
    expect(sessRes.headers['Cache-Control']).toContain('no-store')
    expect(cookieHeader).toContain(`${SESSION_COOKIE_NAME}=`)
    expect(cookieHeader).toContain('HttpOnly')
    expect(cookieHeader).toContain('SameSite=Strict')
    expect(cookieHeader).toContain('Path=/')
    expect(cookieHeader).toContain(`Max-Age=${SESSION_TTL_SECONDS}`)
    expect(cookieHeader).toContain('Secure')
  })

  it('rejects invalid, modified, unsigned, non-allowlisted, replayed, and expired challenges', async () => {
    const fixedMs = 1_735_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(fixedMs)

    // 1. Malformed challengeXdr
    const malformedRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: 'invalid-xdr' } },
      malformedRes,
      { now: () => fixedMs }
    )
    expect(malformedRes.statusCode).toBe(401)

    // Build genuine challenge
    const chRes = createMockRes()
    await challengeHandler(
      { method: 'POST', body: { walletAddress: TEST_ORG_KP.publicKey() } },
      chRes,
      { now: () => fixedMs }
    )
    const rawXdr = chRes.body.challengeXdr

    // 2. Client failed to sign
    const unsignedRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: rawXdr } },
      unsignedRes,
      { now: () => fixedMs }
    )
    expect(unsignedRes.statusCode).toBe(401)

    // 3. Modified challenge transaction (extra operation / tampered payload)
    const baseTx = new Transaction(rawXdr, Networks.TESTNET)
    const tamperedTx = TransactionBuilder.cloneFrom(baseTx, {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.manageData({
          name: 'tampered',
          value: 'evil',
          source: TEST_ORG_KP.publicKey(),
        })
      )
      .build()
    tamperedTx.sign(TEST_ORG_KP)
    const tamperedRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: tamperedTx.toEnvelope().toXDR('base64') } },
      tamperedRes,
      { now: () => fixedMs }
    )
    expect(tamperedRes.statusCode).toBe(401)

    // 4. Signed by wrong organizer key
    const wrongSigned = new Transaction(rawXdr, Networks.TESTNET)
    wrongSigned.sign(TEST_OTHER_KP)
    const wrongSignerRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: wrongSigned.toEnvelope().toXDR('base64') } },
      wrongSignerRes,
      { now: () => fixedMs }
    )
    expect(wrongSignerRes.statusCode).toBe(401)

    // 5. Expired challenge (>120s, strictly enforced even within SDK 300s grace window)
    const validSigned = new Transaction(rawXdr, Networks.TESTNET)
    validSigned.sign(TEST_ORG_KP)
    const signedXdr = validSigned.toEnvelope().toXDR('base64')

    const expiredRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: signedXdr } },
      expiredRes,
      { now: () => fixedMs + 125_000 }
    )
    expect(expiredRes.statusCode).toBe(401)
    expect(expiredRes.body.error).toContain('expired')

    // 6. Valid submission succeeds once, then replay in same isolate returns 409
    const okRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: signedXdr } },
      okRes,
      { now: () => fixedMs + 10_000 }
    )
    expect(okRes.statusCode).toBe(200)

    const replayRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: signedXdr } },
      replayRes,
      { now: () => fixedMs + 11_000 }
    )
    expect(replayRes.statusCode).toBe(409)

    // 7. Organizer removed from allowlist before completing session -> 403
    const chRes2 = createMockRes()
    await challengeHandler(
      { method: 'POST', body: { walletAddress: TEST_ORG_KP.publicKey() } },
      chRes2,
      { now: () => fixedMs }
    )
    const signed2 = new Transaction(chRes2.body.challengeXdr, Networks.TESTNET)
    signed2.sign(TEST_ORG_KP)
    process.env.ORGANIZER_ALLOWLIST = TEST_OTHER_KP.publicKey()

    const revokedRes = createMockRes()
    await sessionHandler(
      { method: 'POST', body: { challengeXdr: signed2.toEnvelope().toXDR('base64') } },
      revokedRes,
      { now: () => fixedMs }
    )
    expect(revokedRes.statusCode).toBe(403)
  })

  it('requires valid, non-expired, allowlisted session cookie on /api/qr-token', async () => {
    const fixedMs = 1_735_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(fixedMs)

    const { cookiePair } = await authenticateOrganizer({ nowMs: fixedMs })

    // Missing cookie -> 401
    const noCookieRes = createMockRes()
    await qrTokenHandler({ method: 'POST', body: { questId: 1 } }, noCookieRes, {
      now: () => fixedMs,
    })
    expect(noCookieRes.statusCode).toBe(401)

    // Tampered cookie -> 401
    const tamperedCookieRes = createMockRes()
    await qrTokenHandler(
      {
        method: 'POST',
        headers: { cookie: `${cookiePair}tampered` },
        body: { questId: 1 },
      },
      tamperedCookieRes,
      { now: () => fixedMs }
    )
    expect(tamperedCookieRes.statusCode).toBe(401)

    // Valid cookie returns 45s QR token + no-store
    const qrRes = createMockRes()
    await qrTokenHandler(
      {
        method: 'POST',
        headers: { cookie: cookiePair },
        body: { questId: 5 },
      },
      qrRes,
      { now: () => fixedMs }
    )
    expect(qrRes.statusCode).toBe(200)
    expect(qrRes.headers['Cache-Control']).toContain('no-store')
    expect(qrRes.body).toMatchObject({
      questId: 5,
      issuedAt: 1_735_000_000,
      expiresAt: 1_735_000_045,
    })
    expect(qrRes.body.qrToken).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)

    // Expired session (> 4 hours) -> 401
    const expiredSessRes = createMockRes()
    await qrTokenHandler(
      {
        method: 'POST',
        headers: { cookie: cookiePair },
        body: { questId: 5 },
      },
      expiredSessRes,
      { now: () => fixedMs + (SESSION_TTL_SECONDS + 5) * 1000 }
    )
    expect(expiredSessRes.statusCode).toBe(401)

    // Organizer removed from allowlist -> 403 even with unexpired cookie
    process.env.ORGANIZER_ALLOWLIST = TEST_OTHER_KP.publicKey()
    const revokedQrRes = createMockRes()
    await qrTokenHandler(
      {
        method: 'POST',
        headers: { cookie: cookiePair },
        body: { questId: 5 },
      },
      revokedQrRes,
      { now: () => fixedMs + 60_000 }
    )
    expect(revokedQrRes.statusCode).toBe(403)
  })

  it('enforces per-IP rate limits across organizer auth and QR endpoints', async () => {
    const fixedMs = 1_735_000_000_000
    for (let i = 0; i < 10; i += 1) {
      const res = createMockRes()
      await challengeHandler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.77' },
          body: { walletAddress: TEST_ORG_KP.publicKey() },
        },
        res,
        { now: () => fixedMs }
      )
      expect(res.statusCode).toBe(200)
    }

    const throttled = createMockRes()
    await challengeHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.77' },
        body: { walletAddress: TEST_ORG_KP.publicKey() },
      },
      throttled,
      { now: () => fixedMs }
    )
    expect(throttled.statusCode).toBe(429)
    expect(throttled.headers['Retry-After']).toBe('60')
  })

  it('strictly validates QR token TTL bounds (45s ok, 46s rejected), future iat, malformed timestamps, and expiry', () => {
    const secret = process.env.QR_HMAC_SECRET
    const nowSec = 1_735_000_000

    function makeCustomQrToken(payload) {
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const sigB64 = crypto
        .createHmac('sha256', secret)
        .update(`CQ_QR_V1:${payloadB64}`)
        .digest()
        .toString('base64url')
      return `${payloadB64}.${sigB64}`
    }

    // Standard issued 45s token is valid across [iat, exp] inclusive
    const issued = signQrToken({ questId: 3, nowSec, secret })
    expect(issued.expiresAt - issued.issuedAt).toBe(QR_TOKEN_TTL_SECONDS)
    expect(verifyQrToken(issued.qrToken, secret, nowSec)).toMatchObject({
      ok: true,
      payload: { v: 1, q: 3, iat: nowSec, exp: nowSec + 45 },
    })
    expect(verifyQrToken(issued.qrToken, secret, nowSec + 45).ok).toBe(true)

    // Expired at nowSec + 46 -> 410 QR_EXPIRED
    expect(verifyQrToken(issued.qrToken, secret, nowSec + 46)).toMatchObject({
      ok: false,
      status: 410,
      code: 'QR_EXPIRED',
    })

    // Exact 46s span (exp - iat === 46) rejected strictly as 403 INVALID_QR
    const span46 = makeCustomQrToken({ v: 1, q: 3, iat: nowSec, exp: nowSec + 46 })
    expect(verifyQrToken(span46, secret, nowSec)).toMatchObject({
      ok: false,
      status: 403,
      code: 'INVALID_QR',
    })

    // Future iat > nowSec + 15 rejected; mild 10s skew accepted
    const skew10 = makeCustomQrToken({ v: 1, q: 3, iat: nowSec + 10, exp: nowSec + 55 })
    expect(verifyQrToken(skew10, secret, nowSec).ok).toBe(true)

    const futureIat = makeCustomQrToken({ v: 1, q: 3, iat: nowSec + 16, exp: nowSec + 61 })
    expect(verifyQrToken(futureIat, secret, nowSec)).toMatchObject({
      ok: false,
      status: 403,
      code: 'INVALID_QR',
    })

    // Malformed timestamps, wrong types, negative values, and inverted ordering rejected
    const malformedPayloads = [
      { v: 1, q: 3, iat: nowSec, exp: nowSec }, // exp <= iat
      { v: 1, q: 3, iat: nowSec + 10, exp: nowSec + 5 }, // exp < iat
      { v: 1, q: 3, iat: -10, exp: 30 }, // negative iat
      { v: 1, q: 3, iat: nowSec + 0.5, exp: nowSec + 45 }, // float iat
      { v: 1, q: 3, iat: nowSec, exp: nowSec + 45.2 }, // float exp
      { v: 1, q: 3, iat: String(nowSec), exp: nowSec + 45 }, // string iat
      { v: 1, q: 3, iat: nowSec, exp: null }, // null exp
      { v: 1, q: '3', iat: nowSec, exp: nowSec + 45 }, // string questId
    ]
    for (const payload of malformedPayloads) {
      expect(verifyQrToken(makeCustomQrToken(payload), secret, nowSec)).toMatchObject({
        ok: false,
        status: 403,
        code: 'INVALID_QR',
      })
    }
  })

  it('enforces Origin/Host protection, body-size limits, and no-store headers on organizer endpoints', async () => {
    const badOriginRes = createMockRes()
    await challengeHandler(
      {
        method: 'POST',
        headers: { origin: 'https://attacker.example', host: 'campus-quest.test' },
        body: { walletAddress: TEST_ORG_KP.publicKey() },
      },
      badOriginRes
    )
    expect(badOriginRes.statusCode).toBe(403)
    expect(badOriginRes.headers['Cache-Control']).toContain('no-store')

    const largeSessionRes = createMockRes()
    await sessionHandler(
      {
        method: 'POST',
        headers: { host: 'campus-quest.test' },
        body: { challengeXdr: 'A'.repeat(17_000) },
      },
      largeSessionRes
    )
    expect(largeSessionRes.statusCode).toBe(413)
    expect(largeSessionRes.headers['Cache-Control']).toContain('no-store')

    const badQrOriginRes = createMockRes()
    await qrTokenHandler(
      {
        method: 'POST',
        headers: { origin: 'https://evil.example', host: 'campus-quest.test' },
        body: { questId: 1 },
      },
      badQrOriginRes
    )
    expect(badQrOriginRes.statusCode).toBe(403)
    expect(badQrOriginRes.headers['Cache-Control']).toContain('no-store')
  })
})
