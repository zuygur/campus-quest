# Campus Quest Frontend & Serverless API

React 19 (`19.2.8`) + Vite 8 (`8.4.2`) web application and Vercel Serverless API (`/api/*`) for **Campus Quest**.

For the full multi-repository overview, Testnet status disclosures, known limitations, and future development roadmap, see the [Root Project README](../README.md).

---

## Links

- 🌐 **Demo URL — deployment status not independently verified:** https://campus-quest-six.vercel.app/

---

## Architecture & Application Views

### Frontend Modules (`src/`)
- **Root Coordinator (`src/App.jsx`):** Manages wallet connection lifecycle, account-session isolation (`accountSessionSeqRef`), shared contract transaction locking/deferred wallet events (`runContractTx`, `activeTxRef`, `pendingWalletEventRef`), and tab navigation.
- **Wallet Integration (`src/wallet.js`):** Uses `@creit.tech/stellar-wallets-kit` (`2.5.0`: Freighter, Albedo, xBull, Rabet) with Testnet passphrase checks (`assertTestnetNetwork`), active address re-checks before signing (`verifyActiveWallet`), signing, and wallet event listeners.
- **Soroban Transaction Pipeline (`src/contracts.js`, `src/sorobanErrors.js`, `src/campusQuest.js`, `src/voucher.js`):**
  - Simulation, automatic `RestoreFootprintOp` state restoration on archived ledger entries, bounded confirmation polling (`30s` / `20` attempts), and mapped errors (`ContractError` `#1`–`#7`, wallet/RPC timeouts).
  - Dual-ABI `completeQuest` gated by `VITE_ENABLE_VOUCHER_CLAIM` (`'false'` = legacy 2-arg call; `'true'` = 4-arg Ed25519 voucher call with **no** legacy fallback).
- **UI Components & Feature Modules (`src/components/*`, `src/features/*`, `src/hooks/*`, `src/utils/*`, `src/constants/*`):**
  - `HomeQuestsView` + `useRecommendation`: AI/fallback recommendation card (`"AI-generated"` vs. `"Rule-based fallback"`), Event Check-In / Voucher banner (when flag enabled), Available/Completed tabs, `Quest #id` cards, `'unknown'` completion safety, and Admin Quest creation (`create_quest`; quest editing is not implemented).
  - `RewardStoreView`: Displays rewards, `BigInt`-safe affordability (`Need X more Campus Tokens`), disabled states for insufficient/invalid costs, named redemption feedback, and Admin Reward creation/editing (`create_reward`, `edit_reward`).
  - `LeaderboardView`: Ranks 3 labeled `Demo` accounts alongside the connected wallet by live Testnet balance (`BigInt` precision, partial-failure `Balance unavailable` handling, explicit error alert + `Retry Leaderboard`, and non-verified self-claim disclosures).
  - `BadgesView` & `UpcomingQuestsView`: Completion-count and spendable-balance badges (`Hold 50/100/200 Campus Tokens`; no time-based expiration), plus temporary session-local Admin preview forms.
  - `OrganizerQrView` + `useOrganizerQr`: Feature-flagged organizer SEP-10 login and 15-second polling for 45-second rotating QR links (`authSeqRef` + `accountSessionSeqRef` isolation).

### Transaction States & Error Handling
- Transaction lifecycle tracks explicit stages (`verifying` -> `preparing` -> `restoring` -> `awaiting_signature` -> `submitting` -> `confirming` -> `confirmed` / `failed`), preventing concurrent submissions via `activeTxRef`.
- Handles network mismatch (`NETWORK_MISMATCH`), wallet rejection (`USER_REJECTED`), account mismatch/switching during voucher issuance or signing (`ACCOUNT_MISMATCH`), missing/expired QRs/vouchers (`410 QR_EXPIRED`, `VOUCHER_EXPIRED`), duplicate completion (`409` / `#5`), RPC failures/timeouts (`TX_TIMEOUT`), and AI provider errors/HTTP 429 (automatic deterministic highest-reward fallback).

---

## Vercel Serverless Endpoints (`api/`)

All endpoints enforce `POST` method checks, Origin/Host validation, `application/json`, size limits (`4 KB`–`16 KB`), `no-store` cache headers, and isolate-local in-memory rate limits:

