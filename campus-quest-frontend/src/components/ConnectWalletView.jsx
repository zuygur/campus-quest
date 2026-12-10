export default function ConnectWalletView({
  voucherMode,
  activeQrClaim,
  connecting,
  onConnect,
}) {
  return (
    <div className="connect-wrapper">
      <div className="hero">
        <h2>Campus Quest</h2>
        <p>Complete quests. Earn campus tokens. Unlock rewards.</p>
      </div>

      {voucherMode && activeQrClaim && (
        <div className="card claim-banner pending-connect-qr" role="status">
          <div className="claim-banner-header">
            <h3>Pending Event Check-In</h3>
            <span className="abi-mode-badge">ABI Mode: Voucher Claim</span>
          </div>
          <p>
            {activeQrClaim.questId !== null
              ? `Event check-in QR loaded for Quest #${activeQrClaim.questId}. Connect your Stellar Testnet wallet to claim.`
              : 'Event check-in QR token loaded. Connect your Stellar Testnet wallet to claim.'}
          </p>
        </div>
      )}

      <button
        className="app-button"
        onClick={onConnect}
        disabled={connecting}
      >
        {connecting ? 'Connecting...' : 'Connect Wallet'}
      </button>

      <div className="card connect-guide">
        <h3>How Campus Quest Works</h3>
        <ul className="connect-guide-list">
          <li>1. Connect your Freighter wallet on Stellar Testnet.</li>
          <li>2. Complete available campus quests to earn Campus Tokens.</li>
          <li>3. Spend tokens in the Reward Store and track balance badges.</li>
        </ul>
      </div>
    </div>
  )
}
