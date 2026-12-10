import { useEffect, useRef, useState } from 'react'
import {
  connectWallet,
  disconnectWallet,
  subscribeToWalletEvents,
} from './wallet'
import {
  getTokenBalance,
  hasCompletedQuest,
  completeQuest,
  redeemReward,
  getAllQuests,
  createQuest,
  getAllRewards,
  createReward,
  editReward,
} from './campusQuest'
import {
  extractErrorMessage,
  parsePositiveI128Input,
  parseU64Input,
} from './sorobanErrors'
import { getEligibleQuestsForRecommendation } from './recommendation'
import {
  getQuestAbiMode,
  isVoucherClaimEnabled,
  parseClaimInput,
  parseClaimParamsFromSearch,
  requestQuestVoucher,
} from './voucher'
import {
  ADMIN_ADDRESS,
  DEFAULT_BADGE_DEFINITIONS,
  DEFAULT_UPCOMING_QUESTS,
  DEMO_LEADERBOARD_ACCOUNTS,
  MAX_COMPLETION_CONCURRENCY,
  SUCCESS_AUTO_DISMISS_MS,
  TX_STAGE_LABELS,
} from './constants/appConfig'
import { mapWithConcurrency, parseBigIntSafe } from './utils/format'
import { useOrganizerQr } from './hooks/useOrganizerQr'
import { useRecommendation } from './hooks/useRecommendation'
import Topbar from './components/Topbar'
import NavigationDrawer from './components/NavigationDrawer'
import NotificationBanners from './components/NotificationBanners'
import ConnectWalletView from './components/ConnectWalletView'
import OnboardingModal from './components/OnboardingModal'
import HomeQuestsView from './features/quests/HomeQuestsView'
import LeaderboardView from './features/leaderboard/LeaderboardView'
import UpcomingQuestsView from './features/upcoming/UpcomingQuestsView'
import BadgesView from './features/badges/BadgesView'
import RewardStoreView from './features/rewards/RewardStoreView'
import OrganizerQrView from './features/organizer/OrganizerQrView'
import './App.css'

