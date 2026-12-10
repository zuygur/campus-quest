// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair, Networks } from '@stellar/stellar-sdk'
import issueVoucherHandler, { resetIssueVoucherRateLimit } from './issue-voucher.js'
import { signQrToken } from './_organizerAuth.js'
import { buildCanonicalVoucherPayload, VOUCHER_TTL_SECONDS } from './_voucher.js'

const TEST_VERIFIER_KP1 = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1))
const TEST_VERIFIER_KP2 = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2))
const STUDENT_1 = 'GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK'
const STUDENT_2 = 'GCQIGHUH63TONBR75LOGGIKFG2INVBJ6B3SVXLTO4BXX3UNI352T44CD'
const CONTRACT_ID = 'CDQA6Y5IQ526AW6WVW7K6RHU3HRQB7WQJ5N5VEZXSNWU73FKQ6DKAVXY'

// Phase 7C.1 cross-language reference XDR hexes and PK1 signature
const V1_XDR_HEX =
  '0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d00000020cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a0000000050000000000000001000000120000000000000000fb1d3b6a1a5fc05817aa1e582a6ac21584a56ef2c7bbb934f27b9f6864555cbc00000005000000006769ffc0'
const V2_XDR_HEX =
  '0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d00000020cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a000000005000000000000002a000000120000000000000000a0831e87f6e6e6863feadc6321453690da853e0ee55bae6ee06f7dd1a8df753e0000000500000000676a0344'
const V3_XDR_HEX =
  '0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d000000207ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a9790000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a0000000050000000000000001000000120000000000000000fb1d3b6a1a5fc05817aa1e582a6ac21584a56ef2c7bbb934f27b9f6864555cbc00000005000000006769ffc0'
const V1_SIG_PK1_HEX =
  '076e79f8a09dffe95512efdbaecc8ed16f47a87d426508acae302a118a9accf14a465438caa3da62b60c0e061b08795e5713d93cef76b120f756e103180adf0f'

const ENV_KEYS = ['VERIFIER_SECRET', 'QR_HMAC_SECRET', 'QUEST_CONTRACT_ID', 'STELLAR_NETWORK_PASSPHRASE']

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

