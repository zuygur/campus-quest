export default function OnboardingModal({ isOpen, onClose }) {
  if (!isOpen) return null

  return (
    <div
      className="onboarding-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="onboarding-card">
        <h2 id="onboarding-title">🎓 Welcome to Campus Quest</h2>

        <p>
          Complete campus quests, earn Campus Tokens, redeem rewards, and
          discover new activities with AI recommendations.
        </p>

        <ul>
          <li>🪙 Earn Campus Tokens</li>
          <li>🎁 Redeem Rewards</li>
          <li>✨ Receive AI Recommendations</li>
          <li>🏆 Climb the Leaderboard</li>
        </ul>

        <button
          type="button"
          className="app-button"
          onClick={onClose}
        >
          Got it!
        </button>
      </div>
    </div>
  )
}
