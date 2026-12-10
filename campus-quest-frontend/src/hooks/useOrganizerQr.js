import { useCallback, useEffect, useRef, useState } from 'react'
import { extractErrorMessage } from '../sorobanErrors'
import {
  QR_REFRESH_INTERVAL_MS,
  authenticateOrganizerSession,
  buildClaimUrl,
  fetchOrganizerQrToken,
} from '../voucher'

export function useOrganizerQr({
  voucherMode,
  walletAddress,
  walletAddressRef,
  accountSessionSeqRef,
  setError,
  setFeedback,
}) {
  const [organizerSession, setOrganizerSession] = useState(null)
  const [authenticatingOrganizer, setAuthenticatingOrganizer] = useState(false)
  const [qrQuestId, setQrQuestId] = useState('')
  const [liveQr, setLiveQr] = useState(null)
  const [qrPolling, setQrPolling] = useState(false)
  const [qrError, setQrError] = useState(null)
  const [qrCountdownSec, setQrCountdownSec] = useState(0)

  const qrAbortRef = useRef(null)
  const qrSeqRef = useRef(0)
  const authSeqRef = useRef(0)
  const mountedRef = useRef(true)

  const stopOrganizerQr = useCallback(
    ({ clearData = true, clearError = false } = {}) => {
      qrSeqRef.current += 1
      if (qrAbortRef.current) {
        qrAbortRef.current.abort()
        qrAbortRef.current = null
      }
      setQrPolling(false)
      if (clearData) {
        setLiveQr(null)
        setQrCountdownSec(0)
      }
      if (clearError) {
        setQrError(null)
      }
    },
    []
  )

  const resetOrganizerState = useCallback(() => {
    authSeqRef.current += 1
    stopOrganizerQr({ clearData: true, clearError: true })
    setOrganizerSession(null)
    setAuthenticatingOrganizer(false)
    setQrQuestId('')
  }, [stopOrganizerQr])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      authSeqRef.current += 1
      qrSeqRef.current += 1
      if (qrAbortRef.current) {
        qrAbortRef.current.abort()
        qrAbortRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!voucherMode || !qrPolling || !organizerSession || !walletAddress || qrQuestId === '') {
      return undefined
    }

    let cancelled = false

    async function refreshQr() {
      const seq = ++qrSeqRef.current
      if (qrAbortRef.current) {
        qrAbortRef.current.abort()
      }
      const controller = new AbortController()
      qrAbortRef.current = controller

      try {
        const tokenData = await fetchOrganizerQrToken(qrQuestId, {
          signal: controller.signal,
        })
        if (cancelled || controller.signal.aborted || seq !== qrSeqRef.current) {
          return
        }
        const origin = typeof window !== 'undefined' ? window.location.origin : ''
        const claimUrl = buildClaimUrl(origin, tokenData.questId, tokenData.qrToken)
        setLiveQr({
          ...tokenData,
          claimUrl,
        })
        setQrError(null)
        setQrCountdownSec(
          Math.max(0, tokenData.expiresAt - Math.floor(Date.now() / 1000))
        )
      } catch (err) {
        if (cancelled || controller.signal.aborted || seq !== qrSeqRef.current) {
          return
        }
        setQrPolling(false)
        if (
          err?.code === 'ORGANIZER_SESSION_EXPIRED' ||
          err?.code === 'SESSION_EXPIRED' ||
          err?.status === 401
        ) {
          setOrganizerSession(null)
          setLiveQr(null)
          setQrCountdownSec(0)
          setQrError(
            extractErrorMessage(err) ||
              'Your organizer session has expired. Please authenticate again.'
          )
        } else if (err?.code === 'ORGANIZER_UNAUTHORIZED' || err?.status === 403) {
          setOrganizerSession(null)
          setLiveQr(null)
          setQrCountdownSec(0)
          setQrError(
            extractErrorMessage(err) || 'This wallet is not authorized as an organizer.'
          )
        } else {
          setQrError(
            extractErrorMessage(err) || 'Could not generate organizer check-in QR.'
          )
        }
      }
    }

    refreshQr()
    const pollId = setInterval(refreshQr, QR_REFRESH_INTERVAL_MS)

    return () => {
      cancelled = true
      qrSeqRef.current += 1
      clearInterval(pollId)
      if (qrAbortRef.current) {
        qrAbortRef.current.abort()
        qrAbortRef.current = null
      }
    }
  }, [voucherMode, qrPolling, organizerSession, walletAddress, qrQuestId])

  useEffect(() => {
    if (!liveQr) {
      return undefined
    }

    const timerId = setInterval(() => {
      const remaining = Math.max(0, liveQr.expiresAt - Math.floor(Date.now() / 1000))
      setQrCountdownSec(remaining)
    }, 1000)
    return () => clearInterval(timerId)
  }, [liveQr])

  async function handleOrganizerAuthenticate() {
    if (!voucherMode || !walletAddress || authenticatingOrganizer) return
    const authAddress = walletAddress
    const authSeq = authSeqRef.current + 1
    authSeqRef.current = authSeq
    const sessionSeq = accountSessionSeqRef?.current

    const isCurrentAuthAttempt = () =>
      mountedRef.current &&
      authSeqRef.current === authSeq &&
      walletAddressRef.current === authAddress &&
      (!accountSessionSeqRef || accountSessionSeqRef.current === sessionSeq)

    setError(null)
    setFeedback(null)
    setQrError(null)
    setAuthenticatingOrganizer(true)

    try {
      const session = await authenticateOrganizerSession(authAddress)
      if (!isCurrentAuthAttempt()) {
        return
      }
      setOrganizerSession(session)
      setFeedback('Organizer wallet authenticated for event QR check-ins.')
    } catch (err) {
      if (!isCurrentAuthAttempt()) {
        return
      }
      setOrganizerSession(null)
      const message =
        extractErrorMessage(err) || 'Organizer wallet authentication failed.'
      setQrError(message)
      setError(message)
    } finally {
      if (isCurrentAuthAttempt()) {
        setAuthenticatingOrganizer(false)
      }
    }
  }

  function handleStartLiveQr() {
    if (!voucherMode || !organizerSession) return
    if (qrQuestId === '') {
      setQrError('Select a quest before starting the live check-in QR.')
      return
    }
    setQrError(null)
    setQrPolling(true)
  }

  function handleStopLiveQr() {
    stopOrganizerQr({ clearData: false, clearError: false })
  }

  async function handleCopyClaimUrl() {
    if (!liveQr?.claimUrl) return
    try {
      await navigator.clipboard.writeText(liveQr.claimUrl)
      setFeedback('Event check-in link copied to clipboard!')
    } catch {
      setError('Could not copy check-in link to clipboard.')
    }
  }

  return {
    organizerSession,
    authenticatingOrganizer,
    qrQuestId,
    setQrQuestId,
    liveQr,
    qrPolling,
    qrError,
    qrCountdownSec,
    stopOrganizerQr,
    resetOrganizerState,
    handleOrganizerAuthenticate,
    handleStartLiveQr,
    handleStopLiveQr,
    handleCopyClaimUrl,
  }
}