function App() {
  const [walletAddress, setWalletAddress] = useState(null)
  const [connecting, setConnecting] = useState(false)
  const [balance, setBalance] = useState(null)
  const [loadingBalance, setLoadingBalance] = useState(false)
  const [error, setError] = useState(null)
  const [completedQuests, setCompletedQuests] = useState({})
  const [loadingCompletedQuests, setLoadingCompletedQuests] = useState(false)
  const [completionError, setCompletionError] = useState(null)
  const [txState, setTxState] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [quests, setQuests] = useState([])
  const [loadingQuests, setLoadingQuests] = useState(false)

  // Admin: Home Quest creation
  const [newQuestId, setNewQuestId] = useState('')
  const [newQuestTitle, setNewQuestTitle] = useState('')
  const [newQuestReward, setNewQuestReward] = useState('')

  // Admin: Reward creation & editing
  const [rewards, setRewards] = useState([])
  const [loadingRewards, setLoadingRewards] = useState(false)
  const [newRewardId, setNewRewardId] = useState('')
  const [newRewardTitle, setNewRewardTitle] = useState('')
  const [newRewardCost, setNewRewardCost] = useState('')
  const [editRewardId, setEditRewardId] = useState('')
  const [editRewardTitle, setEditRewardTitle] = useState('')
  const [editRewardCost, setEditRewardCost] = useState('')

  // Admin: Local preview state for Upcoming Quests and Badges (non-persistent)
  const [upcomingQuests, setUpcomingQuests] = useState(DEFAULT_UPCOMING_QUESTS)
  const [upcomingTitle, setUpcomingTitle] = useState('')
  const [upcomingDate, setUpcomingDate] = useState('')
  const [upcomingReward, setUpcomingReward] = useState('')
  const [upcomingDescription, setUpcomingDescription] = useState('')
  const [editingUpcomingId, setEditingUpcomingId] = useState(null)

  const [badgeDefinitions, setBadgeDefinitions] = useState(DEFAULT_BADGE_DEFINITIONS)
  const [badgeTitle, setBadgeTitle] = useState('')
  const [badgeIcon, setBadgeIcon] = useState('🏅')
  const [badgeMetric, setBadgeMetric] = useState('completedCount')
  const [badgeThreshold, setBadgeThreshold] = useState('')
  const [badgeDescription, setBadgeDescription] = useState('')

  const voucherMode = isVoucherClaimEnabled()
  const abiMode = getQuestAbiMode()

  const [activeTab, setActiveTab] = useState('home')
  const [questTab, setQuestTab] = useState('available')
  const [pendingScrollQuestId, setPendingScrollQuestId] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [walletMenuOpen, setWalletMenuOpen] = useState(false)
  const [leaderboard, setLeaderboard] = useState([])
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false)
  const [leaderboardError, setLeaderboardError] = useState(null)
  const [showOnboarding, setShowOnboarding] = useState(false)

  const [activeQrClaim, setActiveQrClaim] = useState(() => {
    if (typeof window === 'undefined') return null
    const parsed = parseClaimParamsFromSearch(window.location.search)
    return parsed ? { ...parsed, source: 'url' } : null
  })
  const [claimInput, setClaimInput] = useState('')

  const questRefs = useRef({})
  const walletAddressRef = useRef(null)
  const accountSessionSeqRef = useRef(0)
  const activeQrClaimRef = useRef(activeQrClaim)
  const activeTxRef = useRef(false)
  const pendingWalletEventRef = useRef(null)
  const questsRef = useRef([])
  const completedQuestsRef = useRef({})
  const loadingCompletedRef = useRef(false)

  const {
    recommendation,
    setRecommendation,
    loadingRecommendation,
    rawRecommendationRef,
    abortRecommendationRequest,
    syncRecommendationFromState,
    fetchRecommendation,
  } = useRecommendation({
    walletAddressRef,
    loadingCompletedRef,
    questsRef,
    completedQuestsRef,
  })

  const {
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
  } = useOrganizerQr({
    voucherMode,
    walletAddress,
    walletAddressRef,
    accountSessionSeqRef,
    setError,
    setFeedback,
  })

  useEffect(() => {
    walletAddressRef.current = walletAddress
  }, [walletAddress])

  useEffect(() => {
    activeQrClaimRef.current = activeQrClaim
  }, [activeQrClaim])

  useEffect(() => {
    if (!feedback) return undefined
    const timer = setTimeout(() => {
      setFeedback(null)
    }, SUCCESS_AUTO_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [feedback])

  function clearDraftForms() {
    setNewQuestId('')
    setNewQuestTitle('')
    setNewQuestReward('')
    setNewRewardId('')
    setNewRewardTitle('')
    setNewRewardCost('')
    setEditRewardId('')
    setEditRewardTitle('')
    setEditRewardCost('')
    setUpcomingTitle('')
    setUpcomingDate('')
    setUpcomingReward('')
    setUpcomingDescription('')
    setEditingUpcomingId(null)
    setBadgeTitle('')
    setBadgeIcon('🏅')
    setBadgeMetric('completedCount')
    setBadgeThreshold('')
    setBadgeDescription('')
    setClaimInput('')
  }

  function isActiveAccountSession(address, sessionSeq) {
    return (
      Boolean(address) &&
      walletAddressRef.current === address &&
      accountSessionSeqRef.current === sessionSeq
    )
  }

  function resetAccountScopedState({ nextAddress = null, markLoading = false } = {}) {
    const previousAddress = walletAddressRef.current
    const nextSessionSeq = accountSessionSeqRef.current + 1
    accountSessionSeqRef.current = nextSessionSeq
    walletAddressRef.current = nextAddress
    questsRef.current = []
    completedQuestsRef.current = {}
    loadingCompletedRef.current = false
    abortRecommendationRequest()
    resetOrganizerState()
    if (previousAddress && activeQrClaimRef.current?.source === 'manual') {
      clearActiveQrClaim()
    }

    setWalletAddress(nextAddress)
    setBalance(null)
    setLoadingBalance(markLoading)
    setCompletedQuests({})
    setLoadingCompletedQuests(false)
    setCompletionError(null)
    setQuests([])
    setLoadingQuests(markLoading)
    setRewards([])
    setLoadingRewards(markLoading)
    setRecommendation(null)
    setLeaderboard([])
    setLeaderboardError(null)
    setLoadingLeaderboard(markLoading)
    setActiveTab('home')
    setQuestTab('available')
    setPendingScrollQuestId(null)
    setWalletMenuOpen(false)
    setMenuOpen(false)
    setUpcomingQuests(DEFAULT_UPCOMING_QUESTS)
    setBadgeDefinitions(DEFAULT_BADGE_DEFINITIONS)
    clearDraftForms()

    return nextSessionSeq
  }

  function closeOnboarding() {
    localStorage.setItem('campusquest_onboarding', 'true')
    setShowOnboarding(false)
  }

  async function refreshBalance(address, { sessionSeq = accountSessionSeqRef.current } = {}) {
    if (!isActiveAccountSession(address, sessionSeq)) return false
    setLoadingBalance(true)
    try {
      const result = await getTokenBalance(address)
      if (!isActiveAccountSession(address, sessionSeq)) return false
      setBalance(result.toString())
      return true
    } catch (err) {
      if (!isActiveAccountSession(address, sessionSeq)) return false
      setBalance(null)
      setError(extractErrorMessage(err) || 'Could not fetch token balance.')
      return false
    } finally {
      if (isActiveAccountSession(address, sessionSeq)) {
        setLoadingBalance(false)
      }
    }
  }

  async function refreshQuests(address, { sessionSeq = accountSessionSeqRef.current } = {}) {
    if (!isActiveAccountSession(address, sessionSeq)) return null
    setLoadingQuests(true)
    try {
      const data = await getAllQuests(address)
      if (!isActiveAccountSession(address, sessionSeq)) return null
      questsRef.current = data
      setQuests(data)
      return data
    } catch (err) {
      if (!isActiveAccountSession(address, sessionSeq)) return null
      setError(extractErrorMessage(err) || 'Could not load quests.')
      return null
    } finally {
      if (isActiveAccountSession(address, sessionSeq)) {
        setLoadingQuests(false)
      }
    }
  }

  async function refreshRewards(address, { sessionSeq = accountSessionSeqRef.current } = {}) {
    if (!isActiveAccountSession(address, sessionSeq)) return null
    setLoadingRewards(true)
    try {
      const data = await getAllRewards(address)
      if (!isActiveAccountSession(address, sessionSeq)) return null
      setRewards(data)
      return data
    } catch (err) {
      if (!isActiveAccountSession(address, sessionSeq)) return null
      setError(extractErrorMessage(err) || 'Could not load rewards.')
      return null
    } finally {
      if (isActiveAccountSession(address, sessionSeq)) {
        setLoadingRewards(false)
      }
    }
  }

  async function refreshLeaderboard(
    address = walletAddressRef.current,
    { sessionSeq = accountSessionSeqRef.current } = {}
  ) {
    if (!isActiveAccountSession(address, sessionSeq)) return
    setLoadingLeaderboard(true)
    setLeaderboardError(null)

    try {
      const trackedAccounts = DEMO_LEADERBOARD_ACCOUNTS.map((user) => ({
        ...user,
        isCurrentUser: Boolean(address && user.address === address),
      }))

      if (
        address &&
        !trackedAccounts.some((user) => user.address === address)
      ) {
        trackedAccounts.unshift({
          name: 'Connected Wallet',
          address,
          isDemo: false,
          isCurrentUser: true,
        })
      }

      const settled = await Promise.allSettled(
        trackedAccounts.map(async (user) => {
          const userBalance = await getTokenBalance(user.address)
          const parsedUserBalance = parseBigIntSafe(userBalance)
          if (parsedUserBalance === null) {
            throw new Error('Invalid token balance received for leaderboard account.')
          }
          return {
            entry: {
              ...user,
              balance: parsedUserBalance.toString(),
              balanceUnavailable: false,
            },
            balanceBigInt: parsedUserBalance,
          }
        })
      )

      if (!isActiveAccountSession(address, sessionSeq)) return

      const validEntries = []
      const failedEntries = []
      let firstErrorMessage = null
      let currentUserFailed = false

      settled.forEach((outcome, index) => {
        const account = trackedAccounts[index]
        if (outcome.status === 'fulfilled') {
          validEntries.push(outcome.value)
        } else {
          if (!firstErrorMessage) {
            firstErrorMessage =
              extractErrorMessage(outcome.reason) || 'Could not load token balances.'
          }
          if (account.isCurrentUser) {
            currentUserFailed = true
          }
          failedEntries.push({
            ...account,
            balance: null,
            balanceUnavailable: true,
          })
        }
      })

      if (validEntries.length === 0) {
        setLeaderboard([])
        setLeaderboardError(firstErrorMessage || 'Could not load leaderboard.')
        return
      }

      validEntries.sort((a, b) =>
        b.balanceBigInt > a.balanceBigInt
          ? 1
          : b.balanceBigInt < a.balanceBigInt
            ? -1
            : 0
      )

      const sortedValid = validEntries.map((item) => item.entry)

      if (failedEntries.length > 0) {
        setLeaderboard([...sortedValid, ...failedEntries])
        setLeaderboardError(
          currentUserFailed
            ? `Could not load balance for your connected wallet (${failedEntries.length} account${failedEntries.length > 1 ? 's' : ''} failed). Showing partial leaderboard only; rankings may be incomplete.`
            : `Could not load balance for ${failedEntries.length} leaderboard account${failedEntries.length > 1 ? 's' : ''}. Showing partial results only; rankings may be incomplete.`
        )
      } else {
        setLeaderboard(sortedValid)
        setLeaderboardError(null)
      }
    } catch (err) {
      if (isActiveAccountSession(address, sessionSeq)) {
        setLeaderboard([])
        setLeaderboardError(extractErrorMessage(err) || 'Could not load leaderboard.')
      }
    } finally {
      if (isActiveAccountSession(address, sessionSeq)) {
        setLoadingLeaderboard(false)
      }
    }
  }

  async function refreshCompletedQuests(
    address,
    questList,
    { sessionSeq = accountSessionSeqRef.current } = {}
  ) {
    if (!isActiveAccountSession(address, sessionSeq)) {
      return completedQuestsRef.current
    }

    if (!questList || questList.length === 0) {
      completedQuestsRef.current = {}
      loadingCompletedRef.current = false
      setCompletedQuests({})
      setCompletionError(null)
      setRecommendation(null)
      return {}
    }

    loadingCompletedRef.current = true
    setLoadingCompletedQuests(true)
    setCompletionError(null)

    try {
      const entries = await mapWithConcurrency(
        questList,
        MAX_COMPLETION_CONCURRENCY,
        async (quest) => {
          try {
            const completed = await hasCompletedQuest(quest.id, address)
            return [String(quest.id), Boolean(completed), null]
          } catch (err) {
            return [String(quest.id), 'unknown', err]
          }
        }
      )

      if (!isActiveAccountSession(address, sessionSeq)) {
        return completedQuestsRef.current
      }

      const results = Object.fromEntries(entries.map(([id, status]) => [id, status]))
      const failedCount = entries.filter(([, status]) => status === 'unknown').length

      completedQuestsRef.current = results
      setCompletedQuests(results)
      if (failedCount > 0) {
        setCompletionError(
          `Could not verify completion status for ${failedCount} quest${failedCount > 1 ? 's' : ''}. Please retry before completing.`
        )
      }
      return results
    } finally {
      if (isActiveAccountSession(address, sessionSeq)) {
        loadingCompletedRef.current = false
        setLoadingCompletedQuests(false)
        syncRecommendationFromState(address, questList, completedQuestsRef.current)
      }
    }
  }

  async function loadDashboardData(address, sessionSeq = accountSessionSeqRef.current) {
    if (!isActiveAccountSession(address, sessionSeq)) return

    // Wait for quest completion verification before requesting AI recommendations
    // so completed/unknown statuses are never misclassified, while running balance/rewards/leaderboard in parallel.
    const questsFlow = refreshQuests(address, { sessionSeq }).then(async (questList) => {
      if (!questList || !isActiveAccountSession(address, sessionSeq)) return
      const completed = await refreshCompletedQuests(address, questList, { sessionSeq })
      if (!isActiveAccountSession(address, sessionSeq)) return
      await fetchRecommendation(address, questList, completed)
    })

    await Promise.all([
      refreshBalance(address, { sessionSeq }),
      refreshRewards(address, { sessionSeq }),
      refreshLeaderboard(address, { sessionSeq }),
      questsFlow,
    ])
  }

  function applyAccountSwitch(nextAddress) {
    const nextSessionSeq = resetAccountScopedState({
      nextAddress,
      markLoading: true,
    })
    loadDashboardData(nextAddress, nextSessionSeq)
  }

  function flushPendingWalletEvent(hadError) {
    const pending = pendingWalletEventRef.current
    pendingWalletEventRef.current = null
    if (!pending) return

    if (pending.type === 'disconnect') {
      resetAccountScopedState({ nextAddress: null, markLoading: false })
      if (!hadError) {
        setFeedback(null)
        setError('Wallet disconnected.')
      }
      return
    }

    if (pending.type === 'account' && pending.address) {
      if (!hadError) {
        setError(null)
        setFeedback('Wallet account updated. Refreshing data...')
      }
      applyAccountSwitch(pending.address)
      return
    }

    if (pending.type === 'network' && !hadError) {
      setError('Wallet switched away from Stellar Testnet. Please switch back to Testnet.')
    }
  }

  useEffect(() => {
    const unsubscribe = subscribeToWalletEvents({
      onAccountChange: (nextAddress) => {
        const current = walletAddressRef.current
        if (!current) return

        if (activeTxRef.current) {
          if (!nextAddress) {
            pendingWalletEventRef.current = { type: 'disconnect' }
          } else if (nextAddress !== current) {
            pendingWalletEventRef.current = { type: 'account', address: nextAddress }
          } else if (pendingWalletEventRef.current?.type === 'account') {
            pendingWalletEventRef.current = null
          }
          return
        }

        if (!nextAddress) {
          resetAccountScopedState({ nextAddress: null, markLoading: false })
          setFeedback(null)
          setError('Wallet disconnected.')
          return
        }
        if (nextAddress !== current) {
          setError(null)
          setFeedback('Wallet account updated. Refreshing data...')
          applyAccountSwitch(nextAddress)
        }
      },
      onNetworkChange: () => {
        if (!walletAddressRef.current) return
        if (activeTxRef.current) {
          pendingWalletEventRef.current = { type: 'network' }
          return
        }
        setError('Wallet switched away from Stellar Testnet. Please switch back to Testnet.')
      },
      onDisconnect: () => {
        if (!walletAddressRef.current) return
        if (activeTxRef.current) {
          pendingWalletEventRef.current = { type: 'disconnect' }
          return
        }
        resetAccountScopedState({ nextAddress: null, markLoading: false })
      },
    })

    return () => {
      unsubscribe?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!pendingScrollQuestId || activeTab !== 'home' || questTab !== 'available') {
      return undefined
    }
    const element = questRefs.current[pendingScrollQuestId]
    if (element?.scrollIntoView) {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      element.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      })
    }
    const timer = setTimeout(() => {
      setPendingScrollQuestId(null)
    }, 0)
    return () => clearTimeout(timer)
  }, [pendingScrollQuestId, activeTab, questTab, quests, completedQuests])

  useEffect(() => {
    if (!menuOpen && !walletMenuOpen && !showOnboarding) {
      return undefined
    }

    function handleKeyDown(event) {
      if (event.key !== 'Escape') return
      if (walletMenuOpen) {
        setWalletMenuOpen(false)
      } else if (menuOpen) {
        setMenuOpen(false)
      } else if (showOnboarding) {
        closeOnboarding()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [menuOpen, walletMenuOpen, showOnboarding])

  async function handleConnect() {
    if (connecting) return
    setError(null)
    setFeedback(null)
    setConnecting(true)

    let address
    try {
      address = await connectWallet()
    } catch (err) {
      setError(extractErrorMessage(err) || 'Wallet connection failed.')
      setConnecting(false)
      return
    }

    const sessionSeq = resetAccountScopedState({
      nextAddress: address,
      markLoading: true,
    })
    setConnecting(false)

    const firstVisit = !localStorage.getItem('campusquest_onboarding')
    if (firstVisit) {
      setShowOnboarding(true)
    }

    await loadDashboardData(address, sessionSeq)
  }

  async function handleDisconnect() {
    if (activeTxRef.current) {
      setError('Please wait for the active transaction to finish before disconnecting.')
      setWalletMenuOpen(false)
      return
    }
    await disconnectWallet()
    resetAccountScopedState({ nextAddress: null, markLoading: false })
    setTxState(null)
    setError(null)
    setFeedback(null)
  }

  async function handleCopyAddress() {
    try {
      await navigator.clipboard.writeText(walletAddress)
      setFeedback('Address copied to clipboard!')
    } catch {
      setError('Could not copy address to clipboard.')
    }
    setWalletMenuOpen(false)
  }

  function clearActiveQrClaim() {
    activeQrClaimRef.current = null
    setActiveQrClaim(null)
    setClaimInput('')
    if (typeof window !== 'undefined' && window.location?.search) {
      try {
        const params = new URLSearchParams(window.location.search)
        if (params.has('claimQuest') || params.has('qr')) {
          params.delete('claimQuest')
          params.delete('qr')
          const nextSearch = params.toString()
          const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`
          window.history.replaceState({}, '', nextUrl)
        }
      } catch {
        // Ignore history API issues in restricted environments.
      }
    }
  }

  function handleApplyClaimInput() {
    setError(null)
    setFeedback(null)
    const parsed = parseClaimInput(claimInput)
    if (!parsed) {
      setError('Enter a valid event check-in QR link or token.')
      return
    }
    const nextClaim = { ...parsed, source: 'manual' }
    activeQrClaimRef.current = nextClaim
    setActiveQrClaim(nextClaim)
    setClaimInput('')
    setFeedback(
      parsed.questId !== null
        ? `Loaded check-in QR for Quest #${parsed.questId}.`
        : 'Loaded check-in QR token. Select the matching quest to claim.'
    )
  }

  async function runContractTx(
    { type, targetId, initialStage = 'preparing', fallbackErrorMessage },
    runner
  ) {
    if (activeTxRef.current || txState || !walletAddress) return
    const txAddress = walletAddress
    const txSessionSeq = accountSessionSeqRef.current
    activeTxRef.current = true
    setError(null)
    setFeedback(null)
    setTxState({ type, targetId, stage: initialStage })

    let hadError = false
    try {
      const onStatus = (stage) => {
        if (stage !== 'confirmed' && stage !== 'failed') {
          setTxState({ type, targetId, stage })
        }
      }
      const setStage = (stage) => setTxState({ type, targetId, stage })
      await runner({ txAddress, txSessionSeq, onStatus, setStage })
    } catch (err) {
      hadError = true
      setError(extractErrorMessage(err) || fallbackErrorMessage)
    } finally {
      activeTxRef.current = false
      setTxState(null)
      flushPendingWalletEvent(hadError)
    }
  }

  async function handleCompleteQuest(questId, overrideQrToken = null) {
    if (activeTxRef.current || txState || !walletAddress) return

    let claimQrToken = null
    if (voucherMode) {
      const numericQuestId = Number(questId)
      if (overrideQrToken) {
        claimQrToken = String(overrideQrToken).trim()
      } else if (activeQrClaim?.qrToken) {
        if (
          activeQrClaim.questId !== null &&
          activeQrClaim.questId !== numericQuestId
        ) {
          setError(
            `This event QR link is for Quest #${activeQrClaim.questId}, not Quest #${numericQuestId}. Clear it or scan the matching quest QR.`
          )
          return
        }
        claimQrToken = activeQrClaim.qrToken
      }

      if (!claimQrToken) {
        setError(
          'Event check-in QR required to claim this quest. Scan an organizer QR link or paste the check-in token.'
        )
        return
      }
    }

    const targetId = String(questId)
    await runContractTx(
      {
        type: 'complete',
        targetId,
        initialStage: voucherMode ? 'verifying' : 'preparing',
        fallbackErrorMessage: 'Could not complete this quest. Please try again.',
      },
      async ({ txAddress, txSessionSeq, onStatus, setStage }) => {
        let contractOptions = { onStatus }

        if (voucherMode) {
          const voucher = await requestQuestVoucher(questId, txAddress, claimQrToken)
          if (pendingWalletEventRef.current || !isActiveAccountSession(txAddress, txSessionSeq)) {
            throw new Error(
              'Wallet session changed during voucher verification. Voucher discarded; please retry.'
            )
          }
          setStage('preparing')
          contractOptions = {
            ...contractOptions,
            voucherMode: true,
            voucher,
          }
        }

        await completeQuest(questId, txAddress, contractOptions)

        if (voucherMode && claimQrToken) {
          clearActiveQrClaim()
        }
        setFeedback('Quest completed! Tokens have been added to your balance.')
        if (!pendingWalletEventRef.current && isActiveAccountSession(txAddress, txSessionSeq)) {
          await refreshBalance(txAddress, { sessionSeq: txSessionSeq })
          const completed = await refreshCompletedQuests(txAddress, questsRef.current, {
            sessionSeq: txSessionSeq,
          })
          if (!isActiveAccountSession(txAddress, txSessionSeq)) return
          await fetchRecommendation(txAddress, questsRef.current, completed, {
            force: true,
          })
          await refreshLeaderboard(txAddress, { sessionSeq: txSessionSeq })
        }
      }
    )
  }

  function scrollToQuest(title) {
    const normalized = String(title ?? '').trim().toLowerCase()
    const matchedQuest = quests.find(
      (q) => q && String(q.title ?? '').trim().toLowerCase() === normalized
    )
    setActiveTab('home')
    setQuestTab('available')
    if (matchedQuest) {
      setPendingScrollQuestId(String(matchedQuest.id))
    }
  }

  async function handleRetryCompletionCheck() {
    if (!walletAddress || loadingCompletedQuests) return
    const targetAddress = walletAddress
    const targetSessionSeq = accountSessionSeqRef.current
    const completed = await refreshCompletedQuests(targetAddress, quests, {
      sessionSeq: targetSessionSeq,
    })
    if (!isActiveAccountSession(targetAddress, targetSessionSeq)) return
    await fetchRecommendation(targetAddress, quests, completed, {
      force: !rawRecommendationRef.current,
    })
  }

  async function handleRedeemReward(rewardId) {
    if (activeTxRef.current || txState || !walletAddress) return
    const matchedReward = rewards.find((r) => String(r.id) === String(rewardId))
    const rewardCost = matchedReward ? parseBigIntSafe(matchedReward.cost) : null
    if (matchedReward && (rewardCost === null || rewardCost <= 0n)) {
      setError('Reward cost is invalid or unavailable. Redemption cancelled.')
      return
    }

    const targetId = String(rewardId)
    await runContractTx(
      {
        type: 'redeem',
        targetId,
        fallbackErrorMessage:
          'Could not redeem this reward. You may not have enough tokens.',
      },
      async ({ txAddress, txSessionSeq, onStatus }) => {
        await redeemReward(rewardId, txAddress, { onStatus })

        setFeedback(
          matchedReward && rewardCost !== null
            ? `Reward "${matchedReward.title}" redeemed on-chain! ${rewardCost.toString()} Campus Tokens were burned from your balance.`
            : 'Reward redeemed on-chain! Campus Tokens were burned from your balance.'
        )
        if (!pendingWalletEventRef.current && isActiveAccountSession(txAddress, txSessionSeq)) {
          await refreshBalance(txAddress, { sessionSeq: txSessionSeq })
          await refreshLeaderboard(txAddress, { sessionSeq: txSessionSeq })
        }
      }
    )
  }

  async function handleCreateQuest() {
    if (activeTxRef.current || txState || !walletAddress) return
    setError(null)
    setFeedback(null)

    let parsedId
    let parsedReward
    const trimmedTitle = newQuestTitle.trim()

    try {
      parsedId = parseU64Input(newQuestId, 'Quest ID')
      if (!trimmedTitle) {
        setError('Quest title cannot be empty.')
        return
      }
      parsedReward = parsePositiveI128Input(newQuestReward, 'Reward amount')
    } catch (err) {
      setError(extractErrorMessage(err) || 'Please enter valid quest details.')
      return
    }

    await runContractTx(
      {
        type: 'createQuest',
        targetId: 'createQuest',
        fallbackErrorMessage: 'Could not create quest.',
      },
      async ({ txAddress, txSessionSeq, onStatus }) => {
        await createQuest(parsedId, trimmedTitle, parsedReward, txAddress, {
          onStatus,
        })

        setFeedback('Quest created successfully!')
        setNewQuestId('')
        setNewQuestTitle('')
        setNewQuestReward('')

        if (!pendingWalletEventRef.current && isActiveAccountSession(txAddress, txSessionSeq)) {
          const updatedQuests = await refreshQuests(txAddress, {
            sessionSeq: txSessionSeq,
          })
          if (updatedQuests && isActiveAccountSession(txAddress, txSessionSeq)) {
            const completed = await refreshCompletedQuests(txAddress, updatedQuests, {
              sessionSeq: txSessionSeq,
            })
            if (!isActiveAccountSession(txAddress, txSessionSeq)) return
            await fetchRecommendation(txAddress, updatedQuests, completed, {
              force: true,
            })
          }
        }
      }
    )
  }

  async function handleCreateReward() {
    if (activeTxRef.current || txState || !walletAddress) return
    setError(null)
    setFeedback(null)

    let parsedId
    let parsedCost
    const trimmedTitle = newRewardTitle.trim()

    try {
      parsedId = parseU64Input(newRewardId, 'Reward ID')
      if (!trimmedTitle) {
        setError('Reward title cannot be empty.')
        return
      }
      parsedCost = parsePositiveI128Input(newRewardCost, 'Reward cost')
    } catch (err) {
      setError(extractErrorMessage(err) || 'Please enter valid reward details.')
      return
    }

    await runContractTx(
      {
        type: 'createReward',
        targetId: 'createReward',
        fallbackErrorMessage: 'Could not create reward.',
      },
      async ({ txAddress, txSessionSeq, onStatus }) => {
        await createReward(parsedId, trimmedTitle, parsedCost, txAddress, {
          onStatus,
        })

        setFeedback('Reward created successfully!')
        setNewRewardId('')
        setNewRewardTitle('')
        setNewRewardCost('')

        if (!pendingWalletEventRef.current && isActiveAccountSession(txAddress, txSessionSeq)) {
          await refreshRewards(txAddress, { sessionSeq: txSessionSeq })
        }
      }
    )
  }

  function handleSelectRewardToEdit(selectedId) {
    setEditRewardId(selectedId)
    const found = rewards.find((r) => String(r.id) === selectedId)
    if (found) {
      setEditRewardTitle(found.title)
      setEditRewardCost(found.cost.toString())
    } else {
      setEditRewardTitle('')
      setEditRewardCost('')
    }
  }

  async function handleEditReward() {
    if (activeTxRef.current || txState || !walletAddress) return
    setError(null)
    setFeedback(null)

    let parsedId
    let parsedCost
    const trimmedTitle = editRewardTitle.trim()

    try {
      parsedId = parseU64Input(editRewardId, 'Reward ID')
      if (!trimmedTitle) {
        setError('Reward title cannot be empty.')
        return
      }
      parsedCost = parsePositiveI128Input(editRewardCost, 'Reward cost')
    } catch (err) {
      setError(extractErrorMessage(err) || 'Please enter valid reward details.')
      return
    }

    await runContractTx(
      {
        type: 'editReward',
        targetId: 'editReward',
        fallbackErrorMessage: 'Could not update reward.',
      },
      async ({ txAddress, txSessionSeq, onStatus }) => {
        await editReward(parsedId, trimmedTitle, parsedCost, txAddress, {
          onStatus,
        })

        setFeedback('Reward updated successfully!')
        setEditRewardId('')
        setEditRewardTitle('')
        setEditRewardCost('')

        if (!pendingWalletEventRef.current && isActiveAccountSession(txAddress, txSessionSeq)) {
          await refreshRewards(txAddress, { sessionSeq: txSessionSeq })
        }
      }
    )
  }

  function handleSaveUpcomingPreview() {
    setError(null)
    setFeedback(null)
    const title = upcomingTitle.trim()
    const date = upcomingDate.trim()
    const description = upcomingDescription.trim()
    const reward = Number(upcomingReward)

    if (!title || !date || !description || !Number.isInteger(reward) || reward <= 0) {
      setError('Please provide a title, date, description, and positive whole-number reward.')
      return
    }

    if (editingUpcomingId !== null) {
      setUpcomingQuests((prev) =>
        prev.map((q) =>
          q.id === editingUpcomingId ? { ...q, title, date, reward, description } : q
        )
      )
      setFeedback('Upcoming quest preview updated (temporary session state only).')
    } else {
      const nextId =
        upcomingQuests.reduce((maxId, q) => Math.max(maxId, Number(q.id)), 0) + 1
      setUpcomingQuests((prev) => [...prev, { id: nextId, title, date, reward, description }])
      setFeedback('Upcoming quest added to preview (temporary session state only).')
    }

    setUpcomingTitle('')
    setUpcomingDate('')
    setUpcomingReward('')
    setUpcomingDescription('')
    setEditingUpcomingId(null)
  }

  function handleEditUpcomingPreview(quest) {
    setEditingUpcomingId(quest.id)
    setUpcomingTitle(quest.title)
    setUpcomingDate(quest.date)
    setUpcomingReward(String(quest.reward))
    setUpcomingDescription(quest.description)
  }

  function handleRemoveUpcomingPreview(id) {
    setUpcomingQuests((prev) => prev.filter((q) => q.id !== id))
    if (editingUpcomingId === id) {
      setEditingUpcomingId(null)
      setUpcomingTitle('')
      setUpcomingDate('')
      setUpcomingReward('')
      setUpcomingDescription('')
    }
    setFeedback('Upcoming quest removed from preview (temporary session state only).')
  }

  function handleAddBadgePreview() {
    setError(null)
    setFeedback(null)
    const title = badgeTitle.trim()
    const description = badgeDescription.trim()
    const parsedThreshold = parseBigIntSafe(badgeThreshold)
    const icon = badgeIcon.trim() || '🏅'

    if (!title || !description || parsedThreshold === null || parsedThreshold <= 0n) {
      setError('Please provide a badge title, description, and positive threshold.')
      return
    }

    const nextId = `preview-${Date.now()}`
    setBadgeDefinitions((prev) => [
      ...prev,
      {
        id: nextId,
        title,
        icon,
        metric: badgeMetric,
        threshold: parsedThreshold.toString(),
        description,
      },
    ])
    setBadgeTitle('')
    setBadgeIcon('🏅')
    setBadgeMetric('completedCount')
    setBadgeThreshold('')
    setBadgeDescription('')
    setFeedback('Badge rule added to preview (temporary session state only).')
  }

  function handleRemoveBadgePreview(id) {
    setBadgeDefinitions((prev) => prev.filter((b) => b.id !== id))
    setFeedback('Badge removed from preview (temporary session state only).')
  }

  const isAdmin = walletAddress === ADMIN_ADDRESS
  const txInFlight = txState !== null

  function goToTab(tab) {
    setActiveTab(tab)
    setMenuOpen(false)
  }

  const filteredQuests = quests.filter((quest) => {
    const status = completedQuests[String(quest.id)]
    if (questTab === 'completed') {
      return status === true
    }
    return status !== true
  })

  const completedCount = Object.values(completedQuests).filter((v) => v === true).length
  const parsedBalance = !loadingBalance ? parseBigIntSafe(balance) : null

  const badges = badgeDefinitions.map((badge) => {
    const parsedThreshold = parseBigIntSafe(badge.threshold)
    const hasValidThreshold = parsedThreshold !== null && parsedThreshold > 0n
    return {
      ...badge,
      unlocked:
        hasValidThreshold &&
        (badge.metric === 'balance'
          ? parsedBalance !== null && parsedBalance >= parsedThreshold
          : BigInt(completedCount) >= parsedThreshold),
    }
  })

  const eligibleForRecommendation = getEligibleQuestsForRecommendation(
    quests,
    completedQuests
  )

  return (
    <div className="app-shell">
      <Topbar
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen(!menuOpen)}
        walletAddress={walletAddress}
        walletMenuOpen={walletMenuOpen}
        onToggleWalletMenu={() => setWalletMenuOpen((open) => !open)}
        onCopyAddress={handleCopyAddress}
        onDisconnect={handleDisconnect}
        txInFlight={txInFlight}
      />

      <NavigationDrawer
        isOpen={menuOpen}
        activeTab={activeTab}
        voucherMode={voucherMode}
        onSelectTab={goToTab}
        onClose={() => setMenuOpen(false)}
      />

      <main className="main-content">
        <NotificationBanners
          error={error}
          feedback={feedback}
          onDismissError={() => setError(null)}
          onDismissFeedback={() => setFeedback(null)}
        />

        {!walletAddress ? (
          <ConnectWalletView
            voucherMode={voucherMode}
            activeQrClaim={activeQrClaim}
            connecting={connecting}
            onConnect={handleConnect}
          />
        ) : (
          <div>
            <div className="hero">
              <h2>Welcome back!</h2>
            </div>

            <div className="balance-card">
              <div className="label">Balance</div>
              <div className="value">
                {loadingBalance
                  ? 'Loading...'
                  : balance !== null
                    ? `🪙 ${balance} Campus Tokens`
                    : 'Unavailable'}
              </div>
              {quests.length > 0 && (
                <div className="balance-subtext">
                  Completed among current quests: {completedCount} / {quests.length}
                </div>
              )}
            </div>

            {txState && (
              <div className="tx-status" role="status" aria-live="polite">
                {TX_STAGE_LABELS[txState.stage] || 'Processing transaction...'}
              </div>
            )}

            {activeTab === 'home' && (
              <HomeQuestsView
                walletAddress={walletAddress}
                quests={quests}
                filteredQuests={filteredQuests}
                completedQuests={completedQuests}
                loadingQuests={loadingQuests}
                loadingCompletedQuests={loadingCompletedQuests}
                completionError={completionError}
                questTab={questTab}
                onSelectQuestTab={setQuestTab}
                txState={txState}
                txInFlight={txInFlight}
                questRefs={questRefs}
                recommendation={recommendation}
                loadingRecommendation={loadingRecommendation}
                eligibleForRecommendation={eligibleForRecommendation}
                onScrollToQuest={scrollToQuest}
                onFetchRecommendation={fetchRecommendation}
                onRetryCompletionCheck={handleRetryCompletionCheck}
                voucherMode={voucherMode}
                abiMode={abiMode}
                activeQrClaim={activeQrClaim}
                claimInput={claimInput}
                onClaimInputChange={setClaimInput}
                onApplyClaimInput={handleApplyClaimInput}
                onClearActiveQrClaim={clearActiveQrClaim}
                onCompleteQuest={handleCompleteQuest}
                isAdmin={isAdmin}
                newQuestId={newQuestId}
                newQuestTitle={newQuestTitle}
                newQuestReward={newQuestReward}
                onNewQuestIdChange={setNewQuestId}
                onNewQuestTitleChange={setNewQuestTitle}
                onNewQuestRewardChange={setNewQuestReward}
                onCreateQuest={handleCreateQuest}
              />
            )}

            {activeTab === 'leaderboard' && (
              <LeaderboardView
                loadingLeaderboard={loadingLeaderboard}
                leaderboard={leaderboard}
                leaderboardError={leaderboardError}
                onRetryLeaderboard={() => refreshLeaderboard(walletAddress)}
                questsCount={quests.length}
                completedCount={completedCount}
              />
            )}

            {activeTab === 'upcoming' && (
              <UpcomingQuestsView
                upcomingQuests={upcomingQuests}
                isAdmin={isAdmin}
                editingUpcomingId={editingUpcomingId}
                upcomingTitle={upcomingTitle}
                upcomingDate={upcomingDate}
                upcomingReward={upcomingReward}
                upcomingDescription={upcomingDescription}
                onUpcomingTitleChange={setUpcomingTitle}
                onUpcomingDateChange={setUpcomingDate}
                onUpcomingRewardChange={setUpcomingReward}
                onUpcomingDescriptionChange={setUpcomingDescription}
                onEditUpcomingPreview={handleEditUpcomingPreview}
                onRemoveUpcomingPreview={handleRemoveUpcomingPreview}
                onSaveUpcomingPreview={handleSaveUpcomingPreview}
                onResetUpcomingDefaults={() => {
                  setUpcomingQuests(DEFAULT_UPCOMING_QUESTS)
                  setEditingUpcomingId(null)
                  setUpcomingTitle('')
                  setUpcomingDate('')
                  setUpcomingReward('')
                  setUpcomingDescription('')
                }}
              />
            )}

            {activeTab === 'badges' && (
              <BadgesView
                badges={badges}
                badgeDefinitions={badgeDefinitions}
                isAdmin={isAdmin}
                badgeTitle={badgeTitle}
                badgeIcon={badgeIcon}
                badgeMetric={badgeMetric}
                badgeThreshold={badgeThreshold}
                badgeDescription={badgeDescription}
                onBadgeTitleChange={setBadgeTitle}
                onBadgeIconChange={setBadgeIcon}
                onBadgeMetricChange={setBadgeMetric}
                onBadgeThresholdChange={setBadgeThreshold}
                onBadgeDescriptionChange={setBadgeDescription}
                onAddBadgePreview={handleAddBadgePreview}
                onRemoveBadgePreview={handleRemoveBadgePreview}
                onResetBadgeDefaults={() => setBadgeDefinitions(DEFAULT_BADGE_DEFINITIONS)}
              />
            )}

            {activeTab === 'tokens' && (
              <RewardStoreView
                rewards={rewards}
                loadingRewards={loadingRewards}
                parsedBalance={parsedBalance}
                txState={txState}
                txInFlight={txInFlight}
                onRedeemReward={handleRedeemReward}
                isAdmin={isAdmin}
                newRewardId={newRewardId}
                newRewardTitle={newRewardTitle}
                newRewardCost={newRewardCost}
                onNewRewardIdChange={setNewRewardId}
                onNewRewardTitleChange={setNewRewardTitle}
                onNewRewardCostChange={setNewRewardCost}
                onCreateReward={handleCreateReward}
                editRewardId={editRewardId}
                editRewardTitle={editRewardTitle}
                editRewardCost={editRewardCost}
                onSelectRewardToEdit={handleSelectRewardToEdit}
                onEditRewardTitleChange={setEditRewardTitle}
                onEditRewardCostChange={setEditRewardCost}
                onEditReward={handleEditReward}
              />
            )}

            {voucherMode && activeTab === 'organizer' && (
              <OrganizerQrView
                organizerSession={organizerSession}
                authenticatingOrganizer={authenticatingOrganizer}
                txInFlight={txInFlight}
                quests={quests}
                qrQuestId={qrQuestId}
                liveQr={liveQr}
                qrPolling={qrPolling}
                qrError={qrError}
                qrCountdownSec={qrCountdownSec}
                onAuthenticate={handleOrganizerAuthenticate}
                onSelectQuest={(questId) => {
                  stopOrganizerQr({ clearData: true, clearError: true })
                  setQrQuestId(questId)
                }}
                onStartLiveQr={handleStartLiveQr}
                onStopLiveQr={handleStopLiveQr}
                onResetSession={resetOrganizerState}
                onCopyClaimUrl={handleCopyClaimUrl}
              />
            )}
          </div>
        )}
      </main>

      <OnboardingModal isOpen={showOnboarding} onClose={closeOnboarding} />

      <footer className="footer">Campus Quest • Built on Stellar Testnet</footer>
    </div>
  )
}

export default App
