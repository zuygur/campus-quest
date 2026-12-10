import { shortenAddress } from '../utils/format'

export default function Topbar({
  menuOpen,
  onToggleMenu,
  walletAddress,
  walletMenuOpen,
  onToggleWalletMenu,
  onCopyAddress,
  onDisconnect,
  txInFlight,
}) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-button"
          onClick={onToggleMenu}
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          aria-controls="primary-nav-drawer"
        >
          ☰
        </button>
        <h1>Campus Quest</h1>
      </div>

      {walletAddress && (
        <div className="topbar-right">
          <button
            type="button"
            className="wallet-chip"
            onClick={onToggleWalletMenu}
            aria-expanded={walletMenuOpen}
            aria-haspopup="menu"
            aria-controls="wallet-account-menu"
            aria-label={`Wallet account ${shortenAddress(walletAddress)}`}
          >
            👤 {shortenAddress(walletAddress)}
          </button>

          {walletMenuOpen && (
            <div
              id="wallet-account-menu"
              className="wallet-dropdown"
              role="menu"
              aria-label="Wallet actions"
            >
              <p>{walletAddress}</p>
              <button
                type="button"
                className="app-button"
                onClick={onCopyAddress}
              >
                Copy address
              </button>
              <button
                type="button"
                className="app-button secondary"
                onClick={onDisconnect}
                disabled={txInFlight}
              >
                Disconnect
              </button>
            </div>
          )}
        </div>
      )}
    </header>
  )
}
