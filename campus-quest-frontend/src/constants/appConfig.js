export const ADMIN_ADDRESS = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'
export const MAX_COMPLETION_CONCURRENCY = 5
export const SUCCESS_AUTO_DISMISS_MS = 5000

export const DEMO_LEADERBOARD_ACCOUNTS = [
  {
    name: 'Demo Admin Account',
    address: 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N',
    isDemo: true,
  },
  {
    name: 'Demo Student 1',
    address: 'GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK',
    isDemo: true,
  },
  {
    name: 'Demo Student 2',
    address: 'GCQIGHUH63TONBR75LOGGIKFG2INVBJ6B3SVXLTO4BXX3UNI352T44CD',
    isDemo: true,
  },
]

export const DEFAULT_UPCOMING_QUESTS = [
  {
    id: 1,
    title: 'Campus Career Fair',
    date: 'July 30',
    reward: 40,
    description: 'Meet companies and explore internship opportunities.',
  },
  {
    id: 2,
    title: 'Hackathon 2026',
    date: 'August 2',
    reward: 100,
    description: 'Build innovative projects with fellow students.',
  },
  {
    id: 3,
    title: 'Welcome Concert',
    date: 'August 8',
    reward: 25,
    description: 'Enjoy live music and meet new students.',
  },
]

export const DEFAULT_BADGE_DEFINITIONS = [
  {
    id: 'first-quest',
    title: 'First Quest',
    icon: '🎯',
    metric: 'completedCount',
    threshold: 1,
    description: 'Complete your first quest.',
  },
  {
    id: 'campus-explorer',
    title: 'Campus Explorer',
    icon: '🧭',
    metric: 'completedCount',
    threshold: 3,
    description: 'Complete 3 campus quests.',
  },
  {
    id: 'token-collector',
    title: 'Token Collector',
    icon: '🪙',
    metric: 'balance',
    threshold: 50,
    description: 'Hold 50 Campus Tokens in your current wallet balance.',
  },
  {
    id: 'rising-star',
    title: 'Rising Star',
    icon: '⭐',
    metric: 'balance',
    threshold: 100,
    description: 'Hold 100 Campus Tokens in your current wallet balance.',
  },
  {
    id: 'community-member',
    title: 'Community Member',
    icon: '🤝',
    metric: 'completedCount',
    threshold: 5,
    description: 'Complete 5 campus quests.',
  },
  {
    id: 'campus-legend',
    title: 'Campus Legend',
    icon: '👑',
    metric: 'balance',
    threshold: 200,
    description: 'Hold 200 Campus Tokens in your current wallet balance.',
  },
]

export const TX_STAGE_LABELS = {
  verifying: 'Verifying event QR and requesting voucher...',
  preparing: 'Preparing transaction...',
  restoring: 'Restoring expired on-chain state (sign in wallet)...',
  awaiting_signature: 'Waiting for wallet signature...',
  submitting: 'Submitting transaction to network...',
  confirming: 'Confirming transaction on Stellar Testnet...',
}

export const TX_BUTTON_LABELS = {
  verifying: 'Verifying QR...',
  preparing: 'Preparing...',
  restoring: 'Restoring state...',
  awaiting_signature: 'Sign in wallet...',
  submitting: 'Submitting...',
  confirming: 'Confirming...',
}
