export default function NotificationBanners({
  error,
  feedback,
  onDismissError,
  onDismissFeedback,
}) {
  if (!error && !feedback) return null

  return (
    <div className="notification-region" aria-label="Notifications">
      {error && (
        <div className="notification-banner error" role="alert">
          <span className="notification-text">{error}</span>
          <button
            type="button"
            className="notification-dismiss"
            onClick={onDismissError}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
      {feedback && (
        <div className="notification-banner success" role="status">
          <span className="notification-text">{feedback}</span>
          <button
            type="button"
            className="notification-dismiss"
            onClick={onDismissFeedback}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}
    </div>
  )
}