- `POST /api/recommend` ([api/recommend.js](api/recommend.js)): Validates/sanitizes quest payloads (up to `MAX_REWARD_AMOUNT = 1_000_000_000`), calls OpenRouter, and falls back deterministically on HTTP 429, missing key, timeout, or invalid model JSON.
- `POST /api/organizer/challenge` ([api/organizer/challenge.js](api/organizer/challenge.js)): Enforces `ORGANIZER_ALLOWLIST` and builds a 120s SEP-10 challenge transaction.
- `POST /api/organizer/session` ([api/organizer/session.js](api/organizer/session.js)): Verifies SEP-10 signature, timebounds (`<= 180s`), allowlist membership, and single-use challenge hash (per isolate), setting an `HttpOnly; SameSite=Strict` cookie (`4h` TTL).
- `POST /api/qr-token` ([api/qr-token.js](api/qr-token.js)): Re-validates organizer session cookie and current allowlist membership, minting 45-second HMAC-SHA256 QR tokens (`CQ_QR_V1`).
- `POST /api/issue-voucher` ([api/issue-voucher.js](api/issue-voucher.js)): Validates QR HMAC, `exp - iat <= 45s` window, expiration, and quest match; runs advisory RPC `has_completed` pre-check; signs canonical `CQ_CLAIM_V1` Ed25519 voucher bound to `studentAddress` (`180s` TTL). Note: QR tokens do not bind `studentAddress` across distinct users within their 45s window.

---

## Testnet & Feature-Flag Limitations

- **Default Legacy Mode (`VITE_ENABLE_VOUCHER_CLAIM=false`):** Matches legacy Testnet `TOKEN_ID` and `QUEST_ID` in [src/contracts.js](src/contracts.js#L15-L16). Those legacy contracts permit unauthenticated minting and 2-arg self-claims, and their `QuestIds`/`RewardIds` entries were observed archived (`liveUntilLedgerSeq: 0`) via read-only RPC.
- **Voucher Mode (`VITE_ENABLE_VOUCHER_CLAIM=true`):** Implemented locally and tested with mocks only; **not yet usable on Testnet** until upgraded contracts are rebuilt, deployed, and paired with Vercel server configuration.

---

## Local Setup

```bash
cd campus-quest-frontend
npm install
npm run dev
```

### Environment Variable Names (Never Expose Server Secrets via `VITE_`)
Configure server-side secrets only in Vercel / local server runtime (never commit `.env`):
- **AI Recommendation (`/api/recommend`):** `OPENROUTER_API_KEY` (optional; deterministic fallback runs without it), `ALLOWED_ORIGINS`
- **Organizer Auth & Voucher APIs:** `AUTH_CHALLENGE_SECRET` (SEP-10 server signing seed), `SESSION_HMAC_SECRET` (`>= 16` chars), `QR_HMAC_SECRET` (`>= 16` chars), `VERIFIER_SECRET` (Ed25519 seed paired with on-chain `VerifierKey`), `ORGANIZER_ALLOWLIST` (comma-separated Stellar `G...` addresses), `AUTH_HOME_DOMAIN`, `QUEST_CONTRACT_ID`, `STELLAR_NETWORK_PASSPHRASE`, `SOROBAN_RPC_URL`
- **Frontend Public Flag:** `VITE_ENABLE_VOUCHER_CLAIM` (`'false'` default; `'true'` enables Voucher Claim UI)

---

## Testing Instructions & Observed Results

```bash
cd campus-quest-frontend
npm test
npm run lint
npm run build
```

Previously verified local results (historical prior runs — not re-executed during documentation cleanup):
- **`npm test` (`vitest run`):** **118 passed across 10 files** (`api/recommend.test.js`, `api/organizerAuth.test.js`, `api/issue-voucher.test.js`, `src/App.test.jsx`, `src/contracts.test.js`, `src/campusQuest.test.js`, `src/voucher.test.js`, `src/wallet.test.js`, `src/sorobanErrors.test.js`, `src/recommendation.test.js`). Uses **mocked** WalletKit, `fetch`, and RPC; does **not** verify live Testnet or live Vercel endpoints.
- **`npm run lint` (`eslint .`):** **0 errors, 0 warnings**.
- **`npm run build` (`vite build`):** **Passed** (`vite v8.4.2`, `529` modules transformed).

---

## GitHub & Vercel Deployment Workflow

When pushing approved changes to a connected GitHub repository with Vercel Git integration enabled:
- Review diffs locally (`git status`, `git diff`), stage, commit, and push manually.
- Vercel automatically builds Preview or Production deployments according to the connected branch and project environment configuration.
- Deployment success and live endpoints must be verified explicitly after push (especially keeping `QUEST_ID`, `QUEST_CONTRACT_ID`, `VERIFIER_SECRET`, and `VITE_ENABLE_VOUCHER_CLAIM` aligned).

---

## Visual Walkthrough

Outdated July 2026 screenshot references have been removed from this README because the current UI includes substantial updates across Phases 7A–8.2 (affordability alerts, `Quest #id` labels, `Demo`/`You` leaderboard disclosures, updated badge descriptions, and split Admin panels). Updated screenshots will be added after the next UI and Testnet review.
