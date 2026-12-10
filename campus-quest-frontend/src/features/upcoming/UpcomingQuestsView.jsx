export default function UpcomingQuestsView({
  upcomingQuests,
  isAdmin,
  editingUpcomingId,
  upcomingTitle,
  upcomingDate,
  upcomingReward,
  upcomingDescription,
  onUpcomingTitleChange,
  onUpcomingDateChange,
  onUpcomingRewardChange,
  onUpcomingDescriptionChange,
  onEditUpcomingPreview,
  onRemoveUpcomingPreview,
  onSaveUpcomingPreview,
  onResetUpcomingDefaults,
}) {
  return (
    <section className="section">
      <h2>Upcoming Quests</h2>

      <div className="card-list">
        {upcomingQuests.length === 0 ? (
          <p>No upcoming quests scheduled.</p>
        ) : (
          upcomingQuests.map((quest) => (
            <div className="card upcoming-card" key={quest.id}>
              <h3>{quest.title}</h3>

              <p>📅 {quest.date}</p>

              <p>🎁 Reward: {quest.reward} Campus Tokens</p>

              <p>{quest.description}</p>
            </div>
          ))
        )}
      </div>

      {isAdmin && (
        <div className="admin-panel card">
          <h2>Upcoming Quest Management</h2>
          <p className="preview-notice">
            Temporary local preview only — changes are not saved on-chain or
            shared with other users.
          </p>

          <div className="admin-list">
            {upcomingQuests.map((quest) => (
              <div className="admin-list-item" key={quest.id}>
                <span>
                  {quest.title} ({quest.date} • {quest.reward} tokens)
                </span>
                <div className="admin-item-actions">
                  <button
                    type="button"
                    className="app-button secondary"
                    onClick={() => onEditUpcomingPreview(quest)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="app-button secondary"
                    onClick={() => onRemoveUpcomingPreview(quest.id)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>

          <h3>
            {editingUpcomingId !== null
              ? 'Edit Upcoming Preview'
              : 'Add Upcoming Preview'}
          </h3>
          <input
            className="app-input"
            type="text"
            aria-label="Upcoming Quest Title"
            placeholder="Upcoming Quest Title"
            value={upcomingTitle}
            onChange={(e) => onUpcomingTitleChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Event Date"
            placeholder="Event Date (e.g. September 5)"
            value={upcomingDate}
            onChange={(e) => onUpcomingDateChange(e.target.value)}
          />
          <input
            className="app-input"
            type="number"
            min="1"
            step="1"
            aria-label="Preview Reward"
            placeholder="Preview Reward"
            value={upcomingReward}
            onChange={(e) => onUpcomingRewardChange(e.target.value)}
          />
          <input
            className="app-input"
            type="text"
            aria-label="Upcoming Quest Description"
            placeholder="Description"
            value={upcomingDescription}
            onChange={(e) => onUpcomingDescriptionChange(e.target.value)}
          />
          <div className="rec-actions">
            <button
              type="button"
              className="app-button"
              onClick={onSaveUpcomingPreview}
            >
              {editingUpcomingId !== null ? 'Update Preview' : 'Add Preview'}
            </button>
            <button
              type="button"
              className="app-button secondary"
              onClick={onResetUpcomingDefaults}
            >
              Reset Defaults
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
