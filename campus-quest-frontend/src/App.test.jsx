import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'

const mockWallet = vi.hoisted(() => ({
  connectWallet: vi.fn(),
  disconnectWallet: vi.fn(),
  subscribeToWalletEvents: vi.fn(() => vi.fn()),
  verifyActiveWallet: vi.fn(async () => {}),
  signTransaction: vi.fn(),
}))

const mockApi = vi.hoisted(() => ({
  getTokenBalance: vi.fn(),
  hasCompletedQuest: vi.fn(),
  completeQuest: vi.fn(),
  redeemReward: vi.fn(),
  getAllQuests: vi.fn(),
  createQuest: vi.fn(),
  getAllRewards: vi.fn(),
  createReward: vi.fn(),
  editReward: vi.fn(),
}))

vi.mock('./wallet', () => mockWallet)
vi.mock('./campusQuest', () => mockApi)

import App from './App'
import { AppError } from './sorobanErrors'
import { useOrganizerQr } from './hooks/useOrganizerQr'
import LeaderboardView from './features/leaderboard/LeaderboardView'

const ADMIN_ADDR = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'
const STUDENT_ADDR = 'GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK'

describe('App UI reliability and transaction flows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    window.history.replaceState({}, '', '/')
    localStorage.setItem('campusquest_onboarding', 'true')
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ recommendation: null }),
    }))
    mockApi.getTokenBalance.mockResolvedValue(50n)
    mockApi.getAllQuests.mockResolvedValue([
      { id: 1n, title: 'Attend Workshop', reward_amount: 50n },
      { id: 2n, title: 'Join Club', reward_amount: 30n },
    ])
    mockApi.getAllRewards.mockResolvedValue([{ id: 1n, title: 'Free Coffee', cost: 20n }])
    mockApi.hasCompletedQuest.mockResolvedValue(false)
    mockWallet.subscribeToWalletEvents.mockReturnValue(vi.fn())
    mockWallet.verifyActiveWallet.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('handles wallet connection cancellation cleanly and remains retryable', async () => {
    mockWallet.connectWallet.mockRejectedValueOnce(
      new AppError('USER_REJECTED', 'Wallet connection was cancelled.')
    )

    render(<App />)
    const connectBtn = screen.getByRole('button', { name: 'Connect Wallet' })
    fireEvent.click(connectBtn)

    await screen.findByText('Wallet connection was cancelled.')
    expect(screen.getByRole('button', { name: 'Connect Wallet' })).not.toBeDisabled()
  })

  it('shows transaction stages, prevents concurrent submissions, and recovers on failure', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    let resolveComplete
    mockApi.completeQuest.mockImplementationOnce(
      (_id, _addr, { onStatus }) =>
        new Promise((resolve) => {
          onStatus('preparing')
          resolveComplete = () => {
            onStatus('confirming')
            resolve({ hash: 'ok' })
          }
        })
    )

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByRole('heading', { name: 'Attend Workshop' })
    const completeButtons = screen.getAllByRole('button', { name: 'Complete Quest' })
    expect(completeButtons).toHaveLength(2)

    fireEvent.click(completeButtons[0])
    await screen.findByText('Preparing transaction...')
    expect(screen.getByRole('button', { name: 'Preparing...' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Complete Quest' })).toBeDisabled()

    // Simulate failure on second attempt after confirming first.
    mockApi.hasCompletedQuest.mockImplementation(async (id) => id === 1n)
    mockApi.getTokenBalance.mockResolvedValue(100n)
    resolveComplete()

    await screen.findByText('Quest completed! Tokens have been added to your balance.')
    await screen.findByText('🪙 100 Campus Tokens')

    // Remaining quest fails with user rejection -> recovers cleanly.
    mockApi.completeQuest.mockRejectedValueOnce(
      new AppError('USER_REJECTED', 'Transaction signature was cancelled in your wallet. Nothing was submitted.')
    )
    const remainingBtn = screen.getByRole('button', { name: 'Complete Quest' })
    fireEvent.click(remainingBtn)

    await screen.findByText(
      'Transaction signature was cancelled in your wallet. Nothing was submitted.'
    )
    expect(screen.getByRole('button', { name: 'Complete Quest' })).not.toBeDisabled()
  })

  it('does not lock Admin submit buttons when form validation fails', async () => {
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByText('Quest Management')

    const createQuestBtn = screen.getByRole('button', { name: 'Create Quest' })
    fireEvent.click(createQuestBtn)
    await screen.findByText('Quest ID must be a non-negative whole number.')
    expect(createQuestBtn).not.toBeDisabled()
    expect(mockApi.createQuest).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))

    await screen.findByText('Reward Management')

    const createRewardBtn = screen.getByRole('button', { name: 'Create Reward' })
    fireEvent.change(screen.getByPlaceholderText('Reward ID'), { target: { value: '5' } })
    fireEvent.change(screen.getByPlaceholderText('Reward Title'), { target: { value: 'Mug' } })
    fireEvent.change(screen.getByPlaceholderText('Cost'), { target: { value: '0' } })
    fireEvent.click(createRewardBtn)

    await screen.findByText('Reward cost must be greater than zero.')
    expect(createRewardBtn).not.toBeDisabled()
    expect(mockApi.createReward).not.toHaveBeenCalled()
  })

  it('resets navigation to Home on disconnect, reconnect, and external account change', async () => {
    mockWallet.connectWallet
      .mockResolvedValueOnce(STUDENT_ADDR)
      .mockResolvedValueOnce(ADMIN_ADDR)

    let accountChangeHandler
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return () => {}
    })

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Available Quests')

    // Navigate to Badges
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Badges'))
    await screen.findByRole('heading', { name: 'Badges' })

    // Disconnect via wallet menu
    fireEvent.click(container.querySelector('.wallet-chip'))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await screen.findByRole('button', { name: 'Connect Wallet' })

    // Reconnect as second account -> starts on Home, not Badges
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Available Quests')
    expect(screen.queryByRole('heading', { name: 'Badges' })).toBeNull()

    // Navigate to Reward Store and type an unsaved admin draft
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))
    await screen.findByText('Reward Management')
    fireEvent.change(screen.getByPlaceholderText('Reward Title'), {
      target: { value: 'Unsaved Draft' },
    })

    // External wallet account switch resets back to Home and clears drafts
    accountChangeHandler(STUDENT_ADDR)
    await screen.findByText('Available Quests')
    expect(screen.queryByText('Reward Management')).toBeNull()
  })

  it('renders top notifications cleanly with dismiss support', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.completeQuest.mockResolvedValue({ success: true, hash: 'txhash-top' })

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByRole('heading', { name: 'Attend Workshop' })
    const completeBtns = screen.getAllByRole('button', { name: 'Complete Quest' })
    fireEvent.click(completeBtns[0])

    await screen.findByText(/Quest completed!/)
    const statusBanner = container.querySelector('.notification-region [role="status"]')
    expect(statusBanner).toBeInTheDocument()
    expect(statusBanner.textContent).toContain('Quest completed!')

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(container.querySelector('.notification-region')).toBeNull()
  })

  it('distinguishes AI-generated vs rule-based fallback recommendations and allows retry', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          source: 'fallback',
          recommendation: {
            quest_title: 'Attend Workshop',
            reward_amount: 50,
            reason: 'Highest reward currently available.',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          source: 'ai',
          recommendation: {
            quest_title: 'Attend Workshop',
            reward_amount: 50,
            reason: 'Best match for getting started today.',
          },
        }),
      })

    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchMock

    try {
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

      await screen.findByText('💡 Suggested Next Quest')
      expect(screen.getByText('Rule-based fallback')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Retry AI' }))
      await screen.findByText('✨ AI Recommendation')
      expect(screen.getByText('AI-generated')).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('ignores stale AI responses when the wallet account switches', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    let accountChangeHandler
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return () => {}
    })

    let resolveFirstFetch
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstFetch = resolve
          })
      )
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          source: 'ai',
          recommendation: {
            quest_title: 'Attend Workshop',
            reward_amount: 50,
            reason: 'Fresh account recommendation.',
          },
        }),
      })

    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchMock

    try {
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
      await screen.findByText('Available Quests')
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

      accountChangeHandler(ADMIN_ADDR)
      await screen.findByText('Fresh account recommendation.')

      // Resolve stale response from first account -> must not overwrite new account's reason
      resolveFirstFetch({
        ok: true,
        json: async () => ({
          source: 'ai',
          recommendation: {
            quest_title: 'Attend Workshop',
            reward_amount: 50,
            reason: 'STALE OLD ACCOUNT RECOMMENDATION',
          },
        }),
      })

      await Promise.resolve()
      expect(screen.queryByText('STALE OLD ACCOUNT RECOMMENDATION')).toBeNull()
      expect(screen.getByText('Fresh account recommendation.')).toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('shows context-specific admin tools only on matching pages and hides them for non-admins', async () => {
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)
    mockApi.editReward.mockResolvedValue({ success: true, hash: 'edit-hash' })

    const { unmount } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    // Home -> Quest Management only
    await screen.findByText('Quest Management')
    expect(screen.queryByText('Reward Management')).toBeNull()
    expect(screen.queryByText('Upcoming Quest Management')).toBeNull()
    expect(screen.queryByText('Badge Management')).toBeNull()

    // Leaderboard -> zero admin panels
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Leaderboard'))
    await screen.findByRole('heading', { name: /Leaderboard/ })
    expect(screen.queryByText('Quest Management')).toBeNull()
    expect(screen.queryByText('Reward Management')).toBeNull()

    // Upcoming Quests -> local preview admin panel
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Upcoming Quests'))
    await screen.findByText('Upcoming Quest Management')
    expect(
      screen.getByText(
        'Temporary local preview only — changes are not saved on-chain or shared with other users.'
      )
    ).toBeInTheDocument()

    // Badges -> local preview admin panel
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Badges'))
    await screen.findByText('Badge Management')

    // Reward Store -> Create + Edit Reward via contract
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))
    await screen.findByText('Reward Management')

    fireEvent.change(screen.getByLabelText('Select Reward to Edit'), {
      target: { value: '1' },
    })
    fireEvent.change(screen.getByPlaceholderText('Updated Reward Title'), {
      target: { value: 'Campus Bottle' },
    })
    fireEvent.change(screen.getByPlaceholderText('Updated Cost'), {
      target: { value: '60' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Reward Changes' }))

    await screen.findByRole('status')
    expect(mockApi.editReward).toHaveBeenCalledWith(
      1n,
      'Campus Bottle',
      60n,
      ADMIN_ADDR,
      expect.any(Object)
    )

    unmount()

    // Non-admin sees no admin tools on Home or Reward Store
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Available Quests')
    expect(screen.queryByText('Quest Management')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))
    await screen.findByRole('button', { name: 'Redeem' })
    expect(screen.queryByText('Reward Management')).toBeNull()
  })

  it('clears session state on external wallet disconnect event', async () => {
    let callbacks
    mockWallet.subscribeToWalletEvents.mockImplementation((cbs) => {
      callbacks = cbs
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    callbacks.onDisconnect()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Connect Wallet' })).toBeInTheDocument()
    })
    expect(screen.queryByText('Attend Workshop')).not.toBeInTheDocument()
  })

  it('keeps transaction lock active during account change and disconnect until active tx settles', async () => {
    let callbacks
    mockWallet.subscribeToWalletEvents.mockImplementation((cbs) => {
      callbacks = cbs
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)

    let resolveTx
    mockApi.completeQuest.mockImplementationOnce(
      (_id, _addr, { onStatus }) =>
        new Promise((resolve) => {
          onStatus('confirming')
          resolveTx = () => resolve({ hash: 'settled' })
        })
    )

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    const completeButtons = screen.getAllByRole('button', { name: 'Complete Quest' })
    fireEvent.click(completeButtons[0])
    await screen.findByText('Confirming transaction on Stellar Testnet...')

    // Fire account change while tx is active -> lock stays held and second click cannot start another tx.
    callbacks.onAccountChange(STUDENT_ADDR)
    fireEvent.click(screen.getByRole('button', { name: 'Complete Quest' }))
    expect(mockApi.completeQuest).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Confirming...' })).toBeDisabled()

    // Settle active tx -> lock releases and queued account change refreshes dashboard for STUDENT_ADDR.
    resolveTx()
    await waitFor(() => {
      expect(mockApi.getTokenBalance).toHaveBeenCalledWith(STUDENT_ADDR)
    })

    // Now test disconnect during a second active tx.
    let rejectTx2
    mockApi.completeQuest.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectTx2 = reject
        })
    )
    const nextBtn = await screen.findAllByRole('button', { name: 'Complete Quest' })
    fireEvent.click(nextBtn[0])
    await screen.findByText('Preparing transaction...')

    callbacks.onDisconnect()
    // UI stays locked until tx2 settles.
    expect(screen.getByRole('button', { name: 'Preparing...' })).toBeDisabled()

    rejectTx2(new AppError('TX_TIMEOUT', 'Transaction status is currently unknown.'))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Connect Wallet' })).toBeInTheDocument()
    })
    expect(screen.getByText('Transaction status is currently unknown.')).toBeInTheDocument()
  })

  it('bounds hasCompletedQuest concurrency to at most 5 and surfaces failed status checks without treating them as incomplete', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    const twelveQuests = Array.from({ length: 12 }, (_, i) => ({
      id: BigInt(i + 1),
      title: `Quest ${i + 1}`,
      reward_amount: 10n,
    }))
    mockApi.getAllQuests.mockResolvedValue(twelveQuests)

    let inFlight = 0
    let maxInFlight = 0
    mockApi.hasCompletedQuest.mockImplementation(async (questId) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight -= 1
      if (questId === 2n) {
        throw new AppError('NETWORK_ERROR', 'RPC unavailable')
      }
      return questId === 1n
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByText('Could not verify completion status for 1 quest. Please retry before completing.')
    expect(maxInFlight).toBeLessThanOrEqual(5)
    expect(maxInFlight).toBeGreaterThan(1)

    // Quest 2 failed to load -> displays unverified status and disabled button, not clickable incomplete quest.
    expect(screen.getByText('Status unavailable')).toBeInTheDocument()
    const retryBtn = screen.getByRole('button', { name: 'Retry status check' })

    // Retry succeeds -> unverified indicator clears and button becomes clickable.
    mockApi.hasCompletedQuest.mockImplementation(async (questId) => questId === 1n)
    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(screen.queryByText('Status unavailable')).not.toBeInTheDocument()
    })
  })

  it('handles HTTP 429 rate limiting gracefully with fallback and never triggers transactions from AI output', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({
        error: 'Too many recommendation requests. Please wait before trying again.',
        source: 'fallback',
        rateLimited: true,
        recommendation: {
          quest_title: 'Attend Workshop',
          reward_amount: 50,
          reason: 'Offers 50 Campus Tokens, the highest available reward among your remaining quests.',
        },
      }),
    })

    try {
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

      await screen.findByText('💡 Suggested Next Quest')
      expect(screen.getByText('Rule-based fallback')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(mockApi.completeQuest).not.toHaveBeenCalled()
      expect(mockApi.redeemReward).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('distinguishes demo leaderboard accounts, includes non-demo connected wallet, and discloses self-claim and quest scope limits', async () => {
    const OTHER_USER_ADDR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    mockWallet.connectWallet.mockResolvedValue(OTHER_USER_ADDR)
    mockApi.hasCompletedQuest.mockImplementation(async (questId) => questId === 1n)
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === OTHER_USER_ADDR) return 90n
      if (addr === ADMIN_ADDR) return 120n
      return 30n
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    // Balance card bounds completion count strictly to currently listed quests
    await screen.findByText('Completed among current quests: 1 / 2')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Leaderboard'))
    await screen.findByRole('heading', { name: /Leaderboard/ })

    // Demo accounts are clearly labeled as Demo and never presented as verified users
    expect(screen.getByText('Demo Admin Account')).toBeInTheDocument()
    expect(screen.getByText('Demo Student 1')).toBeInTheDocument()
    expect(screen.getByText('Demo Student 2')).toBeInTheDocument()
    expect(document.querySelectorAll('.leaderboard-badge.demo')).toHaveLength(3)

    // Real connected wallet is included dynamically with You badge and bounded completion count
    expect(screen.getByText('Connected Wallet')).toBeInTheDocument()
    expect(screen.getByText('You')).toBeInTheDocument()
    expect(
      screen.getByText('Completed among current quests: 1 / 2 (excludes removed quests)')
    ).toBeInTheDocument()

    // Explicit self-claim risk & non-verified university ranking disclosure
    expect(screen.getByRole('note')).toHaveTextContent(
      'not a verified university event attendance ranking'
    )
    expect(screen.getByRole('note')).toHaveTextContent('student.require_auth()')
  })

  it('hides organizer QR & voucher card when feature flag is off and preserves legacy complete_quest flow', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.completeQuest.mockResolvedValueOnce({ hash: 'legacy-ok' })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByRole('heading', { name: 'Attend Workshop' })
    expect(screen.queryByText('Event Check-In Claim')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(screen.queryByText('Event Check-In QR')).toBeNull()
    fireEvent.click(screen.getByText('Home'))

    const completeButtons = screen.getAllByRole('button', { name: 'Complete Quest' })
    fireEvent.click(completeButtons[0])

    await screen.findByText('Quest completed! Tokens have been added to your balance.')
    expect(mockApi.completeQuest).toHaveBeenCalledWith(
      1n,
      STUDENT_ADDR,
      expect.objectContaining({
        onStatus: expect.any(Function),
      })
    )
    expect(mockApi.completeQuest.mock.calls[0][2].voucherMode).toBeUndefined()
  })

  it('claims scanned QR voucher when flag is enabled, refuses silent fallback, and confirms only after on-chain resolution', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    window.history.replaceState({}, '', '/?claimQuest=1&qr=qr_valid_tok')
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    const sigHex = 'ef'.repeat(64)
    const futureExp = Math.floor(Date.now() / 1000) + 120
    let resolveTx
    mockApi.completeQuest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTx = () => resolve({ hash: 'voucher-ok' })
        })
    )

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/issue-voucher') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ expiresAt: futureExp, signatureHex: sigHex }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ recommendation: null }),
      }
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByText('Event Check-In Claim')
    expect(screen.getByText('ABI Mode: Voucher Claim')).toBeInTheDocument()
    await screen.findByText(/Event QR scanned for Quest #1/)

    // Clicking Complete Quest on Quest #2 without Quest #2 QR must block without falling back to legacy ABI
    const completeButtons = screen.getAllByRole('button', { name: 'Complete Quest' })
    fireEvent.click(completeButtons[1])
    await screen.findByText(/This event QR link is for Quest #1, not Quest #2/)
    expect(mockApi.completeQuest).not.toHaveBeenCalled()

    // Claim Quest #1 via scanned voucher banner
    fireEvent.click(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' }))

    await waitFor(() => expect(mockApi.completeQuest).toHaveBeenCalledTimes(1))
    expect(mockApi.completeQuest).toHaveBeenCalledWith(
      1,
      STUDENT_ADDR,
      expect.objectContaining({
        voucherMode: true,
        voucher: { expiresAt: futureExp, signatureHex: sigHex },
      })
    )

    // Still pending on-chain -> MUST NOT report completion yet
    expect(
      screen.queryByText('Quest completed! Tokens have been added to your balance.')
    ).toBeNull()

    resolveTx()
    await screen.findByText('Quest completed! Tokens have been added to your balance.')
    expect(window.location.search).toBe('')
  })

  it('prevents claim when voucher API returns 410 and discards voucher if wallet disconnects mid-verification', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    let accountHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation((handlers) => {
      accountHandler = handlers.onAccountChange
      return vi.fn()
    })

    let resolveVoucher
    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ recommendation: null }),
      }))
      .mockImplementationOnce(async () => ({
        ok: false,
        status: 410,
        json: async () => ({ error: 'Event QR expired.', code: 'QR_EXPIRED' }),
      }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveVoucher = () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({
                  expiresAt: Math.floor(Date.now() / 1000) + 120,
                  signatureHex: 'aa'.repeat(64),
                }),
              })
          })
      )

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Event Check-In Claim')

    // Paste token and hit 410 QR_EXPIRED -> no fallback to legacy completeQuest
    fireEvent.change(screen.getByPlaceholderText('Paste event QR link or token'), {
      target: { value: 'expired_qr_payload.expired_qr_sig' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply QR' }))
    await screen.findByText('Loaded check-in QR token. Select the matching quest to claim.')
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Complete Quest' })[0]).not.toBeDisabled()
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Complete Quest' })[0])

    await screen.findByText('This event QR code has expired. Please scan the live QR code.')
    expect(mockApi.completeQuest).not.toHaveBeenCalled()

    // Retry while wallet switches account during /api/issue-voucher -> voucher discarded cleanly
    fireEvent.click(screen.getAllByRole('button', { name: 'Complete Quest' })[0])
    await waitFor(() => expect(resolveVoucher).toBeTypeOf('function'))
    accountHandler('GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H')
    resolveVoucher()

    await waitFor(() =>
      expect(
        screen.getByText(
          'Wallet session changed during voucher verification. Voucher discarded; please retry.'
        )
      ).toBeInTheDocument()
    )
    expect(screen.getByText(/GBRPY\.\.\.OX2H/)).toBeInTheDocument()
    expect(mockApi.completeQuest).not.toHaveBeenCalled()
  })

  it('authenticates organizer via SEP-10, polls QR every 15s, stops cleanly on 401 expiry and unmount', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)
    mockWallet.signTransaction.mockResolvedValue('SIGNED_SEP10_XDR')

    let qrCallCount = 0
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/organizer/challenge') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            challengeToken: 'ch.tok',
            challengeXdr: 'CHALLENGE_XDR',
          }),
        }
      }
      if (url === '/api/organizer/session') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            authenticated: true,
            organizerAddress: ADMIN_ADDR,
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          }),
        }
      }
      if (url === '/api/qr-token') {
        qrCallCount += 1
        if (qrCallCount === 3) {
          return {
            ok: false,
            status: 401,
            json: async () => ({
              error: 'Organizer session expired.',
              code: 'SESSION_EXPIRED',
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            qrToken: `qr_tok_${qrCallCount}`,
            questId: 1,
            issuedAt: Math.floor(Date.now() / 1000),
            expiresAt: Math.floor(Date.now() / 1000) + 45,
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ recommendation: null }),
      }
    })

    const view = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    await screen.findByRole('heading', { name: 'Organizer Event Check-In QR' })

    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))
    await screen.findByText('Organizer wallet authenticated for event QR check-ins.')

    fireEvent.change(screen.getByLabelText('Select Quest for Event QR'), {
      target: { value: '1' },
    })

    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start Live QR' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(qrCallCount).toBe(1)
    expect(screen.getByText(/claimQuest=1&qr=qr_tok_1/)).toBeInTheDocument()

    // 15s rotation fetch #2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    expect(qrCallCount).toBe(2)
    expect(screen.getByText(/claimQuest=1&qr=qr_tok_2/)).toBeInTheDocument()

    // 15s rotation fetch #3 -> 401 SESSION_EXPIRED -> stops polling cleanly without further retries
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    expect(qrCallCount).toBe(3)
    expect(
      screen.getByText('Your organizer session has expired. Please authenticate again.')
    ).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })
    expect(qrCallCount).toBe(3)

    view.unmount()
  })

  it('rejects unauthorized organizer wallet and stops QR rotation when Freighter account switches', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    mockWallet.connectWallet.mockResolvedValueOnce(STUDENT_ADDR)
    let accountHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation((handlers) => {
      accountHandler = handlers.onAccountChange
      return vi.fn()
    })

    let qrCalls = 0
    globalThis.fetch = vi.fn(async (url, init) => {
      if (url === '/api/organizer/challenge') {
        const parsedBody = JSON.parse(init.body)
        if (parsedBody.walletAddress !== ADMIN_ADDR) {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              error: 'Wallet address is not authorized as an organizer.',
              code: 'ORGANIZER_UNAUTHORIZED',
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ challengeToken: 'ch', challengeXdr: 'CHALLENGE_XDR' }),
        }
      }
      if (url === '/api/organizer/session') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            authenticated: true,
            organizerAddress: ADMIN_ADDR,
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          }),
        }
      }
      if (url === '/api/qr-token') {
        qrCalls += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            qrToken: `qr_${qrCalls}`,
            questId: 1,
            issuedAt: Math.floor(Date.now() / 1000),
            expiresAt: Math.floor(Date.now() / 1000) + 45,
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ recommendation: null }) }
    })

    mockWallet.signTransaction.mockResolvedValue({ signedTxXdr: 'SIGNED_XDR' })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))

    await screen.findAllByText('This wallet address is not authorized as an event organizer.')
    expect(screen.queryByLabelText('Select Quest for Event QR')).toBeNull()

    // Account changes to authorized ADMIN_ADDR -> authenticate -> start live QR -> switch back -> resets organizer & stops polling
    await act(async () => {
      accountHandler(ADMIN_ADDR)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))
    await screen.findByText('Organizer wallet authenticated for event QR check-ins.')

    fireEvent.change(screen.getByLabelText('Select Quest for Event QR'), {
      target: { value: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start Live QR' }))
    await waitFor(() => expect(qrCalls).toBe(1))

    vi.useFakeTimers()
    await act(async () => {
      accountHandler(STUDENT_ADDR)
    })
    expect(screen.getByText('Wallet account updated. Refreshing data...')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })
    expect(qrCalls).toBe(1)
  })

  it('handles invalid QR (403), duplicate claims (409), unavailable backend (503), and contract/RPC rejection without legacy fallback', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    window.history.replaceState({}, '', '/?claimQuest=1&qr=qr_test_token')
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    const futureExp = Math.floor(Date.now() / 1000) + 120
    let mode = 'invalid_qr'
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/issue-voucher') {
        if (mode === 'invalid_qr') {
          return { ok: false, status: 403, json: async () => ({ code: 'INVALID_QR' }) }
        }
        if (mode === 'duplicate') {
          return { ok: false, status: 409, json: async () => ({ code: 'ALREADY_COMPLETED' }) }
        }
        if (mode === 'unavailable') {
          return { ok: false, status: 503, json: async () => ({ error: 'Backend down' }) }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ expiresAt: futureExp, signatureHex: 'ab'.repeat(64) }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ recommendation: null }) }
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Event Check-In Claim')

    // 1. 403 INVALID_QR -> clear message, never calls completeQuest
    fireEvent.click(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' }))
    await screen.findByText(
      'This event QR code is invalid. Please scan the live QR code displayed by the organizer.'
    )
    expect(mockApi.completeQuest).not.toHaveBeenCalled()

    // 2. 409 ALREADY_COMPLETED -> clear message, never calls completeQuest
    mode = 'duplicate'
    fireEvent.click(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' }))
    await screen.findByText('You have already completed this quest.')
    expect(mockApi.completeQuest).not.toHaveBeenCalled()

    // 3. 503 Backend unavailable -> clear message, never calls completeQuest
    mode = 'unavailable'
    fireEvent.click(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' }))
    await screen.findByText('Backend down')
    expect(mockApi.completeQuest).not.toHaveBeenCalled()

    // 4. Voucher valid, but RPC / on-chain verify_sig_ed25519 fails -> error shown, no completion feedback
    mode = 'ok'
    mockApi.completeQuest.mockRejectedValueOnce(
      new AppError(
        'INVALID_VOUCHER_SIGNATURE',
        'Claim voucher signature could not be verified. Please scan a fresh QR code from the organizer.'
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' }))
    await screen.findByText(
      'Claim voucher signature could not be verified. Please scan a fresh QR code from the organizer.'
    )
    expect(
      screen.queryByText('Quest completed! Tokens have been added to your balance.')
    ).toBeNull()
    expect(mockApi.completeQuest).toHaveBeenCalledTimes(1)
  })

  it('switches from Completed tab to Available tab and scrolls to recommended quest on Start Quest', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.hasCompletedQuest.mockImplementation(async (questId) => questId === 1n)
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        source: 'ai',
        recommendation: {
          quest_title: 'Join Club',
          reward_amount: 30,
          reason: 'Great next step!',
        },
      }),
    }))

    const scrollSpy = vi.fn()
    const origScroll = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollSpy

    try {
      render(<App />)
      fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
      await screen.findByText('Great next step!')

      const completedTab = screen.getByRole('tab', { name: 'Completed' })
      expect(completedTab).toHaveAttribute('aria-selected', 'false')
      fireEvent.click(completedTab)
      await screen.findByRole('heading', { name: 'Completed Quests' })
      expect(screen.getByRole('tab', { name: 'Completed' })).toHaveAttribute(
        'aria-selected',
        'true'
      )

      fireEvent.click(screen.getByRole('button', { name: 'Start Quest' }))

      await screen.findByRole('heading', { name: 'Available Quests' })
      await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1))
      expect(scrollSpy.mock.instances[0]).toHaveTextContent('Quest #2')
      expect(scrollSpy.mock.instances[0]).toHaveTextContent('Join Club')
    } finally {
      Element.prototype.scrollIntoView = origScroll
    }
  })

  it('waits for completion checks before calling /api/recommend and excludes unknown quests safely', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.getAllQuests.mockResolvedValue([
      { id: 1n, title: 'Attend Workshop', reward_amount: 50n },
      { id: 2n, title: 'Join Club', reward_amount: 30n },
      { id: 3n, title: 'Campus Tour', reward_amount: 40n },
    ])

    let resolveStatus1
    mockApi.hasCompletedQuest.mockImplementation((questId) => {
      if (questId === 1n) {
        return new Promise((resolve) => {
          resolveStatus1 = () => resolve(true)
        })
      }
      if (questId === 2n) {
        return Promise.reject(new AppError('NETWORK_ERROR', 'RPC unavailable'))
      }
      return Promise.resolve(false)
    })

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        source: 'ai',
        recommendation: {
          quest_title: 'Campus Tour',
          reward_amount: 40,
          reason: 'Confirmed incomplete quest.',
        },
      }),
    }))
    globalThis.fetch = fetchMock

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Available Quests' })

    // Completion check #1 is still pending -> MUST NOT fire /api/recommend prematurely
    expect(fetchMock).not.toHaveBeenCalled()

    resolveStatus1()
    await screen.findByText('Confirmed incomplete quest.')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sentBody.completedTitles).toEqual(['Attend Workshop'])
    // Unknown Quest #2 must NOT be classified as incomplete/remaining
    expect(sentBody.remainingQuests).toEqual([
      { title: 'Campus Tour', reward_amount: 40 },
    ])
  })

  it('avoids recommendation API call and infinite loading when all completion statuses fail as unknown', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.hasCompletedQuest.mockRejectedValue(new AppError('NETWORK_ERROR', 'RPC down'))
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByText('Verify quest completion status to see recommendations.')
    expect(screen.queryByText('Thinking...')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('displays accurate current-balance badge descriptions and Reward Store affordability & named feedback', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.getTokenBalance.mockResolvedValue(20n)
    mockApi.getAllRewards.mockResolvedValue([
      { id: 1n, title: 'Free Coffee', cost: 20n },
      { id: 2n, title: 'Campus Hoodie', cost: 50n },
    ])
    mockApi.redeemReward.mockResolvedValue({ hash: 'redeem-ok' })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Quest #1')
    expect(screen.getByText('Reward: 50 Campus Tokens')).toBeInTheDocument()

    // Check Badges tab wording
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Badges'))
    await screen.findByRole('heading', { name: 'Badges' })
    expect(
      screen.getByText('Hold 50 Campus Tokens in your current wallet balance.')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Hold 100 Campus Tokens in your current wallet balance.')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Hold 200 Campus Tokens in your current wallet balance.')
    ).toBeInTheDocument()

    // Check Reward Store affordability -> Hoodie disabled with exact deficit; Coffee enabled + named success
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))
    await screen.findByRole('heading', { name: 'Reward Store' })

    expect(screen.getByText('Need 30 more Campus Tokens')).toBeInTheDocument()
    expect(screen.getByText('Affordable with your current balance')).toBeInTheDocument()

    const redeemButtons = screen.getAllByRole('button', { name: 'Redeem' })
    expect(redeemButtons[0]).not.toBeDisabled()
    expect(redeemButtons[1]).toBeDisabled()

    fireEvent.click(redeemButtons[0])
    await screen.findByText(
      'Reward "Free Coffee" redeemed on-chain! 20 Campus Tokens were burned from your balance.'
    )
    expect(mockApi.redeemReward).toHaveBeenCalledWith(
      1n,
      STUDENT_ADDR,
      expect.objectContaining({ onStatus: expect.any(Function) })
    )
  })

  it('does not flag rewards as insufficient when token balance is loading or unavailable', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    let rejectBalance
    mockApi.getTokenBalance.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectBalance = () => reject(new AppError('NETWORK_ERROR', 'Balance RPC failed'))
        })
    )
    mockApi.getAllRewards.mockResolvedValue([{ id: 1n, title: 'Free Coffee', cost: 20n }])

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Loading...')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Reward Store'))
    await screen.findByRole('heading', { name: 'Reward Store' })

    // While loading: no false insufficient-balance warning
    expect(screen.queryByText(/more Campus Tokens/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Redeem' })).not.toBeDisabled()

    // After balance fails -> unavailable, still no false insufficient-balance warning
    rejectBalance()
    await screen.findByText('Balance RPC failed')
    expect(screen.queryByText(/more Campus Tokens/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Redeem' })).not.toBeDisabled()
  })

  it('shows disconnected landing guide and pending QR notice before wallet connect when voucher flag is enabled', () => {
    render(<App />)
    expect(screen.getByText('How Campus Quest Works')).toBeInTheDocument()
    expect(screen.queryByText('Pending Event Check-In')).toBeNull()

    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    window.history.replaceState({}, '', '/?claimQuest=3&qr=qr_pre_connect')
    render(<App />)

    expect(screen.getByText('Pending Event Check-In')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Event check-in QR loaded for Quest #3. Connect your Stellar Testnet wallet to claim.'
      )
    ).toBeInTheDocument()
  })

  it('handles unparseable balance and invalid reward costs in Reward Store without false warnings or unsafe redemptions', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    // Whitespace string previously evaluated to BigInt('   ') === 0n
    mockApi.getTokenBalance.mockResolvedValue('   ')
    mockApi.getAllRewards.mockResolvedValue([
      { id: 1n, title: 'Valid Coffee', cost: 20n },
      { id: 2n, title: 'Zero Cost Bug', cost: 0n },
      { id: 3n, title: 'Null Cost Bug', cost: null },
      { id: 4n, title: 'Malformed Cost Bug', cost: 'not-a-number' },
    ])

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reward Store' }))
    await screen.findByRole('heading', { name: 'Reward Store' })

    // Unparseable loaded balance must never claim insufficient balance
    expect(screen.queryByText(/more Campus Tokens/)).toBeNull()

    const redeemBtns = screen.getAllByRole('button', { name: 'Redeem' })
    // Valid Coffee stays redeemable (backend/on-chain authoritative); invalid cost items are disabled safely
    expect(redeemBtns[0]).not.toBeDisabled()
    expect(redeemBtns[1]).toBeDisabled()
    expect(redeemBtns[2]).toBeDisabled()
    expect(redeemBtns[3]).toBeDisabled()
    expect(screen.getAllByText('Reward cost unavailable — redemption disabled.')).toHaveLength(3)
    expect(mockApi.redeemReward).not.toHaveBeenCalled()
  })

  it('provides semantic navigation buttons, preserved Contact item, Escape close, dialog semantics, tab ARIA, and labeled inputs', async () => {
    localStorage.removeItem('campusquest_onboarding')
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    // Onboarding modal has dialog semantics and closes on Escape
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    // Admin inputs have accessible labels
    await screen.findByLabelText('Quest ID')
    expect(screen.getByLabelText('Quest Title')).toBeInTheDocument()
    expect(screen.getByLabelText('Reward Amount')).toBeInTheDocument()

    // Quest filter uses tablist / tab semantics
    expect(screen.getByRole('tablist', { name: 'Quest status filter' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Available' })).toHaveAttribute('aria-selected', 'true')

    // Menu toggle updates aria-expanded, drawer uses semantic buttons, preserves disabled Contact, and closes on Escape
    const menuToggle = screen.getByRole('button', { name: 'Open menu' })
    expect(menuToggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(menuToggle)

    const closeToggle = screen.getByRole('button', { name: 'Close menu' })
    expect(closeToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: 'Contact' })).toBeDisabled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false')

    // Wallet menu dropdown supports aria-expanded and closes on Escape
    const walletBtn = screen.getByRole('button', { name: /Wallet account/ })
    expect(walletBtn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(walletBtn)
    expect(walletBtn).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: 'Wallet actions' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Wallet actions' })).toBeNull()
  })

  it('immediately clears Wallet A data on Wallet A -> Wallet B switch and loads fresh Wallet B balance, quests, rewards, and leaderboard', async () => {
    const WALLET_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    let activeScenario = 'A'
    let resolveBQuests
    let resolveBRewards
    const bBalanceResolvers = []

    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (activeScenario === 'A') {
        return addr === STUDENT_ADDR ? 500n : 20n
      }
      if (addr === WALLET_B) {
        return new Promise((resolve) => {
          bBalanceResolvers.push(() => resolve(15n))
        })
      }
      return 30n
    })
    mockApi.getAllQuests.mockImplementation(async () => {
      if (activeScenario === 'A') {
        return [{ id: 1n, title: 'Wallet A Quest', reward_amount: 500n }]
      }
      return new Promise((resolve) => {
        resolveBQuests = () => resolve([{ id: 2n, title: 'Wallet B Quest', reward_amount: 15n }])
      })
    })
    mockApi.getAllRewards.mockImplementation(async () => {
      if (activeScenario === 'A') {
        return [{ id: 1n, title: 'Wallet A VIP Hoodie', cost: 200n }]
      }
      return new Promise((resolve) => {
        resolveBRewards = () => resolve([{ id: 2n, title: 'Wallet B Sticker', cost: 10n }])
      })
    })
    mockApi.hasCompletedQuest.mockImplementation(async (_questId, addr) => addr === STUDENT_ADDR)

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))

    await screen.findByText('🪙 500 Campus Tokens')
    expect(screen.getByText('Completed among current quests: 1 / 1')).toBeInTheDocument()

    // Switch to Wallet B while Wallet B requests remain pending
    activeScenario = 'B'
    await act(async () => {
      accountChangeHandler(WALLET_B)
    })

    // Immediately upon switch: Wallet A balance, quests, and loading flags are cleared cleanly
    expect(screen.queryByText('🪙 500 Campus Tokens')).toBeNull()
    expect(screen.queryByText('Wallet A Quest')).toBeNull()
    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(screen.getByText('Loading quests...')).toBeInTheDocument()

    // Navigate to Reward Store & Leaderboard while still loading B -> Wallet A items must NOT appear
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reward Store' }))
    expect(screen.queryByText('Wallet A VIP Hoodie')).toBeNull()
    expect(screen.getByText('Loading rewards...')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    expect(screen.getByText('Loading leaderboard...')).toBeInTheDocument()
    expect(screen.queryByText(/GD5R2/)).toBeNull()

    // Settle Wallet B data
    await act(async () => {
      bBalanceResolvers.forEach((fn) => fn())
      resolveBQuests()
      resolveBRewards()
    })

    await screen.findByText('🪙 15 Campus Tokens')
    expect(screen.getByText('🪙 15')).toBeInTheDocument()
    expect(screen.getByText('GBRPY...OX2H')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    await screen.findByRole('heading', { name: 'Wallet B Quest' })
    expect(screen.queryByText('Wallet A Quest')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reward Store' }))
    await screen.findByRole('heading', { name: 'Wallet B Sticker' })
    expect(screen.queryByText('Wallet A VIP Hoodie')).toBeNull()
  })

  it('prevents stale Wallet A responses from overwriting Wallet B after Wallet B connects', async () => {
    const WALLET_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    let resolveStaleABalance
    let resolveStaleAQuests
    let resolveStaleARewards

    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === STUDENT_ADDR) {
        return new Promise((resolve) => {
          resolveStaleABalance = () => resolve(999n)
        })
      }
      return 25n
    })
    mockApi.getAllQuests.mockImplementation(async (addr) => {
      if (addr === STUDENT_ADDR) {
        return new Promise((resolve) => {
          resolveStaleAQuests = () =>
            resolve([{ id: 99n, title: 'STALE WALLET A QUEST', reward_amount: 999n }])
        })
      }
      return [{ id: 2n, title: 'Fresh Wallet B Quest', reward_amount: 25n }]
    })
    mockApi.getAllRewards.mockImplementation(async (addr) => {
      if (addr === STUDENT_ADDR) {
        return new Promise((resolve) => {
          resolveStaleARewards = () =>
            resolve([{ id: 99n, title: 'STALE WALLET A REWARD', cost: 999n }])
        })
      }
      return [{ id: 2n, title: 'Fresh Wallet B Reward', cost: 10n }]
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await waitFor(() => expect(resolveStaleABalance).toBeTypeOf('function'))
    await waitFor(() => expect(resolveStaleAQuests).toBeTypeOf('function'))
    await waitFor(() => expect(resolveStaleARewards).toBeTypeOf('function'))

    // Switch to Wallet B and wait for Wallet B to load completely
    await act(async () => {
      accountChangeHandler(WALLET_B)
    })
    await screen.findByText('🪙 25 Campus Tokens')
    await screen.findByRole('heading', { name: 'Fresh Wallet B Quest' })

    // Resolve slow Wallet A responses AFTER Wallet B is active
    await act(async () => {
      resolveStaleABalance()
      resolveStaleAQuests()
      resolveStaleARewards()
      await Promise.resolve()
    })

    expect(screen.getByText('🪙 25 Campus Tokens')).toBeInTheDocument()
    expect(screen.queryByText('🪙 999 Campus Tokens')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Fresh Wallet B Quest' })).toBeInTheDocument()
    expect(screen.queryByText('STALE WALLET A QUEST')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reward Store' }))
    await screen.findByRole('heading', { name: 'Fresh Wallet B Reward' })
    expect(screen.queryByText('STALE WALLET A REWARD')).toBeNull()
  })

  it('never preserves or restores Wallet A data when Wallet B loading fails', async () => {
    const WALLET_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    let failB = false
    mockApi.getTokenBalance.mockImplementation(async () => {
      if (failB) throw new AppError('NETWORK_ERROR', 'Balance unavailable for B')
      return 420n
    })
    mockApi.getAllQuests.mockImplementation(async () => {
      if (failB) throw new AppError('NETWORK_ERROR', 'Quests failed for B')
      return [{ id: 1n, title: 'Wallet A Quest', reward_amount: 50n }]
    })
    mockApi.getAllRewards.mockImplementation(async () => {
      if (failB) throw new AppError('NETWORK_ERROR', 'Rewards failed for B')
      return [{ id: 1n, title: 'Wallet A Hoodie', cost: 20n }]
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('🪙 420 Campus Tokens')
    await screen.findByRole('heading', { name: 'Wallet A Quest' })

    failB = true
    await act(async () => {
      accountChangeHandler(WALLET_B)
    })

    await screen.findByText('Unavailable')
    expect(screen.queryByText('🪙 420 Campus Tokens')).toBeNull()
    expect(screen.queryByText('Wallet A Quest')).toBeNull()
    expect(screen.getByText('No quests available.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reward Store' }))
    expect(screen.queryByText('Wallet A Hoodie')).toBeNull()
    expect(screen.getByText('No rewards available yet.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    expect(screen.getByText('Balance unavailable for B')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry Leaderboard' })).toBeInTheDocument()
    expect(screen.queryByText('🪙 420')).toBeNull()
  })

  it('ignores delayed session responses across rapid A -> B -> A switches and clears on A -> disconnected', async () => {
    const WALLET_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    let disconnectHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange, onDisconnect }) => {
      accountChangeHandler = onAccountChange
      disconnectHandler = onDisconnect
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    let currentPhase = 'A1'
    const a1BalanceResolvers = []
    const b2BalanceResolvers = []
    const a3BalanceResolvers = []
    let rejectSession1Quests
    let resolveSession3Quests

    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr !== STUDENT_ADDR && addr !== WALLET_B) return 10n
      if (currentPhase === 'A1') {
        return new Promise((resolve) => {
          a1BalanceResolvers.push(() => resolve(111n))
        })
      }
      if (currentPhase === 'B2') {
        return new Promise((resolve) => {
          b2BalanceResolvers.push(() => resolve(222n))
        })
      }
      return new Promise((resolve) => {
        a3BalanceResolvers.push(() => resolve(333n))
      })
    })
    mockApi.getAllQuests.mockImplementation(async () => {
      if (currentPhase === 'A1') {
        return new Promise((_, reject) => {
          rejectSession1Quests = () => reject(new AppError('NETWORK_ERROR', 'STALE A1 ERROR'))
        })
      }
      if (currentPhase === 'B2') {
        return [{ id: 2n, title: 'Session B Quest', reward_amount: 20n }]
      }
      return new Promise((resolve) => {
        resolveSession3Quests = () => resolve([{ id: 3n, title: 'Session A3 Fresh Quest', reward_amount: 30n }])
      })
    })
    mockApi.getAllRewards.mockResolvedValue([{ id: 1n, title: 'Fresh Coffee', cost: 10n }])

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await waitFor(() => expect(a1BalanceResolvers.length).toBeGreaterThanOrEqual(1))
    await waitFor(() => expect(rejectSession1Quests).toBeTypeOf('function'))

    // Switch A -> B
    currentPhase = 'B2'
    await act(async () => {
      accountChangeHandler(WALLET_B)
    })
    await waitFor(() => expect(b2BalanceResolvers.length).toBeGreaterThanOrEqual(1))

    // Immediately switch B -> A (same address as initial A, new session seq!)
    currentPhase = 'A3'
    await act(async () => {
      accountChangeHandler(STUDENT_ADDR)
    })
    await waitFor(() => expect(a3BalanceResolvers.length).toBeGreaterThanOrEqual(1))
    await waitFor(() => expect(resolveSession3Quests).toBeTypeOf('function'))

    // Old A#1 rejection and old A#1 / B#2 balance resolutions MUST NOT toggle loading off or inject errors
    await act(async () => {
      a1BalanceResolvers.forEach((fn) => fn())
      rejectSession1Quests()
      b2BalanceResolvers.forEach((fn) => fn())
      await Promise.resolve()
    })

    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(screen.getByText('Loading quests...')).toBeInTheDocument()
    expect(screen.queryByText('STALE A1 ERROR')).toBeNull()
    expect(screen.queryByText('🪙 111 Campus Tokens')).toBeNull()
    expect(screen.queryByText('🪙 222 Campus Tokens')).toBeNull()

    // Resolve fresh A#3 data -> only session 3 renders
    await act(async () => {
      a3BalanceResolvers.forEach((fn) => fn())
      resolveSession3Quests()
    })
    await screen.findByText('🪙 333 Campus Tokens')
    await screen.findByRole('heading', { name: 'Session A3 Fresh Quest' })
    expect(screen.queryByText('Session B Quest')).toBeNull()

    // Wallet A -> disconnected clears every account-scoped artifact
    await act(async () => {
      disconnectHandler()
    })
    await screen.findByRole('button', { name: 'Connect Wallet' })
    expect(screen.queryByText('🪙 333 Campus Tokens')).toBeNull()
    expect(screen.queryByText('Session A3 Fresh Quest')).toBeNull()
  })

  it('preserves URL-origin claim across initial null -> Wallet A connect and cleans URL params on Clear QR', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    window.history.replaceState({}, '', '/?claimQuest=1&qr=qr_url_origin')
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    render(<App />)
    expect(screen.getByText('Pending Event Check-In')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText(/Event QR scanned for Quest #1/)
    expect(screen.getByRole('button', { name: 'Claim Quest #1 with Voucher' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear QR' }))
    expect(screen.queryByText(/Event QR scanned for Quest #1/)).toBeNull()
    expect(screen.getByPlaceholderText('Paste event QR link or token')).toHaveValue('')
    expect(window.location.search).toBe('')
  })

  it('clears manually entered claimInput and activeQrClaim on disconnect and Wallet A -> Wallet B switch', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    const WALLET_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)

    const { container } = render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Event Check-In Claim')

    // 1. Draft claimInput typed inside Wallet A is cleared on Wallet A -> Wallet B switch
    const qrInput = screen.getByPlaceholderText('Paste event QR link or token')
    fireEvent.change(qrInput, { target: { value: 'partial_unsubmitted_qr' } })
    expect(qrInput).toHaveValue('partial_unsubmitted_qr')

    await act(async () => {
      accountChangeHandler(WALLET_B)
    })
    expect(screen.getByPlaceholderText('Paste event QR link or token')).toHaveValue('')

    // 2. Manually applied QR claim in Wallet B is NOT visible after switching back to Wallet A
    fireEvent.change(screen.getByPlaceholderText('Paste event QR link or token'), {
      target: { value: 'https://campus-quest.example/?claimQuest=1&qr=manual_qr_b.sig' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply QR' }))
    await screen.findByText(/Event QR scanned for Quest #1/)

    await act(async () => {
      accountChangeHandler(STUDENT_ADDR)
    })
    expect(screen.queryByText(/Event QR scanned for Quest #1/)).toBeNull()
    expect(screen.getByPlaceholderText('Paste event QR link or token')).toHaveValue('')

    // 3. Manually applied QR claim + typed draft in Wallet A do NOT appear on disconnected view
    fireEvent.change(screen.getByPlaceholderText('Paste event QR link or token'), {
      target: { value: 'manual_qr_payload.manual_qr_signature' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply QR' }))
    await screen.findByText(/Event QR token loaded/)

    fireEvent.click(container.querySelector('.wallet-chip'))
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await screen.findByRole('button', { name: 'Connect Wallet' })
    expect(screen.queryByText('Pending Event Check-In')).toBeNull()

    // Reconnecting after disconnect must also start with empty QR claim & input
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Event Check-In Claim')
    expect(screen.queryByText(/Event QR token loaded/)).toBeNull()
    expect(screen.getByPlaceholderText('Paste event QR link or token')).toHaveValue('')
  })

  it('prevents pending organizer Auth A from clearing Auth B loading state or polluting A -> B -> A sessions', async () => {
    vi.stubEnv('VITE_ENABLE_VOUCHER_CLAIM', 'true')
    const ORG_B = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })
    mockWallet.connectWallet.mockResolvedValue(ADMIN_ADDR)

    let resolveChallengeA1
    let rejectChallengeA1Retry
    let resolveChallengeB2
    let resolveSignA3
    let signAttempt = 0

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/organizer/challenge') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ challengeXdr: 'CHALLENGE_XDR' }),
        }
      }
      if (url === '/api/organizer/session') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            authenticated: true,
            organizerAddress: walletSessionAddr,
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ recommendation: null }) }
    })

    let walletSessionAddr = ADMIN_ADDR
    mockWallet.signTransaction.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          signAttempt += 1
          if (signAttempt === 1) {
            resolveChallengeA1 = () => resolve({ signedTxXdr: 'SIGNED_A1' })
          } else if (signAttempt === 2) {
            resolveChallengeB2 = () => resolve({ signedTxXdr: 'SIGNED_B2' })
          } else if (signAttempt === 3) {
            rejectChallengeA1Retry = () => reject(new AppError('USER_REJECTED', 'STALE A REJECTION'))
          } else {
            resolveSignA3 = () => resolve({ signedTxXdr: 'SIGNED_A3' })
          }
        })
    )

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('Available Quests')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))

    await waitFor(() => expect(resolveChallengeA1).toBeTypeOf('function'))
    expect(screen.getByRole('button', { name: 'Sign Challenge in Wallet...' })).toBeDisabled()

    // Switch A -> B while Auth#1 is pending, then start Auth#2 for B
    walletSessionAddr = ORG_B
    await act(async () => {
      accountChangeHandler(ORG_B)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))

    await waitFor(() => expect(resolveChallengeB2).toBeTypeOf('function'))
    expect(screen.getByRole('button', { name: 'Sign Challenge in Wallet...' })).toBeDisabled()

    // Stale Auth#1 resolves while Auth#2 (B) is still pending -> MUST NOT clear B's loading state or authenticate
    await act(async () => {
      resolveChallengeA1()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'Sign Challenge in Wallet...' })).toBeDisabled()
    expect(screen.queryByText(/Authenticated as/)).toBeNull()

    // Finish Auth#2 for B cleanly
    await act(async () => {
      resolveChallengeB2()
    })
    await screen.findByText(/Authenticated as/)
    expect(screen.getByText(/GBRPYH\.\.\.OX2H/)).toBeInTheDocument()

    // Rapid A -> B -> A stale rejection & stale resolution scenario:
    // Switch back to A and start Auth#3 (which will fail late), switch A -> B -> A, then finish fresh Auth#4
    walletSessionAddr = ADMIN_ADDR
    await act(async () => {
      accountChangeHandler(ADMIN_ADDR)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))
    await waitFor(() => expect(rejectChallengeA1Retry).toBeTypeOf('function'))

    // Rapid switch A -> B -> A without re-authenticating -> first A attempt is invalidated
    await act(async () => {
      accountChangeHandler(ORG_B)
    })
    await act(async () => {
      accountChangeHandler(ADMIN_ADDR)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByText('Event Check-In QR'))

    // Start fresh Auth#4 for A and complete it
    fireEvent.click(screen.getByRole('button', { name: 'Authenticate Organizer Wallet' }))
    await waitFor(() => expect(resolveSignA3).toBeTypeOf('function'))
    await act(async () => {
      resolveSignA3()
    })
    await screen.findByText(/Authenticated as/)

    // Stale Auth#3 rejection settles AFTER fresh Auth#4 succeeded -> MUST NOT clear newer session or surface stale error
    await act(async () => {
      rejectChallengeA1Retry()
      await Promise.resolve()
    })
    expect(screen.getByText(/Authenticated as/)).toBeInTheDocument()
    expect(screen.queryByText('STALE A REJECTION')).toBeNull()
  })

  it('invalidates stale organizer auth on A -> B -> A resolution, manual reset, and unmount via useOrganizerQr', async () => {
    const walletAddressRef = { current: ADMIN_ADDR }
    const accountSessionSeqRef = { current: 1 }
    const setError = vi.fn()
    const setFeedback = vi.fn()

    let resolveAuth1
    let rejectAuthUnmount
    let callIdx = 0

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/organizer/challenge') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ challengeXdr: 'CHALLENGE_XDR' }),
        }
      }
      if (url === '/api/organizer/session') {
        callIdx += 1
        if (callIdx === 1 || callIdx === 2) {
          return new Promise((resolve) => {
            const finish = () =>
              resolve({
                ok: true,
                status: 200,
                json: async () => ({
                  authenticated: true,
                  organizerAddress: ADMIN_ADDR,
                  expiresAt: Math.floor(Date.now() / 1000) + 3600,
                }),
              })
            resolveAuth1 = finish
          })
        }
        return new Promise((_resolve, reject) => {
          rejectAuthUnmount = () => reject(new Error('late unmount failure'))
        })
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    mockWallet.signTransaction.mockResolvedValue({ signedTxXdr: 'SIGNED_XDR' })

    const { result, rerender, unmount } = renderHook(
      ({ addr }) =>
        useOrganizerQr({
          voucherMode: true,
          walletAddress: addr,
          walletAddressRef,
          accountSessionSeqRef,
          setError,
          setFeedback,
        }),
      { initialProps: { addr: ADMIN_ADDR } }
    )

    // 1. Stale resolution after A -> B -> A must NOT restore organizerSession onto A#3
    await act(async () => {
      result.current.handleOrganizerAuthenticate()
      await waitFor(() => expect(resolveAuth1).toBeTypeOf('function'))
    })
    const resolveStaleA1 = resolveAuth1

    act(() => {
      accountSessionSeqRef.current = 2
      walletAddressRef.current = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
      rerender({ addr: walletAddressRef.current })
      result.current.resetOrganizerState()

      accountSessionSeqRef.current = 3
      walletAddressRef.current = ADMIN_ADDR
      rerender({ addr: ADMIN_ADDR })
      result.current.resetOrganizerState()
    })

    setFeedback.mockClear()
    await act(async () => {
      resolveStaleA1()
      await Promise.resolve()
    })
    expect(result.current.organizerSession).toBeNull()
    expect(setFeedback).not.toHaveBeenCalled()

    // 2. Manual resetOrganizerState invalidates pending authentication on the same account
    resolveAuth1 = null
    await act(async () => {
      result.current.handleOrganizerAuthenticate()
      await waitFor(() => expect(resolveAuth1).toBeTypeOf('function'))
    })
    expect(result.current.authenticatingOrganizer).toBe(true)

    act(() => {
      result.current.resetOrganizerState()
    })
    expect(result.current.authenticatingOrganizer).toBe(false)

    setFeedback.mockClear()
    await act(async () => {
      resolveAuth1()
      await Promise.resolve()
    })
    expect(result.current.organizerSession).toBeNull()
    expect(setFeedback).not.toHaveBeenCalled()

    // 3. Unmount invalidates pending authentication and suppresses error/session writes
    await act(async () => {
      result.current.handleOrganizerAuthenticate()
      await waitFor(() => expect(rejectAuthUnmount).toBeTypeOf('function'))
    })
    const errorCallsBeforeUnmount = setError.mock.calls.length
    unmount()

    await act(async () => {
      rejectAuthUnmount()
      await Promise.resolve()
    })
    expect(setError.mock.calls.length).toBe(errorCallsBeforeUnmount)
  })

  it('preserves exact BigInt precision and sort order on Leaderboard above Number.MAX_SAFE_INTEGER', async () => {
    const OTHER_USER_ADDR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    mockWallet.connectWallet.mockResolvedValue(OTHER_USER_ADDR)
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === OTHER_USER_ADDR) return 9007199254740993n
      if (addr === ADMIN_ADDR) return 9007199254740992n
      return 30n
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('🪙 9007199254740993 Campus Tokens')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    await screen.findByRole('heading', { name: /Leaderboard/ })

    const rows = Array.from(document.querySelectorAll('.leaderboard-row'))
    expect(rows).toHaveLength(4)
    expect(rows[0]).toHaveTextContent('Connected Wallet')
    expect(rows[0]).toHaveTextContent('🪙 9007199254740993')
    expect(rows[1]).toHaveTextContent('Demo Admin Account')
    expect(rows[1]).toHaveTextContent('🪙 9007199254740992')
  })

  it('evaluates balance badge thresholds with BigInt safety across equality, below-threshold, invalid, and loading states', async () => {
    const OTHER_USER_ADDR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })

    // 1. Exact threshold equality (50n === 50) unlocks Token Collector; 49n keeps it locked
    mockWallet.connectWallet.mockResolvedValueOnce(STUDENT_ADDR)
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === STUDENT_ADDR) return 50n
      if (addr === OTHER_USER_ADDR) return 49n
      return 10n
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('🪙 50 Campus Tokens')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Badges' }))
    await screen.findByRole('heading', { name: 'Badges' })

    const getBadgeCard = (title) =>
      screen.getByRole('heading', { name: new RegExp(title) }).closest('.badge-card')

    expect(getBadgeCard('Token Collector')).not.toHaveClass('locked')
    expect(getBadgeCard('Token Collector')).toHaveTextContent('Unlocked')
    expect(getBadgeCard('Rising Star')).toHaveClass('locked')

    // Switch to Wallet B with 49n (below threshold) -> Token Collector becomes Locked
    await act(async () => {
      accountChangeHandler(OTHER_USER_ADDR)
    })
    await screen.findByText('🪙 49 Campus Tokens')

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Badges' }))
    await screen.findByRole('heading', { name: 'Badges' })
    expect(getBadgeCard('Token Collector')).toHaveClass('locked')
    expect(getBadgeCard('Token Collector')).toHaveTextContent('Locked')

    // 2. Loading and invalid unparseable balance keep balance badges Locked
    let resolvePendingBalance
    mockApi.getTokenBalance.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePendingBalance = resolve
        })
    )
    await act(async () => {
      accountChangeHandler(STUDENT_ADDR)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Badges' }))
    await screen.findByRole('heading', { name: 'Badges' })
    expect(getBadgeCard('Token Collector')).toHaveClass('locked')

    await act(async () => {
      resolvePendingBalance('   ')
      await Promise.resolve()
    })
    expect(getBadgeCard('Token Collector')).toHaveClass('locked')
  })

  it('sorts mixed BigInt and decimal-string quest rewards and filters > MAX_REWARD_AMOUNT in useRecommendation', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.getAllQuests.mockResolvedValue([
      { id: 1n, title: 'Low BigInt', reward_amount: 50n },
      { id: 2n, title: 'High String', reward_amount: '200' },
      { id: 3n, title: 'Oversized Quest', reward_amount: 9007199254740993n },
    ])
    mockApi.hasCompletedQuest.mockResolvedValue(false)

    const capturedRecommendBodies = []
    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).includes('/api/recommend')) {
        capturedRecommendBodies.push(JSON.parse(init.body))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            source: 'ai',
            recommendation: {
              quest_title: 'High String',
              reward_amount: 200,
              reason: 'Highest valid reward.',
            },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByText('✨ AI Recommendation')

    expect(capturedRecommendBodies).toHaveLength(1)
    expect(capturedRecommendBodies[0].remainingQuests).toEqual([
      { title: 'High String', reward_amount: 200 },
      { title: 'Low BigInt', reward_amount: 50 },
    ])
  })

  it('surfaces explicit leaderboard RPC errors and recovers via Retry Leaderboard', async () => {
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === STUDENT_ADDR) return 50n
      throw new AppError('NETWORK_ERROR', 'RPC unavailable')
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    // Force all leaderboard lookups to fail initially before opening leaderboard
    mockApi.getTokenBalance.mockRejectedValue(new AppError('NETWORK_ERROR', 'RPC unavailable'))
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    await screen.findByRole('heading', { name: /Leaderboard/ })

    // Partial failure from initial connect load should have cleared only failed entries; retry with total failure
    const retryBtn = screen.getByRole('button', { name: 'Retry Leaderboard' })
    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('RPC unavailable')
    })
    expect(screen.queryByText('No leaderboard entries available.')).toBeNull()
    expect(document.querySelectorAll('.leaderboard-row')).toHaveLength(0)

    // Recover RPC and retry
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === ADMIN_ADDR) return 120n
      return 60n
    })
    fireEvent.click(screen.getByRole('button', { name: 'Retry Leaderboard' }))

    await screen.findByText('Demo Admin Account')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('🪙 120')).toBeInTheDocument()
  })

  it('distinguishes an empty leaderboard from a failed leaderboard state', () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <LeaderboardView
        loadingLeaderboard={false}
        leaderboard={[]}
        leaderboardError={null}
        onRetryLeaderboard={onRetry}
        questsCount={0}
        completedCount={0}
      />
    )

    expect(screen.getByText('No leaderboard entries available.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry Leaderboard' })).toBeNull()

    rerender(
      <LeaderboardView
        loadingLeaderboard={false}
        leaderboard={[]}
        leaderboardError="Could not load leaderboard."
        onRetryLeaderboard={onRetry}
        questsCount={0}
        completedCount={0}
      />
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load leaderboard.')
    expect(screen.queryByText('No leaderboard entries available.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry Leaderboard' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows valid leaderboard entries and explicit unavailable markers without zero-fill on partial failure', async () => {
    const OTHER_USER_ADDR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    mockWallet.connectWallet.mockResolvedValue(OTHER_USER_ADDR)
    mockApi.getTokenBalance.mockImplementation(async (addr) => {
      if (addr === OTHER_USER_ADDR) throw new AppError('NETWORK_ERROR', 'Wallet RPC failed')
      if (addr === ADMIN_ADDR) return 200n
      if (addr === STUDENT_ADDR) return 'not-a-number'
      return 40n
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await screen.findByRole('heading', { name: 'Attend Workshop' })

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    await screen.findByRole('heading', { name: /Leaderboard/ })

    const alert = document.querySelector('.completion-warning[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert).toHaveTextContent('connected wallet')
    expect(alert).toHaveTextContent('partial leaderboard')
    expect(screen.getByRole('button', { name: 'Retry Leaderboard' })).toBeInTheDocument()

    const rows = Array.from(document.querySelectorAll('.leaderboard-row'))
    expect(rows).toHaveLength(4)
    expect(rows[0]).toHaveTextContent('Demo Admin Account')
    expect(rows[0]).toHaveTextContent('🪙 200')
    expect(rows[1]).toHaveTextContent('🪙 40')
    expect(rows[2]).toHaveTextContent('Connected Wallet')
    expect(rows[2]).toHaveTextContent('Balance unavailable')
    expect(rows[3]).toHaveTextContent('Demo Student 1')
    expect(rows[3]).toHaveTextContent('Balance unavailable')
    expect(screen.queryByText('🪙 0')).toBeNull()
    // Failed entries never receive podium medals
    expect(rows[2].querySelector('.leaderboard-medal').textContent).toBe('')
    expect(rows[3].querySelector('.leaderboard-medal').textContent).toBe('')
  })

  it('prevents delayed Wallet A leaderboard resolution or failure from overwriting Wallet B state', async () => {
    const OTHER_USER_ADDR = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
    let accountChangeHandler = null
    mockWallet.subscribeToWalletEvents.mockImplementation(({ onAccountChange }) => {
      accountChangeHandler = onAccountChange
      return vi.fn()
    })

    const deferredWalletAResolve = []
    const deferredWalletAReject = []
    let currentTestPhase = 'A'
    mockWallet.connectWallet.mockResolvedValue(STUDENT_ADDR)
    mockApi.getTokenBalance.mockImplementation((addr) => {
      if (currentTestPhase === 'A') {
        return new Promise((resolve, reject) => {
          deferredWalletAResolve.push(resolve)
          deferredWalletAReject.push(reject)
        })
      }
      if (addr === OTHER_USER_ADDR) return Promise.resolve(999n)
      if (addr === ADMIN_ADDR) return Promise.resolve(120n)
      return Promise.resolve(30n)
    })

    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }))
    await waitFor(() => expect(deferredWalletAResolve.length).toBeGreaterThanOrEqual(3))

    // Switch to Wallet B while Wallet A leaderboard calls are still pending
    currentTestPhase = 'B'
    await act(async () => {
      accountChangeHandler(OTHER_USER_ADDR)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leaderboard' }))
    await screen.findByText('🪙 999')

    // Late rejection from Wallet A's first balance lookup must NOT overwrite Wallet B's leaderboard or set an error
    await act(async () => {
      deferredWalletAReject[0](new AppError('NETWORK_ERROR', 'Stale Wallet A error'))
      await Promise.resolve()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('🪙 999')).toBeInTheDocument()

    // Late resolution from Wallet A's remaining lookup must NOT replace Wallet B's rows
    await act(async () => {
      deferredWalletAResolve.slice(1).forEach((resolve) => resolve(777n))
      await Promise.resolve()
    })
    expect(screen.getByText('🪙 999')).toBeInTheDocument()
    expect(screen.queryByText('🪙 777')).toBeNull()
  })
})
