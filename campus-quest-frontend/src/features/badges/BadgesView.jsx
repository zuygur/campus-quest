export default function BadgesView({
  badges,
  badgeDefinitions,
  isAdmin,
  badgeTitle,
  badgeIcon,
  badgeMetric,
  badgeThreshold,
  badgeDescription,
  onBadgeTitleChange,
  onBadgeIconChange,
  onBadgeMetricChange,
  onBadgeThresholdChange,
  onBadgeDescriptionChange,
  onAddBadgePreview,
  onRemoveBadgePreview,
  onResetBadgeDefaults,
}) {
  return (
    <section className="section">
      <h2>Badges</h2>
      <p className="status-note">
        Quest badges count completions among currently listed quests. Token
        badges reflect your wallet&apos;s current spendable balance (redeeming
        rewards lowers your balance).
      </p>

      <div className="card-list">
        {badges.map((badge) => (
          <div
            key={badge.id}
            className={`card badge-card ${badge.unlocked ? '' : 'locked'}`}
          >
            <h3>
              {badge.icon} {badge.title}
            </h3>

            <p>{badge.description}</p>

            <span className={badge.unlocked ? 'badge-completed' : 'badge-expired'}>
              {badge.unlocked ? 'Unlocked' : 'Locked'}
            </span>
          </div>
        ))}
      </div>

      {isAdmin && (
        <div className="admin-panel card">
          <h2>Badge Management</h2>
          <p className="preview-notice">
            Temporary local preview only — badge criteria are computed
            client-side and are not stored on-chain or shared with other users.
          </p>

          <div className="admin-list">
            {badgeDefinitions.map((badge) => (
              <div className="admin-list-item" key={badge.id}>
                <span>
                  {badge.icon} {badge.title} —{' '}
                  {badge.metric === 'balance'
                    ? `Balance >= ${badge.threshold}`
                    : `Completed >= ${badge.threshold}`}
                </span>
                <button
                  type="button"
                  className="app-button secondary"
                  onClick={() => onRemoveBadgePreview(badge.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <h3>Add Badge Preview</h3>
          <input
            className="app-input"
            type="text"
            aria-label="Badge Title"
            placeholder="Badge Title"
            value={badgeTitle}
            onChange={(e) => onBadgeTitleChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Badge Icon"
            placeholder="Badge Icon (e.g. 🏅)"
            value={badgeIcon}
            onChange={(e) => onBadgeIconChange(e.target.value)}
          />
          <select
            className="app-input"
            aria-label="Badge Criterion"
            value={badgeMetric}
            onChange={(e) => onBadgeMetricChange(e.target.value)}
          >
            <option value="completedCount">Completed Quests</option>
            <option value="balance">Current Token Balance</option>
          </select>
          <input
            className="app-input"
            type="number"
            min="1"
            step="1"
            aria-label="Badge Threshold"
            placeholder="Badge Threshold"
            value={badgeThreshold}
            onChange={(e) => onBadgeThresholdChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Badge Description"
            placeholder="Badge Description"
            value={badgeDescription}
            onChange={(e) => onBadgeDescriptionChange(e.target.value)}
          />
          <div className="rec-actions">
            <button
              type="button"
              className="app-button"
              onClick={onAddBadgePreview}
            >
              Add Badge Preview
            </button>
            <button
              type="button"
              className="app-button secondary"
              onClick={onResetBadgeDefaults}
            >
              Reset Defaults
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
