import { shortenAddress } from '../../utils/format'

export default function LeaderboardView({
  loadingLeaderboard,
  leaderboard,
  leaderboardError,
  onRetryLeaderboard,
  questsCount,
  completedCount,
}) {
  return (
    <section className="section">
      <h2>🏆 Leaderboard</h2>

      <div className="leaderboard-notice" role="note">
        <p>
          <strong>Scope:</strong> Ranks sample <strong>Demo</strong> showcase
          wallets alongside your connected wallet by live Testnet token balance.
          Full multi-user historical rankings require deploying the updated
          event-emitting contracts and persistent event indexing.
        </p>
        <p>
          <strong>Self-claim notice:</strong> Currently,{' '}
          <code>complete_quest</code> checks only the student wallet signature (
          <code>student.require_auth()</code>) without organizer/verifier
          approval, and balances reflect transfers and redemptions. This is{' '}
          <strong>not</strong> a verified university event attendance ranking.
        </p>
      </div>

      {leaderboardError && (
        <div className="completion-warning" role="alert">
          <span>{leaderboardError}</span>
          {onRetryLeaderboard && (
            <button
              type="button"
              className="app-button secondary"
              onClick={onRetryLeaderboard}
              disabled={loadingLeaderboard}
            >
              Retry Leaderboard
            </button>
          )}
        </div>
      )}

      <div className="leaderboard-list">
        {loadingLeaderboard ? (
          <p>Loading leaderboard...</p>
        ) : leaderboard.length === 0 ? (
          !leaderboardError && <p>No leaderboard entries available.</p>
        ) : (
          leaderboard.map((user, index) => {
            const hasValidBalance =
              !user.balanceUnavailable &&
              user.balance !== null &&
              user.balance !== undefined

            return (
              <div
                className={`leaderboard-row ${user.isCurrentUser ? 'current-user' : ''}`}
                key={user.address}
              >
                <div className="leaderboard-left">
                  <div className="leaderboard-name">
                    <span className="leaderboard-medal">
                      {hasValidBalance && index === 0 && '🥇'}
                      {hasValidBalance && index === 1 && '🥈'}
                      {hasValidBalance && index === 2 && '🥉'}
                    </span>

                    <span>{user.name}</span>

                    {user.isDemo && (
                      <span className="leaderboard-badge demo">Demo</span>
                    )}
                    {user.isCurrentUser && (
                      <span className="leaderboard-badge you">You</span>
                    )}
                  </div>

                  <div className="leaderboard-address">
                    {shortenAddress(user.address)}
                  </div>

                  {user.isCurrentUser && questsCount > 0 && (
                    <div className="leaderboard-subtext">
                      Completed among current quests: {completedCount} / {questsCount}{' '}
                      (excludes removed quests)
                    </div>
                  )}
                </div>

                <div className="leaderboard-score">
                  {hasValidBalance ? `🪙 ${user.balance}` : 'Balance unavailable'}
                </div>
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
