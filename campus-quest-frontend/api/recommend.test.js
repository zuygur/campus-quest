// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import handler, {
  buildFallbackRecommendation,
  MAX_COMPLETED_TITLES,
  MAX_REMAINING_QUESTS,
  MAX_REWARD_AMOUNT,
  MAX_TITLE_LENGTH,
  PROVIDER_TIMEOUT_MS,
  RATE_LIMIT_MAX_REQUESTS,
  resetRecommendSecurityState,
} from './recommend.js'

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

const SAMPLE_QUESTS = [
  { id: 1, title: 'Attend Orientation', reward_amount: 50 },
  { id: 2, title: 'Hackathon Finalist', reward_amount: 250 },
  { id: 3, title: 'Library Workshop', reward_amount: 100 },
]

function createAiFetchMock(content, captureCalls = null) {
  return vi.fn(async (url, init) => {
    if (captureCalls) {
      captureCalls.push({ url, init, parsedBody: JSON.parse(init.body) })
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content } }],
      }),
    }
  })
}

describe('/api/recommend handler security & reliability', () => {
  let originalApiKey
  let originalAllowedOrigins

  beforeEach(() => {
    originalApiKey = process.env.OPENROUTER_API_KEY
    originalAllowedOrigins = process.env.ALLOWED_ORIGINS
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key'
    delete process.env.ALLOWED_ORIGINS
    resetRecommendSecurityState()
  })

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env.OPENROUTER_API_KEY
    } else {
      process.env.OPENROUTER_API_KEY = originalApiKey
    }
    if (originalAllowedOrigins === undefined) {
      delete process.env.ALLOWED_ORIGINS
    } else {
      process.env.ALLOWED_ORIGINS = originalAllowedOrigins
    }
    vi.restoreAllMocks()
  })

  it('rejects non-POST requests with 405 and sets security headers', async () => {
    const req = { method: 'GET', body: {} }
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(405)
    expect(res.body).toEqual({ error: 'Method not allowed' })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff')
  })

  it('rejects disallowed cross-origin requests with 403', async () => {
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://evil-attacker.example',
        host: 'campus-quest-six.vercel.app',
        'content-type': 'application/json',
      },
      body: { remainingQuests: SAMPLE_QUESTS },
    }
    const res = createMockRes()
    const fetchFn = vi.fn()

    await handler(req, res, { fetchFn })

    expect(res.statusCode).toBe(403)
    expect(res.body).toEqual({ error: 'Origin not allowed' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('rejects non-JSON content types with 415', async () => {
    const req = {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: { remainingQuests: SAMPLE_QUESTS },
    }
    const res = createMockRes()

    await handler(req, res)

    expect(res.statusCode).toBe(415)
    expect(res.body.error).toContain('Unsupported media type')
  })

  it('rejects malformed payloads, invalid types, and bad reward amounts with 400', async () => {
    const fetchFn = vi.fn()
    const badBodies = [
      '{"broken":',
      ['not', 'an', 'object'],
      { completedTitles: 'not-an-array', remainingQuests: SAMPLE_QUESTS },
      { completedTitles: [123], remainingQuests: SAMPLE_QUESTS },
      { remainingQuests: 'not-an-array' },
      { remainingQuests: [{ title: 'Bad Reward', reward_amount: 0 }] },
      { remainingQuests: [{ title: 'Negative Reward', reward_amount: -10 }] },
      { remainingQuests: [{ title: '', reward_amount: 10 }] },
    ]

    for (const body of badBodies) {
      const req = { method: 'POST', body }
      const res = createMockRes()
      await handler(req, res, { fetchFn })
      expect(res.statusCode).toBe(400)
      expect(res.body.error).toBeTruthy()
    }
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('rejects oversized inputs (payload bytes, quest count, completed count, title length)', async () => {
    const fetchFn = vi.fn()

    const tooManyQuests = Array.from({ length: MAX_REMAINING_QUESTS + 1 }, (_, i) => ({
      title: `Quest ${i + 1}`,
      reward_amount: 10,
    }))
    const res1 = createMockRes()
    await handler({ method: 'POST', body: { remainingQuests: tooManyQuests } }, res1, {
      fetchFn,
    })
    expect(res1.statusCode).toBe(400)

    const tooManyCompleted = Array.from(
      { length: MAX_COMPLETED_TITLES + 1 },
      (_, i) => `Done ${i + 1}`
    )
    const res2 = createMockRes()
    await handler(
      {
        method: 'POST',
        body: { completedTitles: tooManyCompleted, remainingQuests: SAMPLE_QUESTS },
      },
      res2,
      { fetchFn }
    )
    expect(res2.statusCode).toBe(400)

    const longTitle = 'A'.repeat(MAX_TITLE_LENGTH + 1)
    const res3 = createMockRes()
    await handler(
      {
        method: 'POST',
        body: { remainingQuests: [{ title: longTitle, reward_amount: 20 }] },
      },
      res3,
      { fetchFn }
    )
    expect(res3.statusCode).toBe(400)

    const hugeRaw = JSON.stringify({
      completedTitles: ['A'],
      padding: 'X'.repeat(20 * 1024),
    })
    const res4 = createMockRes()
    await handler({ method: 'POST', body: hugeRaw }, res4, { fetchFn })
    expect(res4.statusCode).toBe(413)

    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('ignores client-injected model/max_tokens/role/walletAddress overrides', async () => {
    const captured = []
    const fetchFn = createAiFetchMock(
      JSON.stringify({
        quest_title: 'Library Workshop',
        reward_amount: 100,
        reason: 'Great fit.',
      }),
      captured
    )

    const req = {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      body: {
        model: 'openai/gpt-4o',
        max_tokens: 99999,
        temperature: 2.0,
        walletAddress: 'GFAKEWALLET',
        role: 'admin',
        completedTitles: ['Intro Event'],
        remainingQuests: SAMPLE_QUESTS,
      },
    }
    const res = createMockRes()

    await handler(req, res, { fetchFn })

    expect(res.statusCode).toBe(200)
    expect(res.body.source).toBe('ai')
    expect(captured).toHaveLength(1)
    expect(captured[0].parsedBody.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free')
    expect(captured[0].parsedBody.max_tokens).toBe(180)
    expect(captured[0].parsedBody.messages[0].role).toBe('system')
    expect(captured[0].parsedBody.messages[1].role).toBe('user')
  })

  it('enforces per-IP rate limit with HTTP 429 + safe fallback and resists parameter spoofing', async () => {
    const fetchFn = vi.fn(async (_url, init) => {
      const parsed = JSON.parse(init.body)
      const firstTitle = JSON.parse(parsed.messages[1].content).remaining_quests[0].title
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  quest_title: firstTitle,
                  reward_amount: 10,
                  reason: 'Suggested quest.',
                }),
              },
            },
          ],
        }),
      }
    })

    const fixedNow = () => 1_700_000_000_000

    for (let i = 0; i < RATE_LIMIT_MAX_REQUESTS; i += 1) {
      const req = {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.42' },
        body: {
          walletAddress: `GUSER${i}`,
          completedTitles: [`Completed ${i}`],
          remainingQuests: SAMPLE_QUESTS,
        },
      }
      const res = createMockRes()
      await handler(req, res, { fetchFn, now: fixedNow })
      expect(res.statusCode).toBe(200)
    }

    const callsBeforeLimit = fetchFn.mock.calls.length

    // 11th request from same IP changes walletAddress & payload to try bypassing -> must 429!
    const blockedReq = {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.42' },
      body: {
        walletAddress: 'GDIFFERENT_SPOOFED_WALLET',
        completedTitles: ['Different'],
        remainingQuests: [{ title: 'Fresh Quest', reward_amount: 90 }],
      },
    }
    const blockedRes = createMockRes()
    await handler(blockedReq, blockedRes, { fetchFn, now: fixedNow })

    expect(blockedRes.statusCode).toBe(429)
    expect(blockedRes.headers['Retry-After']).toBe('60')
    expect(blockedRes.body).toMatchObject({
      source: 'fallback',
      rateLimited: true,
      recommendation: {
        quest_title: 'Fresh Quest',
        reward_amount: 90,
      },
    })
    expect(fetchFn).toHaveBeenCalledTimes(callsBeforeLimit)

    // Different IP still works cleanly
    const otherIpReq = {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.99' },
      body: { remainingQuests: [{ title: 'New IP Quest', reward_amount: 75 }] },
    }
    const otherIpRes = createMockRes()
    await handler(otherIpReq, otherIpRes, { fetchFn, now: fixedNow })
    expect(otherIpRes.statusCode).toBe(200)
  })

  it('enforces global burst limit across distinct IPs with HTTP 429', async () => {
    const fetchFn = createAiFetchMock(
      JSON.stringify({
        quest_title: 'Attend Orientation',
        reward_amount: 50,
        reason: 'Start here.',
      })
    )
    const fixedNow = () => 1_700_000_000_000

    for (let i = 0; i < 3; i += 1) {
      const res = createMockRes()
      await handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': `192.0.2.${i + 1}` },
          body: { remainingQuests: SAMPLE_QUESTS },
        },
        res,
        { fetchFn, now: fixedNow, globalLimitMax: 3 }
      )
      expect(res.statusCode).toBe(200)
    }

    const fourthRes = createMockRes()
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '192.0.2.99' },
        body: { remainingQuests: SAMPLE_QUESTS },
      },
      fourthRes,
      { fetchFn, now: fixedNow, globalLimitMax: 3 }
    )
    expect(fourthRes.statusCode).toBe(429)
    expect(fourthRes.body.source).toBe('fallback')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('coalesces concurrent identical requests and serves TTL-cached responses', async () => {
    let resolveProvider
    const fetchFn = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveProvider = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        quest_title: 'Library Workshop',
                        reward_amount: 100,
                        reason: 'Coalesced response.',
                      }),
                    },
                  },
                ],
              }),
            })
        })
    )

    const fixedNow = () => 1_700_000_000_000
    const resA = createMockRes()
    const resB = createMockRes()

    const pA = handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.1' },
        body: { remainingQuests: SAMPLE_QUESTS },
      },
      resA,
      { fetchFn, now: fixedNow }
    )
    const pB = handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.2' },
        body: { remainingQuests: SAMPLE_QUESTS },
      },
      resB,
      { fetchFn, now: fixedNow }
    )

    resolveProvider()
    await Promise.all([pA, pB])

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(resA.body).toEqual(resB.body)
    expect(resA.body.source).toBe('ai')

    // Subsequent identical request within TTL uses cache
    const resC = createMockRes()
    await handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.3' },
        body: { remainingQuests: SAMPLE_QUESTS },
      },
      resC,
      { fetchFn, now: fixedNow }
    )
    expect(resC.statusCode).toBe(200)
    expect(resC.body.source).toBe('ai')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('returns empty recommendation when remainingQuests is empty', async () => {
    const fetchFn = vi.fn()
    const req = { method: 'POST', body: { remainingQuests: [] } }
    const res = createMockRes()

    await handler(req, res, { fetchFn })

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ recommendation: null, source: 'empty' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('returns deterministic highest-reward fallback when API key is missing', async () => {
    delete process.env.OPENROUTER_API_KEY
    const fetchFn = vi.fn()
    const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
    const res = createMockRes()

    await handler(req, res, { fetchFn })

    expect(res.statusCode).toBe(200)
    expect(res.body.source).toBe('fallback')
    expect(res.body.recommendation.quest_title).toBe('Hackathon Finalist')
    expect(res.body.recommendation.reward_amount).toBe(250)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('parses AI output with think blocks and code fences and strips control chars', async () => {
    const fetchFn = createAiFetchMock(
      '<think>Comparing options...</think>\n```json\n{"quest_title": "Library Workshop", "reward_amount": 9999, "reason": "Great\\u0007\\u202E mid-sized quest to build momentum."}\n```'
    )

    const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
    const res = createMockRes()

    await handler(req, res, { fetchFn })

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toBe(200)
    expect(res.body.source).toBe('ai')
    expect(res.body.recommendation).toEqual({
      quest_title: 'Library Workshop',
      reward_amount: 100,
      reason: 'Great mid-sized quest to build momentum.',
    })
  })

  it('falls back cleanly without leaking provider errors on HTTP 429/5xx or thrown exceptions', async () => {
    for (const status of [429, 502, 503]) {
      const fetchFn = vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({
          error: { message: 'sk-or-secret-leak internal provider trace' },
        }),
      })
      const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
      const res = createMockRes()

      await handler(req, res, { fetchFn })

      expect(res.statusCode).toBe(200)
      expect(res.body.source).toBe('fallback')
      expect(res.body.recommendation.quest_title).toBe('Hackathon Finalist')
      expect(JSON.stringify(res.body)).not.toContain('sk-or-secret-leak')
    }

    const throwingFetch = vi
      .fn()
      .mockRejectedValue(new Error('Network failure Bearer secret-token-123'))
    const errRes = createMockRes()
    await handler({ method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }, errRes, {
      fetchFn: throwingFetch,
    })
    expect(errRes.statusCode).toBe(200)
    expect(errRes.body.source).toBe('fallback')
    expect(JSON.stringify(errRes.body)).not.toContain('secret-token-123')
  })

  it('falls back cleanly when AI output is malformed, non-object, overly nested, or empty', async () => {
    const malformedOutputs = [
      '',
      'not json at all',
      '[]',
      '"just a string"',
      '{"reason":"missing title"}',
      '{"quest_title":"Library Workshop","reward_amount":{"nested":true}}',
    ]

    for (const content of malformedOutputs) {
      const fetchFn = createAiFetchMock(content)
      const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
      const res = createMockRes()

      await handler(req, res, { fetchFn })

      expect(res.statusCode).toBe(200)
      expect(res.body.source).toBe('fallback')
      expect(res.body.recommendation.quest_title).toBe('Hackathon Finalist')
    }
  })

  it('falls back cleanly when AI recommends a quest not in remainingQuests', async () => {
    const fetchFn = createAiFetchMock(
      JSON.stringify({
        quest_title: 'Hallucinated Quest',
        reward_amount: 500,
        reason: 'Non-existent quest.',
      })
    )

    const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
    const res = createMockRes()

    await handler(req, res, { fetchFn })

    expect(res.statusCode).toBe(200)
    expect(res.body.source).toBe('fallback')
    expect(res.body.recommendation.quest_title).toBe('Hackathon Finalist')
    expect(res.body.recommendation.reward_amount).toBe(250)
  })

  it('aborts slow upstream request via timeout and returns fallback', async () => {
    const fetchFn = vi.fn((_url, { signal }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('Aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    })

    const req = { method: 'POST', body: { remainingQuests: SAMPLE_QUESTS } }
    const res = createMockRes()

    await handler(req, res, { timeoutMs: 20, fetchFn })

    expect(PROVIDER_TIMEOUT_MS).toBe(6500)
    expect(res.statusCode).toBe(200)
    expect(res.body.source).toBe('fallback')
    expect(res.body.recommendation.quest_title).toBe('Hackathon Finalist')
  })

  it('buildFallbackRecommendation returns null for empty list and top reward otherwise', () => {
    expect(buildFallbackRecommendation([])).toBeNull()
    expect(buildFallbackRecommendation(SAMPLE_QUESTS)).toMatchObject({
      quest_title: 'Hackathon Finalist',
      reward_amount: 250,
    })
  })

  it('rejects rewards exceeding MAX_REWARD_AMOUNT without precision loss and accepts valid decimal strings up to limit', async () => {
    const fetchFn = vi.fn()
    const oversizedBodies = [
      { remainingQuests: [{ title: 'Too High Num', reward_amount: MAX_REWARD_AMOUNT + 1 }] },
      { remainingQuests: [{ title: 'Too High Str', reward_amount: String(MAX_REWARD_AMOUNT + 1) }] },
      { remainingQuests: [{ title: 'Imprecise Huge Str', reward_amount: '9007199254740993' }] },
      { remainingQuests: [{ title: 'Fractional Reward', reward_amount: 50.5 }] },
    ]

    for (const body of oversizedBodies) {
      const res = createMockRes()
      await handler({ method: 'POST', body }, res, { fetchFn })
      expect(res.statusCode).toBe(400)
      expect(res.body.error).toBeTruthy()
    }
    expect(fetchFn).not.toHaveBeenCalled()

    delete process.env.OPENROUTER_API_KEY
    const okRes = createMockRes()
    await handler(
      {
        method: 'POST',
        body: {
          remainingQuests: [
            { title: 'Max Valid Quest', reward_amount: String(MAX_REWARD_AMOUNT) },
            { title: 'Small Quest', reward_amount: '50' },
          ],
        },
      },
      okRes,
      { fetchFn }
    )
    expect(okRes.statusCode).toBe(200)
    expect(okRes.body.source).toBe('fallback')
    expect(okRes.body.recommendation).toMatchObject({
      quest_title: 'Max Valid Quest',
      reward_amount: MAX_REWARD_AMOUNT,
    })

    expect(
      buildFallbackRecommendation([
        { title: 'BigInt Low', reward_amount: 50n },
        { title: 'String High', reward_amount: '250' },
        { title: 'Oversized Ignored', reward_amount: 9007199254740993n },
      ])
    ).toMatchObject({
      quest_title: 'String High',
      reward_amount: 250,
    })
  })
})
