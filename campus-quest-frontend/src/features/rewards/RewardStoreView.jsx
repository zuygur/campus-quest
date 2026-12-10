import { TX_BUTTON_LABELS } from '../../constants/appConfig'
import { parseBigIntSafe } from '../../utils/format'

export default function RewardStoreView({
  rewards,
  loadingRewards,
  parsedBalance,
  txState,
  txInFlight,
  onRedeemReward,
  isAdmin,
  newRewardId,
  newRewardTitle,
  newRewardCost,
  onNewRewardIdChange,
  onNewRewardTitleChange,
  onNewRewardCostChange,
  onCreateReward,
  editRewardId,
  editRewardTitle,
  editRewardCost,
  onSelectRewardToEdit,
  onEditRewardTitleChange,
  onEditRewardCostChange,
  onEditReward,
}) {
  return (
    <section className="section">
      <h2>Reward Store</h2>
      <div className="card-list">
        {loadingRewards ? (
          <p>Loading rewards...</p>
        ) : rewards.length === 0 ? (
          <p>No rewards available yet.</p>
        ) : (
          rewards.map((reward) => {
            const rId = String(reward.id)
            const isThisActive =
              txState?.type === 'redeem' && txState?.targetId === rId
            const rewardCost = parseBigIntSafe(reward.cost)
            const hasValidCost = rewardCost !== null && rewardCost > 0n
            const isInsufficient =
              parsedBalance !== null &&
              hasValidCost &&
              parsedBalance < rewardCost
            const tokensNeeded = isInsufficient ? rewardCost - parsedBalance : 0n

            return (
              <div className="card reward-card" key={rId}>
                <h3>{reward.title}</h3>
                <p>
                  {hasValidCost
                    ? `🪙 ${rewardCost.toString()} Campus Tokens`
                    : 'Reward cost unavailable'}
                </p>
                {!hasValidCost ? (
                  <p className="reward-affordability insufficient">
                    Reward cost unavailable — redemption disabled.
                  </p>
                ) : (
                  parsedBalance !== null && (
                    <p
                      className={`reward-affordability ${
                        isInsufficient ? 'insufficient' : 'affordable'
                      }`}
                    >
                      {isInsufficient
                        ? `Need ${tokensNeeded.toString()} more Campus Tokens`
                        : 'Affordable with your current balance'}
                    </p>
                  )
                )}
                <button
                  type="button"
                  className="app-button"
                  onClick={() => onRedeemReward(reward.id)}
                  disabled={txInFlight || !hasValidCost || isInsufficient}
                >
                  {isThisActive
                    ? TX_BUTTON_LABELS[txState.stage] || 'Processing...'
                    : 'Redeem'}
                </button>
              </div>
            )
          })
        )}
      </div>

      {isAdmin && (
        <div className="admin-panel card">
          <h2>Reward Management</h2>
          <p className="admin-meta">
            On-chain rewards available: {rewards.length}
          </p>

          <h3>Create Reward</h3>
          <input
            className="app-input"
            type="number"
            min="0"
            step="1"
            aria-label="Reward ID"
            placeholder="Reward ID"
            value={newRewardId}
            onChange={(e) => onNewRewardIdChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Reward Title"
            placeholder="Reward Title"
            value={newRewardTitle}
            onChange={(e) => onNewRewardTitleChange(e.target.value)}
          />
          <input
            className="app-input"
            type="number"
            min="1"
            step="1"
            aria-label="Reward Cost"
            placeholder="Cost"
            value={newRewardCost}
            onChange={(e) => onNewRewardCostChange(e.target.value)}
          />
          <button
            className="app-button"
            onClick={onCreateReward}
            disabled={txInFlight}
          >
            {txState?.type === 'createReward'
              ? TX_BUTTON_LABELS[txState.stage] || 'Creating...'
              : 'Create Reward'}
          </button>

          <h3>Edit Existing Reward</h3>
          {rewards.length === 0 ? (
            <p className="admin-meta">Create a reward first to edit it.</p>
          ) : (
            <>
              <select
                className="app-input"
                aria-label="Select Reward to Edit"
                value={editRewardId}
                onChange={(e) => onSelectRewardToEdit(e.target.value)}
              >
                <option value="">Select a reward...</option>
                {rewards.map((r) => (
                  <option key={String(r.id)} value={String(r.id)}>
                    #{r.id.toString()} — {r.title} ({r.cost.toString()} tokens)
                  </option>
                ))}
              </select>
              <input
                className="app-input"
                type="text"
                aria-label="Updated Reward Title"
                placeholder="Updated Reward Title"
                value={editRewardTitle}
                onChange={(e) => onEditRewardTitleChange(e.target.value)}
              />
              <input
                className="app-input"
                type="number"
                min="1"
                step="1"
                aria-label="Updated Reward Cost"
                placeholder="Updated Cost"
                value={editRewardCost}
                onChange={(e) => onEditRewardCostChange(e.target.value)}
              />
              <button
                className="app-button"
                onClick={onEditReward}
                disabled={txInFlight}
              >
                {txState?.type === 'editReward'
                  ? TX_BUTTON_LABELS[txState.stage] || 'Updating...'
                  : 'Save Reward Changes'}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
