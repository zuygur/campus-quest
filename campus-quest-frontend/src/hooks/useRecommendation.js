import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AI_MAX_QUEST_CANDIDATES,
  AI_MAX_TITLE_LENGTH,
  AI_REQUEST_TIMEOUT_MS,
  getEligibleQuestsForRecommendation,
  resolveRecommendationForQuests,
  sanitizeDisplayText,
} from '../recommendation'

export function useRecommendation({
  walletAddressRef,
  loadingCompletedRef,
  questsRef,
  completedQuestsRef,
}) {
  const [recommendation, setRecommendation] = useState(null)
  const [loadingRecommendation, setLoadingRecommendation] = useState(false)

  const recAbortRef = useRef(null)
  const recSeqRef = useRef(0)
  const inFlightRecKeyRef = useRef(null)
  const rawRecommendationRef = useRef(null)

  const abortRecommendationRequest = useCallback(() => {
    recSeqRef.current += 1
    inFlightRecKeyRef.current = null
    if (recAbortRef.current) {
      recAbortRef.current.abort()
      recAbortRef.current = null
    }
    rawRecommendationRef.current = null
    setLoadingRecommendation(false)
  }, [])

  useEffect(() => {
    return () => {
      recSeqRef.current += 1
      if (recAbortRef.current) {
        recAbortRef.current.abort()
        recAbortRef.current = null
      }
    }
  }, [])

  const syncRecommendationFromState = useCallback(
    (address, questList, completedMap) => {
      if (walletAddressRef.current !== address) return
      if (loadingCompletedRef.current) return
      const eligible = getEligibleQuestsForRecommendation(questList, completedMap)
      if (eligible.length === 0) {
        setRecommendation(null)
        return
      }
      const raw = rawRecommendationRef.current
      if (!raw) return
      setRecommendation(
        resolveRecommendationForQuests(raw.candidate, raw.source, eligible)
      )
    },
    [walletAddressRef, loadingCompletedRef]
  )

  const fetchRecommendation = useCallback(
    async (address, currentQuests, currentCompleted = {}, { force = false } = {}) => {
      if (!address || !currentQuests || currentQuests.length === 0) {
        setRecommendation(null)
        return
      }

      // Only recommend verified incomplete quests (completed === false);
      // unknown or unverified statuses are never classified as incomplete.
      const candidateQuests = getEligibleQuestsForRecommendation(
        currentQuests,
        currentCompleted
      )

      if (candidateQuests.length === 0) {
        rawRecommendationRef.current = null
        setRecommendation(null)
        setLoadingRecommendation(false)
        return
      }

      const requestKey = `${address}:${candidateQuests
        .map((q) => `${String(q.id)}:${q.title}:${q.reward_amount}`)
        .join('|')}`

      if (!force && inFlightRecKeyRef.current === requestKey) {
        return
      }

      if (recAbortRef.current) {
        recAbortRef.current.abort()
      }

      const controller = new AbortController()
      recAbortRef.current = controller
      inFlightRecKeyRef.current = requestKey
      const reqId = recSeqRef.current + 1
      recSeqRef.current = reqId

      setLoadingRecommendation(true)
      const timeoutId = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS)

      try {
        const completedTitles = currentQuests
          .filter((q) => currentCompleted[String(q.id)] === true)
          .map((q) => sanitizeDisplayText(q.title, AI_MAX_TITLE_LENGTH))
          .filter(Boolean)
          .slice(0, AI_MAX_QUEST_CANDIDATES)

        const remainingPayload = [...candidateQuests]
          .sort((a, b) =>
            b.reward_amount > a.reward_amount
              ? 1
              : b.reward_amount < a.reward_amount
                ? -1
                : 0
          )
          .slice(0, AI_MAX_QUEST_CANDIDATES)
          .map((q) => ({
            title: sanitizeDisplayText(q.title, AI_MAX_TITLE_LENGTH),
            reward_amount: q.reward_amount,
          }))
          .filter((q) => q.title)

        const response = await fetch('/api/recommend', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            completedTitles,
            remainingQuests: remainingPayload,
          }),
        })

        if (walletAddressRef.current !== address || recSeqRef.current !== reqId) {
          return
        }

        if (response.status === 429) {
          let rateLimitData = null
          try {
            rateLimitData = await response.json()
          } catch {
            rateLimitData = null
          }
          rawRecommendationRef.current = {
            candidate: rateLimitData?.recommendation ?? null,
            source: 'fallback',
          }
        } else if (!response.ok) {
          rawRecommendationRef.current = { candidate: null, source: 'fallback' }
        } else {
          const data = await response.json()
          rawRecommendationRef.current = {
            candidate: data?.recommendation ?? null,
            source: data?.source === 'ai' ? 'ai' : 'fallback',
          }
        }
      } catch {
        if (walletAddressRef.current !== address || recSeqRef.current !== reqId) {
          return
        }
        rawRecommendationRef.current = { candidate: null, source: 'fallback' }
      } finally {
        clearTimeout(timeoutId)
        if (recSeqRef.current === reqId) {
          inFlightRecKeyRef.current = null
          recAbortRef.current = null
          setLoadingRecommendation(false)
        }
      }

      if (walletAddressRef.current === address && recSeqRef.current === reqId) {
        syncRecommendationFromState(
          address,
          questsRef.current,
          completedQuestsRef.current
        )
      }
    },
    [walletAddressRef, questsRef, completedQuestsRef, syncRecommendationFromState]
  )

  return {
    recommendation,
    setRecommendation,
    loadingRecommendation,
    rawRecommendationRef,
    abortRecommendationRequest,
    syncRecommendationFromState,
    fetchRecommendation,
  }
}
