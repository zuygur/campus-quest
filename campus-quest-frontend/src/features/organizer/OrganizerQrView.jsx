export default function OrganizerQrView({
  organizerSession,
  authenticatingOrganizer,
  txInFlight,
  quests,
  qrQuestId,
  liveQr,
  qrPolling,
  qrError,
  qrCountdownSec,
  onAuthenticate,
  onSelectQuest,
  onStartLiveQr,
  onStopLiveQr,
  onResetSession,
  onCopyClaimUrl,
}) {
  return (
    <section className="organizer-section">
      <div className="card organizer-panel">
        <div className="claim-banner-header">
          <h2>Organizer Event Check-In QR</h2>
          <span className="abi-mode-badge">ABI Mode: Voucher Claim</span>
        </div>
        <p className="admin-meta">
          Authenticate with an authorized organizer wallet to broadcast
          short-lived rotating check-in QR links (refreshes every 15s, valid for
          45s).
        </p>

        {!organizerSession ? (
          <div className="organizer-auth-box">
            <button
              className="app-button"
              onClick={onAuthenticate}
              disabled={authenticatingOrganizer || txInFlight}
            >
              {authenticatingOrganizer
                ? 'Sign Challenge in Wallet...'
                : 'Authenticate Organizer Wallet'}
            </button>
          </div>
        ) : (
          <div className="organizer-session-box">
            <p className="organizer-status">
              Authenticated as{' '}
              <strong>
                {organizerSession.organizerAddress.slice(0, 6)}...
                {organizerSession.organizerAddress.slice(-4)}
              </strong>
            </p>

            <select
              className="app-input"
              aria-label="Select Quest for Event QR"
              value={qrQuestId}
              onChange={(e) => onSelectQuest(e.target.value)}
            >
              <option value="">Select a quest...</option>
              {quests.map((q) => (
                <option key={String(q.id)} value={String(q.id)}>
                  #{q.id.toString()} — {q.title}
                </option>
              ))}
            </select>

            <div className="claim-actions">
              {!qrPolling ? (
                <button
                  className="app-button"
                  onClick={onStartLiveQr}
                  disabled={qrQuestId === ''}
                >
                  {liveQr ? 'Resume Live QR' : 'Start Live QR'}
                </button>
              ) : (
                <button
                  className="app-button secondary"
                  onClick={onStopLiveQr}
                >
                  Stop Live QR
                </button>
              )}
              <button
                className="app-button secondary"
                onClick={onResetSession}
              >
                Reset Organizer Session
              </button>
            </div>

            {liveQr && (
              <div className="qr-box">
                <div className="qr-countdown-row">
                  <span className="qr-quest-badge">Quest #{liveQr.questId}</span>
                  <span
                    className={`qr-countdown-badge ${
                      qrCountdownSec === 0 ? 'expired' : ''
                    }`}
                  >
                    {qrCountdownSec > 0
                      ? `Valid for ${qrCountdownSec}s`
                      : 'Expired — refresh to continue'}
                  </span>
                </div>
                <p className="qr-url-display">{liveQr.claimUrl}</p>
                <div className="claim-actions">
                  <button
                    className="app-button secondary"
                    onClick={onCopyClaimUrl}
                  >
                    Copy Check-In Link
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {qrError && (
          <div className="completion-warning" role="alert">
            <span>{qrError}</span>
            {organizerSession && qrQuestId !== '' && !qrPolling && (
              <button
                className="app-button secondary"
                onClick={onStartLiveQr}
              >
                Retry QR
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