describe('/api/issue-voucher security & Phase 7C.1 compatibility', () => {
  const savedEnv = {}

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k]
    }
    process.env.VERIFIER_SECRET = TEST_VERIFIER_KP1.secret()
    process.env.QR_HMAC_SECRET = 'test-qr-hmac-secret-at-least-32-bytes-long'
    delete process.env.QUEST_CONTRACT_ID
    delete process.env.STELLAR_NETWORK_PASSPHRASE
    resetIssueVoucherRateLimit()
  })

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = savedEnv[k]
      }
    }
  })

  it('produces canonical XDR bytes matching Phase 7C.1 vectors byte-for-byte', () => {
    const p1 = buildCanonicalVoucherPayload({
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT_ID,
      questId: 1,
      studentAddress: STUDENT_1,
      expiresAt: 1_735_000_000,
    })
    expect(p1.toString('hex')).toBe(V1_XDR_HEX)
    expect(Buffer.from(TEST_VERIFIER_KP1.sign(p1)).toString('hex')).toBe(V1_SIG_PK1_HEX)

    const p2 = buildCanonicalVoucherPayload({
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT_ID,
      questId: 42,
      studentAddress: STUDENT_2,
      expiresAt: 1_735_000_900,
    })
    expect(p2.toString('hex')).toBe(V2_XDR_HEX)

    const p3 = buildCanonicalVoucherPayload({
      networkPassphrase: Networks.PUBLIC,
      contractId: CONTRACT_ID,
      questId: 1,
      studentAddress: STUDENT_1,
      expiresAt: 1_735_000_000,
    })
    expect(p3.toString('hex')).toBe(V3_XDR_HEX)
  })

  it('issues a valid wallet-bound Ed25519 voucher matching Phase 7C.1 schema', async () => {
    const nowSec = 1_735_000_000 - VOUCHER_TTL_SECONDS
    const nowMs = nowSec * 1000
    const { qrToken } = signQrToken({
      questId: 1,
      nowSec,
      secret: process.env.QR_HMAC_SECRET,
    })

    const res = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        headers: {
          origin: 'https://campus-quest.example',
          host: 'campus-quest.example',
          'content-type': 'application/json',
        },
        body: {
          questId: 1,
          studentAddress: STUDENT_1,
          qrToken,
        },
      },
      res,
      {
        now: () => nowMs,
        precheckCompletedFn: vi.fn().mockResolvedValue(false),
      }
    )

    expect(res.statusCode).toBe(200)
    expect(res.headers['Cache-Control']).toContain('no-store')
    expect(res.body.expiresAt).toBe(1_735_000_000)
    expect(res.body.signatureHex).toBe(V1_SIG_PK1_HEX)

    // Verify signature verifies with KP1 and fails with incorrect KP2
    const payloadBytes = buildCanonicalVoucherPayload({
      networkPassphrase: Networks.TESTNET,
      contractId: CONTRACT_ID,
      questId: 1,
      studentAddress: STUDENT_1,
      expiresAt: res.body.expiresAt,
    })
    const sigBuf = Buffer.from(res.body.signatureHex, 'hex')
    expect(TEST_VERIFIER_KP1.verify(payloadBytes, sigBuf)).toBe(true)
    expect(TEST_VERIFIER_KP2.verify(payloadBytes, sigBuf)).toBe(false)

    // Verify voucher does not expose verifier secrets
    expect(JSON.stringify(res.body)).not.toContain(TEST_VERIFIER_KP1.secret())
    expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'signatureHex'])
  })

  it('rejects HTTP methods, disallowed origins, malformed inputs, oversized bodies, and non-JSON', async () => {
    const getRes = createMockRes()
    await issueVoucherHandler({ method: 'GET', body: {} }, getRes)
    expect(getRes.statusCode).toBe(405)

    const corsRes = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        headers: { origin: 'https://evil.example', host: 'campus-quest.example' },
        body: {},
      },
      corsRes
    )
    expect(corsRes.statusCode).toBe(403)

    const mediaRes = createMockRes()
    await issueVoucherHandler(
      { method: 'POST', headers: { 'content-type': 'text/plain' }, body: {} },
      mediaRes
    )
    expect(mediaRes.statusCode).toBe(415)

    const hugeRes = createMockRes()
    await issueVoucherHandler(
      { method: 'POST', body: JSON.stringify({ pad: 'A'.repeat(10_000) }) },
      hugeRes
    )
    expect(hugeRes.statusCode).toBe(413)

    const badPayloads = [
      { questId: -1, studentAddress: STUDENT_1, qrToken: 'a.b' },
      { questId: 'abc', studentAddress: STUDENT_1, qrToken: 'a.b' },
      { questId: 1, studentAddress: 'INVALID_ADDRESS', qrToken: 'a.b' },
      { questId: 1, studentAddress: CONTRACT_ID, qrToken: 'a.b' },
      { questId: 1, studentAddress: STUDENT_1, qrToken: '' },
    ]
    for (const body of badPayloads) {
      const res = createMockRes()
      await issueVoucherHandler({ method: 'POST', body }, res)
      expect(res.statusCode).toBe(400)
    }
  })

  it('rejects invalid QR HMAC, expired QR tokens, and quest ID mismatches', async () => {
    const nowSec = 1_735_000_000
    const { qrToken } = signQrToken({
      questId: 1,
      nowSec,
      secret: process.env.QR_HMAC_SECRET,
    })

    // 1. Invalid HMAC / tampered token
    const tamperedSig = `${qrToken.slice(0, -1)}${qrToken.endsWith('a') ? 'b' : 'a'}`
    const badHmacRes = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        body: { questId: 1, studentAddress: STUDENT_1, qrToken: tamperedSig },
      },
      badHmacRes,
      { now: () => nowSec * 1000 }
    )
    expect(badHmacRes.statusCode).toBe(403)
    expect(badHmacRes.body.code).toBe('INVALID_QR')

    // 2. Expired QR token (>45s)
    const expiredQrRes = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        body: { questId: 1, studentAddress: STUDENT_1, qrToken },
      },
      expiredQrRes,
      { now: () => (nowSec + 46) * 1000 }
    )
    expect(expiredQrRes.statusCode).toBe(410)
    expect(expiredQrRes.body.code).toBe('QR_EXPIRED')

    // 3. Quest ID mismatch
    const mismatchRes = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        body: { questId: 2, studentAddress: STUDENT_1, qrToken },
      },
      mismatchRes,
      { now: () => nowSec * 1000 }
    )
    expect(mismatchRes.statusCode).toBe(400)
    expect(mismatchRes.body.code).toBe('QUEST_MISMATCH')
  })

  it('handles missing verifier secret safely, rejects pre-checked duplicates, and degrades gracefully if RPC fails', async () => {
    const nowSec = 1_735_000_000
    const { qrToken } = signQrToken({
      questId: 1,
      nowSec,
      secret: process.env.QR_HMAC_SECRET,
    })

    // 1. Advisory RPC pre-check sees already completed -> 409
    const dupRes = createMockRes()
    await issueVoucherHandler(
      { method: 'POST', body: { questId: 1, studentAddress: STUDENT_1, qrToken } },
      dupRes,
      {
        now: () => nowSec * 1000,
        precheckCompletedFn: vi.fn().mockResolvedValue(true),
      }
    )
    expect(dupRes.statusCode).toBe(409)
    expect(dupRes.body.code).toBe('ALREADY_COMPLETED')

    // 2. RPC unavailable throws -> falls back safely and still signs voucher
    const rpcDownRes = createMockRes()
    await issueVoucherHandler(
      { method: 'POST', body: { questId: 1, studentAddress: STUDENT_1, qrToken } },
      rpcDownRes,
      {
        now: () => nowSec * 1000,
        precheckCompletedFn: vi.fn().mockRejectedValue(new Error('RPC timeout')),
      }
    )
    expect(rpcDownRes.statusCode).toBe(200)
    expect(rpcDownRes.body.signatureHex).toHaveLength(128)

    // 3. Missing VERIFIER_SECRET -> 503 without leaking secrets
    delete process.env.VERIFIER_SECRET
    const unconfRes = createMockRes()
    await issueVoucherHandler(
      { method: 'POST', body: { questId: 1, studentAddress: STUDENT_1, qrToken } },
      unconfRes,
      { now: () => nowSec * 1000 }
    )
    expect(unconfRes.statusCode).toBe(503)
    expect(JSON.stringify(unconfRes.body)).not.toContain('VERIFIER_SECRET')
  })

  it('enforces per-IP rate limiting that cannot be bypassed by changing studentAddress', async () => {
    const nowSec = 1_735_000_000
    const { qrToken } = signQrToken({
      questId: 1,
      nowSec,
      secret: process.env.QR_HMAC_SECRET,
    })
    const precheckFn = vi.fn().mockResolvedValue(false)

    for (let i = 0; i < 15; i += 1) {
      const addr = Keypair.random().publicKey()
      const res = createMockRes()
      await issueVoucherHandler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.88' },
          body: { questId: 1, studentAddress: addr, qrToken },
        },
        res,
        { now: () => nowSec * 1000, precheckCompletedFn: precheckFn }
      )
      expect(res.statusCode).toBe(200)
    }

    const blockedRes = createMockRes()
    await issueVoucherHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.88' },
        body: { questId: 1, studentAddress: STUDENT_2, qrToken },
      },
      blockedRes,
      { now: () => nowSec * 1000, precheckCompletedFn: precheckFn }
    )
    expect(blockedRes.statusCode).toBe(429)
    expect(blockedRes.headers['Retry-After']).toBe('60')
  })
})
