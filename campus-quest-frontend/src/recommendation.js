export const AI_REQUEST_TIMEOUT_MS = 8000
export const AI_MAX_QUEST_CANDIDATES = 25
export const AI_MAX_TITLE_LENGTH = 80
export const MAX_REWARD_AMOUNT = 1_000_000_000
const MAX_REWARD_BIGINT = BigInt(MAX_REWARD_AMOUNT)

export function parseSafeRewardAmount(value) {
  if (typeof value === 'bigint') {
    if (value <= 0n || value > MAX_REWARD_BIGINT) return null
    return Number(value)
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_REWARD_AMOUNT) {
      return null
    }
    return value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const stripped = trimmed.replace(/^0+/, '') || '0'
    if (stripped.length > 10) return null
    const parsed = BigInt(stripped)
    if (parsed <= 0n || parsed > MAX_REWARD_BIGINT) return null
    return Number(parsed)
  }
  return null
}

export function sanitizeDisplayText(value, maxLength = 200) {
  if (typeof value !== 'string') return ''
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function getEligibleQuestsForRecommendation(quests, completedQuests) {
  if (!Array.isArray(quests) || !completedQuests) return []
  return quests
    .reduce((acc, q) => {
      if (!q || typeof q.title !== 'string') return acc
      const title = sanitizeDisplayText(q.title, AI_MAX_TITLE_LENGTH)
      if (!title) return acc
      const reward = parseSafeRewardAmount(q.reward_amount)
      if (reward === null) return acc
      if (completedQuests[String(q.id)] !== false) return acc
      acc.push({
        id: q.id,
        title,
        reward_amount: reward,
      })
      return acc
    }, [])
}

export function buildFallbackRecommendation(eligibleQuests) {
  if (!Array.isArray(eligibleQuests) || eligibleQuests.length === 0) {
    return null
  }

  let best = null
  for (let i = 0; i < eligibleQuests.length; i += 1) {
    const item = eligibleQuests[i]
    if (!item || typeof item.title !== 'string') continue
    const title = sanitizeDisplayText(item.title, AI_MAX_TITLE_LENGTH)
    const reward = parseSafeRewardAmount(item.reward_amount)
    if (!title || reward === null) continue
    if (!best || reward > best.reward_amount) {
      best = { title, reward_amount: reward }
    }
  }

  if (!best) return null

  return {
    quest_title: best.title,
    reward_amount: best.reward_amount,
    reason: `Offers ${best.reward_amount} Campus Tokens, the highest available reward among your remaining quests.`,
    source: 'fallback',
  }
}

export function resolveRecommendationForQuests(candidate, source, eligibleQuests) {
  if (!Array.isArray(eligibleQuests) || eligibleQuests.length === 0) {
    return null
  }

  const normalizedEligible = eligibleQuests
    .map((q) => {
      if (!q || typeof q.title !== 'string') return null
      const title = sanitizeDisplayText(q.title, AI_MAX_TITLE_LENGTH)
      const reward = parseSafeRewardAmount(q.reward_amount)
      if (!title || reward === null) return null
      return { ...q, title, reward_amount: reward }
    })
    .filter(Boolean)

  if (normalizedEligible.length === 0) {
    return null
  }

  if (
    candidate &&
    typeof candidate.quest_title === 'string' &&
    candidate.quest_title.trim()
  ) {
    const normalized = sanitizeDisplayText(candidate.quest_title, 120).toLowerCase()
    const matched = normalizedEligible.find((q) => q.title.toLowerCase() === normalized)
    if (matched) {
      const cleanedReason =
        typeof candidate.reason === 'string'
          ? sanitizeDisplayText(candidate.reason, 200)
          : ''
      const reason =
        cleanedReason || 'Recommended next quest based on your current progress.'
      return {
        quest_title: matched.title,
        reward_amount: matched.reward_amount,
        reason,
        source: source === 'ai' ? 'ai' : 'fallback',
      }
    }
  }

  return buildFallbackRecommendation(normalizedEligible)
}
