import { describe, it, expect } from 'vitest'
import {
  AI_REQUEST_TIMEOUT_MS,
  MAX_REWARD_AMOUNT,
  getEligibleQuestsForRecommendation,
  buildFallbackRecommendation,
  parseSafeRewardAmount,
  resolveRecommendationForQuests,
  sanitizeDisplayText,
} from './recommendation.js'

const QUESTS = [
  { id: 1, title: 'Completed Quest', reward_amount: 300 },
  { id: 2, title: 'Unknown Status Quest', reward_amount: 400 },
  { id: 3, title: 'Eligible Low', reward_amount: 40 },
  { id: 4, title: 'Eligible High', reward_amount: 120 },
  { id: 5, title: 'Zero Reward Quest', reward_amount: 0 },
]

describe('recommendation helpers', () => {
  it('defines expected frontend AI timeout constant', () => {
    expect(AI_REQUEST_TIMEOUT_MS).toBe(8000)
  })

  it('filters out completed, unknown, unverified, and non-positive-reward quests', () => {
    const completedMap = {
      '1': true,
      '2': 'unknown',
      '3': false,
      '4': false,
      '5': false,
    }

    const eligible = getEligibleQuestsForRecommendation(QUESTS, completedMap)
    expect(eligible.map((q) => q.id)).toEqual([3, 4])
  })

  it('builds deterministic highest-reward fallback recommendation', () => {
    const completedMap = {
      '1': true,
      '2': 'unknown',
      '3': false,
      '4': false,
      '5': false,
    }
    const eligible = getEligibleQuestsForRecommendation(QUESTS, completedMap)
    const fallback = buildFallbackRecommendation(eligible)

    expect(fallback).toMatchObject({
      quest_title: 'Eligible High',
      reward_amount: 120,
    })
    expect(buildFallbackRecommendation([])).toBeNull()
  })

  it('resolves valid AI recommendation matching an eligible quest', () => {
    const eligible = [QUESTS[2], QUESTS[3]]
    const resolved = resolveRecommendationForQuests(
      {
        quest_title: 'eligible low',
        reward_amount: 999,
        reason: 'Quick and easy starter quest.',
      },
      'ai',
      eligible
    )

    expect(resolved).toEqual({
      quest_title: 'Eligible Low',
      reward_amount: 40,
      reason: 'Quick and easy starter quest.',
      source: 'ai',
    })
  })

  it('never returns a completed or unknown quest even if returned by AI', () => {
    const eligible = [QUESTS[2], QUESTS[3]]
    const resolved = resolveRecommendationForQuests(
      {
        quest_title: 'Completed Quest',
        reward_amount: 300,
        reason: 'Completed already',
      },
      'ai',
      eligible
    )

    expect(resolved.source).toBe('fallback')
    expect(resolved.quest_title).toBe('Eligible High')
    expect(resolved.reward_amount).toBe(120)
  })

  it('returns empty result when no eligible quests exist', () => {
    expect(
      resolveRecommendationForQuests(
        { quest_title: 'Completed Quest', reward_amount: 300, reason: 'Done' },
        'ai',
        []
      )
    ).toBeNull()
  })

  it('sanitizes control and bidi override characters from display strings', () => {
    expect(sanitizeDisplayText('Hello\u0007\u202E World\n  test', 50)).toBe('Hello World test')
    const resolved = resolveRecommendationForQuests(
      {
        quest_title: 'Eligible Low',
        reward_amount: 999999,
        reason: 'Safe\u0000\u2066 text only',
      },
      'ai',
      [QUESTS[2], QUESTS[3]]
    )
    expect(resolved).toEqual({
      quest_title: 'Eligible Low',
      reward_amount: 40,
      reason: 'Safe text only',
      source: 'ai',
    })
  })

  it('handles BigInt and decimal-string rewards and rejects values exceeding MAX_REWARD_AMOUNT without precision loss', () => {
    expect(parseSafeRewardAmount(BigInt(MAX_REWARD_AMOUNT))).toBe(MAX_REWARD_AMOUNT)
    expect(parseSafeRewardAmount(String(MAX_REWARD_AMOUNT))).toBe(MAX_REWARD_AMOUNT)
    expect(parseSafeRewardAmount(BigInt(MAX_REWARD_AMOUNT) + 1n)).toBeNull()
    expect(parseSafeRewardAmount('9007199254740993')).toBeNull()
    expect(parseSafeRewardAmount(9007199254740993n)).toBeNull()

    const mixedQuests = [
      { id: 1n, title: 'BigInt Quest', reward_amount: 250n },
      { id: 2n, title: 'String Quest', reward_amount: '400' },
      { id: 3n, title: 'Oversized BigInt Quest', reward_amount: 9007199254740993n },
      { id: 4n, title: 'Oversized String Quest', reward_amount: '1000000001' },
    ]
    const completedMap = { '1': false, '2': false, '3': false, '4': false }

    const eligible = getEligibleQuestsForRecommendation(mixedQuests, completedMap)
    expect(eligible).toEqual([
      { id: 1n, title: 'BigInt Quest', reward_amount: 250 },
      { id: 2n, title: 'String Quest', reward_amount: 400 },
    ])

    const fallback = buildFallbackRecommendation(mixedQuests)
    expect(fallback).toMatchObject({
      quest_title: 'String Quest',
      reward_amount: 400,
    })

    const resolvedDirect = resolveRecommendationForQuests(
      { quest_title: 'BigInt Quest', reason: 'Strong reward.' },
      'ai',
      mixedQuests
    )
    expect(resolvedDirect).toEqual({
      quest_title: 'BigInt Quest',
      reward_amount: 250,
      reason: 'Strong reward.',
      source: 'ai',
    })
  })
})
