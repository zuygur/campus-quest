const NAV_ITEMS = [
  { id: 'home', label: 'Home' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'upcoming', label: 'Upcoming Quests' },
  { id: 'badges', label: 'Badges' },
  { id: 'tokens', label: 'Reward Store' },
]

export default function NavigationDrawer({
  isOpen,
  activeTab,
  voucherMode,
  onSelectTab,
  onClose,
}) {
  if (!isOpen) return null

  return (
    <>
      <div
        className="menu-overlay"
        aria-hidden="true"
        onClick={onClose}
      />
      <nav
        id="primary-nav-drawer"
        className="menu-drawer"
        aria-label="Main navigation"
      >
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`menu-item ${activeTab === item.id ? 'active' : ''}`}
            aria-current={activeTab === item.id ? 'page' : undefined}
            onClick={() => onSelectTab(item.id)}
          >
            {item.label}
          </button>
        ))}
        {voucherMode && (
          <button
            type="button"
            className={`menu-item ${activeTab === 'organizer' ? 'active' : ''}`}
            aria-current={activeTab === 'organizer' ? 'page' : undefined}
            onClick={() => onSelectTab('organizer')}
          >
            Event Check-In QR
          </button>
        )}
        <button
          type="button"
          className="menu-item disabled"
          disabled
          aria-disabled="true"
        >
          Contact
        </button>
      </nav>
    </>
  )
}
