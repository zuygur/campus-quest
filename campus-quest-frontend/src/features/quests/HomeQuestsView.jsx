import { TX_BUTTON_LABELS } from '../../constants/appConfig'

export default function HomeQuestsView({
  walletAddress,
  quests,
  filteredQuests,
  completedQuests,
  loadingQuests,
  loadingCompletedQuests,
  completionError,
  questTab,
  onSelectQuestTab,
  txState,
  txInFlight,
  questRefs,
  recommendation,
  loadingRecommendation,
  eligibleForRecommendation,
  onScrollToQuest,
  onFetchRecommendation,
  onRetryCompletionCheck,
  voucherMode,
  abiMode,
  activeQrClaim,
  claimInput,
  onClaimInputChange,
  onApplyClaimInput,
  onClearActiveQrClaim,
  onCompleteQuest,
  isAdmin,
  newQuestId,
  newQuestTitle,
  newQuestReward,
  onNewQuestIdChange,
  onNewQuestTitleChange,
  onNewQuestRewardChange,
  onCreateQuest,
}) {
  return (
    <section className="section">
      <div className="card recommendation-card">
        <div className="recommendation-header">
          <h3>
            {recommendation?.source === 'fallback'
              ? '💡 Suggested Next Quest'
              : '✨ AI Recommendation'}
          </h3>
          {recommendation && (
            <span
              className={`rec-badge ${
                recommendation.source === 'ai' ? 'ai' : 'fallback'
              }`}
            >
              {recommendation.source === 'ai'
                ? 'AI-generated'
                : 'Rule-based fallback'}
            </span>
          )}
        </div>

        {loadingRecommendation ||
        (loadingCompletedQuests && quests.length > 0 && !recommendation) ? (
          <p>Thinking...</p>
        ) : recommendation ? (
          <>
            <strong>{recommendation.quest_title}</strong>
            {recommendation.reward_amount && (
              <p>🎁 Reward: {recommendation.reward_amount} Campus Tokens</p>
            )}
            <p>{recommendation.reason}</p>
            {recommendation.source === 'fallback' && (
              <p className="rec-fallback-note">
                AI recommendation is temporarily unavailable; showing top available
                quest.
              </p>
            )}
            <div className="rec-actions">
              <button
                className="app-button"
                onClick={() => onScrollToQuest(recommendation.quest_title)}
              >
                Start Quest
              </button>
              {recommendation.source === 'fallback' && (
                <button
                  className="app-button secondary"
                  onClick={() =>
                    onFetchRecommendation(walletAddress, quests, completedQuests, {
                      force: true,
                    })
                  }
                  disabled={loadingRecommendation}
                >
                  Retry AI
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p>
              {eligibleForRecommendation.length === 0 && completionError
                ? 'Verify quest completion status to see recommendations.'
                : 'No eligible quests available to recommend.'}
            </p>
            {eligibleForRecommendation.length > 0 && (
              <button
                className="app-button secondary"
                onClick={() =>
                  onFetchRecommendation(walletAddress, quests, completedQuests, {
                    force: true,
                  })
                }
              >
                Retry Recommendation
              </button>
            )}
          </>
        )}
      </div>

      <h2>
        {questTab === 'available' ? 'Available Quests' : 'Completed Quests'}
      </h2>

      {voucherMode && (
        <div className="card claim-banner" data-abi-mode={abiMode}>
          <div className="claim-banner-header">
            <h3>Event Check-In Claim</h3>
            <span className="abi-mode-badge">ABI Mode: Voucher Claim</span>
          </div>
          {activeQrClaim ? (
            <div className="claim-active-box">
              <p>
                {activeQrClaim.questId !== null
                  ? `Event QR scanned for Quest #${activeQrClaim.questId}. Ready to verify and claim on-chain.`
                  : 'Event QR token loaded. Choose the matching quest below to claim.'}
              </p>
              <div className="claim-actions">
                {activeQrClaim.questId !== null && (
                  <button
                    className="app-button"
                    onClick={() =>
                      onCompleteQuest(
                        activeQrClaim.questId,
                        activeQrClaim.qrToken
                      )
                    }
                    disabled={
                      txInFlight ||
                      loadingCompletedQuests ||
                      completedQuests[String(activeQrClaim.questId)] === true
                    }
                  >
                    {txState?.type === 'complete' &&
                    txState?.targetId === String(activeQrClaim.questId)
                      ? TX_BUTTON_LABELS[txState.stage] || 'Processing...'
                      : `Claim Quest #${activeQrClaim.questId} with Voucher`}
                  </button>
                )}
                <button
                  className="app-button secondary"
                  onClick={onClearActiveQrClaim}
                  disabled={txInFlight}
                >
                  Clear QR
                </button>
              </div>
            </div>
          ) : (
            <div className="claim-input-row">
              <input
                className="app-input"
                type="text"
                aria-label="Event QR link or token"
                placeholder="Paste event QR link or token"
                value={claimInput}
                onChange={(e) => onClaimInputChange(e.target.value)}
              />
              <button
                type="button"
                className="app-button secondary"
                onClick={onApplyClaimInput}
                disabled={txInFlight || !claimInput.trim()}
              >
                Apply QR
              </button>
            </div>
          )}
        </div>
      )}

      <div className="quest-tabs" role="tablist" aria-label="Quest status filter">
        <div
          className={`tab-slider ${questTab === 'completed' ? 'right' : ''}`}
          aria-hidden="true"
        ></div>

        <button
          type="button"
          role="tab"
          aria-selected={questTab === 'available'}
          className="tab"
          onClick={() => onSelectQuestTab('available')}
        >
          Available
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={questTab === 'completed'}
          className="tab"
          onClick={() => onSelectQuestTab('completed')}
        >
          Completed
        </button>
      </div>

      {loadingCompletedQuests && quests.length > 0 && (
        <p className="status-note">Checking quest completion status...</p>
      )}

      {completionError && (
        <div className="completion-warning" role="alert">
          <span>{completionError}</span>
          <button
            className="app-button secondary"
            onClick={onRetryCompletionCheck}
            disabled={loadingCompletedQuests || txInFlight}
          >
            Retry status check
          </button>
        </div>
      )}

      <div className="card-list">
        {loadingQuests ? (
          <p>Loading quests...</p>
        ) : quests.length === 0 ? (
          <p>No quests available.</p>
        ) : filteredQuests.length === 0 ? (
          <p>
            {questTab === 'available'
              ? 'You have completed all available quests!'
              : 'You have not completed any quests yet.'}
          </p>
        ) : (
          filteredQuests.map((quest) => {
            const qId = String(quest.id)
            const status = completedQuests[qId]
            const isUnknown = status === 'unknown' || status === undefined
            const isThisActive =
              txState?.type === 'complete' && txState?.targetId === qId

            return (
              <div
                className="card quest-card"
                key={qId}
                ref={(el) => {
                  if (el) {
                    questRefs.current[qId] = el
                  } else {
                    delete questRefs.current[qId]
                  }
                }}
              >
                <div className="quest-card-meta">
                  <span className="quest-id-badge">Quest #{qId}</span>
                </div>
                <h3>{quest.title}</h3>
                <p>Reward: {quest.reward_amount.toString()} Campus Tokens</p>

                {questTab === 'completed' ? (
                  <span className="badge-completed">✔ Completed</span>
                ) : isUnknown && !loadingCompletedQuests ? (
                  <>
                    <span className="status-unverified">Status unavailable</span>
                    <button className="app-button" disabled>
                      Complete Quest
                    </button>
                  </>
                ) : (
                  <button
                    className="app-button"
                    onClick={() => onCompleteQuest(quest.id)}
                    disabled={
                      txInFlight || loadingCompletedQuests || status !== false
                    }
                  >
                    {isThisActive
                      ? TX_BUTTON_LABELS[txState.stage] || 'Processing...'
                      : 'Complete Quest'}
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>

      {isAdmin && (
        <div className="admin-panel card">
          <h2>Quest Management</h2>
          <p className="admin-meta">
            On-chain quests available: {quests.length}
          </p>

          <h3>Create Quest</h3>
          <input
            className="app-input"
            type="number"
            min="0"
            step="1"
            aria-label="Quest ID"
            placeholder="Quest ID"
            value={newQuestId}
            onChange={(e) => onNewQuestIdChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Quest Title"
            placeholder="Quest Title"
            value={newQuestTitle}
            onChange={(e) => onNewQuestTitleChange(e.target.value)}
          />
          <input
            className="app-input"
            type="number"
            min="1"
            step="1"
            aria-label="Reward Amount"
            placeholder="Reward Amount"
            value={newQuestReward}
            onChange={(e) => onNewQuestRewardChange(e.target.value)}
          />
          <button
            className="app-button"
            onClick={onCreateQuest}
            disabled={txInFlight}
          >
            {txState?.type === 'createQuest'
              ? TX_BUTTON_LABELS[txState.stage] || 'Creating...'
              : 'Create Quest'}
          </button>
        </div>
      )}
    </section>
  )
}
