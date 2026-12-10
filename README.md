# Campus Quest

A gamified university engagement platform built with **React 19**, **Vite 8**, **Vercel Serverless Functions**, and **Stellar Soroban** smart contracts in **Rust**. Students connect a Stellar Testnet wallet, complete campus quests, earn **Campus Tokens**, redeem campus rewards, receive **OpenRouter AI** next-quest recommendations with deterministic fallback, and view progress through badges and a bounded sample/connected-wallet leaderboard.

> **Current Testnet & Deployment Status**
>
> - **Currently deployed Stellar Testnet contracts (`CCEF...SKKP` and `CDQA...AVXY`) are legacy versions.** Read-only Testnet RPC checks verified that deployed `TOKEN_ID` currently has empty instance storage (`[]`, no `Admin` or `Minter`) and deployed `QUEST_ID` exposes only the legacy two-argument self-claim `complete_quest(quest_id, student)` ABI (`student.require_auth()`) without `VerifierKey` or versioned `cq_v1` events (and its `QuestIds` / `RewardIds` entries are currently archived at `liveUntilLedgerSeq: 0`). Neither deployed contract has an on-chain upgrade method, so upgraded contracts require a new contract deployment.
> - **Upgraded contracts and voucher verification are `Implemented locally` only.** Minter-gated minting, four-argument Ed25519 voucher claims, versioned contract events (`cqt_v1` / `cq_v1`), and organizer SEP-10 + rotating QR endpoints are implemented in local source code and **`Tested with mocks`** / local Rust tests, **not yet rebuilt into fresh `.wasm` binaries, deployed to Testnet, or verified through actual Testnet transactions**.
> - **Voucher mode is disabled by default:** `VITE_ENABLE_VOUCHER_CLAIM` defaults to `'false'` so the frontend matches the currently deployed legacy Testnet contracts until a coordinated contract and environment migration is approved and executed.
> - **Live deployment URL status:** Any existing external demo URL status is **`Preview/live deployment not verified`** independently in this repository review.

---

## Project Structure

| Directory | Purpose | Documentation |
| --- | --- | --- |
| [`campus-quest-frontend/`](campus-quest-frontend/) | React 19 / Vite 8 SPA, Stellar Wallets Kit integration, modular components/hooks/features, and Vercel `/api/*` serverless endpoints | [Frontend README](campus-quest-frontend/README.md) |
| [`campus-token-contract/`](campus-token-contract/) | Soroban Rust token contract (`Admin`, single `Minter`, `mint`, `transfer`, `burn`, `balance`, TTLs, `cqt_v1` events) | [Token Contract README](campus-token-contract/README.md) |
| [`quest-reward-contract/`](quest-reward-contract/) | Soroban Rust quest & reward contract (quests, rewards, `Completed` replay guard, Ed25519 `CQ_CLAIM_V1` voucher verification, TTLs, `cq_v1` events) | [Quest Contract README](quest-reward-contract/README.md) |
| `screenshots/` | Older July 2026 UI reference captures (excluded from README galleries pending UI refresh after next review) | [Visual Walkthrough Note](#visual-walkthrough) |

---

## Problem Statement & Solution

Universities host workshops, club fairs, hackathons, and volunteer activities every semester, but participation tracking is often fragmented across disconnected spreadsheets and lacks transparent student incentives.

Campus Quest addresses this with:
1. **On-chain quest and reward accounting** on Stellar Soroban (`quest-reward-contract` + `campus-token-contract`).
2. **Wallet-based identity and signing** using `@creit.tech/stellar-wallets-kit` (Freighter, Albedo, xBull, Rabet) on Stellar Testnet.
3. **Personalized next-quest discovery** via `/api/recommend` (OpenRouter API with deterministic highest-reward fallback).
4. **Feature-flagged event check-in security** (local source only) replacing open self-claims with organizer SEP-10 login, 45-second rotating QR tokens, and Ed25519 voucher verification.

---

## Technology Stack

- **Frontend:** React (`19.2.8`), Vite (`8.4.2`), JavaScript (ESM), CSS
- **Blockchain & Wallets:** Rust (`edition = "2021"`), `soroban-sdk` (`26.1.1`), Stellar Testnet, `@stellar/stellar-sdk` (`16.4.1`), `@creit.tech/stellar-wallets-kit` (`2.5.0`)
- **Serverless API & AI:** Vercel Serverless Functions (`campus-quest-frontend/api/`), Node.js `crypto`, Stellar SEP-10 `WebAuth`, OpenRouter API, `@vercel/analytics`
- **Testing & Quality:** Vitest (`5.1.2`, `jsdom` & `node` environments), `@testing-library/react`, ESLint (`10.16.0`), Rust `cargo test` & `cargo fmt`

---

## System Architecture

```mermaid
flowchart LR
    U[Student / Admin / Organizer Browser] --> WK[Stellar Wallets Kit 2.5.0]
    U --> FE[React 19 + Vite 8 Frontend]
    FE -->|POST /api/recommend| REC["AI Endpoint (OpenRouter + Fallback)"]
    FE -.->|Feature-Flagged: VITE_ENABLE_VOUCHER_CLAIM=true| ORG["Organizer SEP-10, /api/qr-token, /api/issue-voucher"]
    FE -->|Soroban JSON-RPC| RPC[Stellar Testnet RPC]
    RPC --> QC[quest-reward-contract]
    QC -->|cross-contract mint / burn| TC[campus-token-contract]
```

*Dashed paths indicate locally implemented organizer/voucher workflows gated by `VITE_ENABLE_VOUCHER_CLAIM=true`; the currently deployed legacy Testnet contracts support only the two-argument self-claim ABI.*

---

## Current Functionality Inventory & User Walkthrough

Status labels below reflect actual source and test verification:
- **`Implemented locally`**: Present in local source code.
- **`Tested with mocks`**: Verified in automated Vitest / Node tests using mocked wallets, `fetch`, and RPC.
- **`Read-only Testnet verified`**: Checked via read-only Soroban RPC `getLedgerEntries` queries (`soroban-testnet.stellar.org`).
- **`Verified through actual Testnet transactions`**: Confirmed by live Testnet transaction submission and ledger confirmation (**none executed for upgraded contracts**).
- **`Preview/live deployment not verified`**: Hosted Vercel deployment not verified in this review.
- **`Planned / not implemented`**: Documented for future roadmap work only.

### 1. Student Experience
- **Wallet Connection & Account Safety (`Implemented locally`, `Tested with mocks`):** Connect or disconnect Freighter, Albedo, xBull, or Rabet; enforce Stellar Testnet passphrase (`NETWORK_MISMATCH`); re-verify active account before signing (`verifyActiveWallet`, `assertSignedBySource`); clear account-scoped data (`resetAccountScopedState`) and defer wallet events while transactions lock (`activeTxRef`, `pendingWalletEventRef`).
- **Quest Discovery & Completion (`Implemented locally`, `Tested with mocks`):** Browse Available and Completed quests (`Quest #id` and `Campus Tokens` labels). Status checks run with bounded concurrency (`<= 5`), treating failed RPC checks safely as `'unknown'` (`Status unavailable`) rather than incomplete. Legacy Testnet mode submits 2-arg `complete_quest`; voucher mode (`VITE_ENABLE_VOUCHER_CLAIM=true`) requires a QR/voucher and submits 4-arg `complete_quest` with zero legacy fallback.
- **Token Balance & Reward Store (`Implemented locally`, `Tested with mocks`):** Displays whole-token wallet balance (`BigInt`-safe parsing). Reward Store displays costs, disables `Redeem` when balance is insufficient (`Need X more Campus Tokens`) or cost is invalid, leaves actions enabled cleanly when balance is loading/unavailable (on-chain check remains authoritative), and names redeemed rewards in confirmation banners.
- **Leaderboard (`Implemented locally`, `Tested with mocks`):** Bounded prototype ranking 3 labeled `Demo` accounts alongside the connected wallet using live RPC `balance()` queries (`BigInt`-sorted, partial failure markers showing `Balance unavailable`, explicit error banner + `Retry Leaderboard`). **Not a persistent global activity index**; includes explicit disclosures about sample scope and legacy self-claim risk.
- **Badges & Upcoming Quests (`Implemented locally`, `Tested with mocks`):** Badges evaluate completion count among currently listed quests and current spendable token balance (`Hold 50/100/200 Campus Tokens` — spending tokens in Reward Store re-locks balance badges; **time-based badge expiration is `Planned / not implemented`**). Upcoming Quests display default local session previews.
- **AI Quest Recommendations (`Implemented locally`, `Tested with mocks`):** Calls `/api/recommend` only after quest completion verification settles, excludes completed/`'unknown'`/oversized (`> 1_000_000_000`) rewards, and transparently switches between `"AI-generated"` and `"Rule-based fallback"` (highest eligible reward) on HTTP 429, provider failure, timeout, or missing `OPENROUTER_API_KEY`.

### 2. Admin Experience
- **UI Access Gate (`Implemented locally`, `Tested with mocks`):** Admin tools appear only when the connected wallet matches `ADMIN_ADDRESS` in [appConfig.js](campus-quest-frontend/src/constants/appConfig.js).
- **Available Admin UI Actions (`Implemented locally`, `Tested with mocks`):**
  - On-chain `create_quest` (Home tab) — note **quest editing and deletion (`edit_quest`) are `Planned / not implemented`**.
  - On-chain `create_reward` and `edit_reward` (Reward Store tab).
  - Temporary session-local preview editors for Upcoming Quests and Badge rules (not persisted on-chain or shared across users).
- **Contract Functions Without Admin UI (`Implemented locally` in Rust only):** `campus-token-contract` `set_admin`, `set_minter`, `clear_minter`, `transfer`, and `quest-reward-contract` `set_verifier_key`, `clear_verifier_key` are executed via Stellar CLI/SDK rather than Admin UI forms.

### 3. Organizer & QR Check-In Experience (`Implemented locally`, `Tested with mocks` — Not Live on Testnet)
When `VITE_ENABLE_VOUCHER_CLAIM=true` (and paired upgraded contracts + Vercel secrets are deployed):
1. An organizer connects a wallet listed in `ORGANIZER_ALLOWLIST` and signs a 120s SEP-10 challenge (`/api/organizer/challenge` -> `/api/organizer/session`) to receive an `HttpOnly; SameSite=Strict` session cookie.
2. The Organizer QR view polls `/api/qr-token` every 15s for 45-second HMAC-signed QR check-in links (`CQ_QR_V1`).
3. Students scan/paste the QR link (including pre-connect URL `?claimQuest=...&qr=...` preservation), connect their wallet, and request a student-bound voucher from `/api/issue-voucher` (`CQ_CLAIM_V1` XDR signed by `VERIFIER_SECRET`).
4. `quest-reward-contract` verifies the Ed25519 signature on-chain before minting tokens and recording `Completed(quest_id, student)`.

---

## Error Handling & Security Mechanisms

- **Wallet & Transaction Safety:** Enforces Testnet passphrase, blocks concurrent transactions (`activeTxRef`), restores expired Soroban entries automatically when simulation returns a restore preamble (`RestoreFootprintOp`), bounds confirmation polling (`30s` / `20` attempts), and translates contract errors (`#1`–`#7`) and wallet cancellations into actionable messages.
- **API & Auth Hardening:** Origin/Host checks, strict `application/json` content-type validation, endpoint body size limits (`4 KB`–`16 KB`), `no-store` cache headers, `parseOrganizerAllowlist` verification on both SEP-10 login and QR issuance, single-use SEP-10 challenge hashes (per isolate), and isolate-local sliding-window IP/global rate limiters.
- **Account-Switch & Race Isolation:** Session sequence counters (`accountSessionSeqRef`, `authSeqRef`, `recSeqRef`) and `AbortController` cleanup prevent stale RPC, AI, organizer auth, or manual QR drafts from leaking across wallet switches or disconnects.

---

## Smart Contract Architecture

| Contract | Local Source Capabilities (`Implemented locally`) | Legacy Deployed Testnet State (`Read-only Testnet verified`) |
| --- | --- | --- |
| [`campus-token-contract`](campus-token-contract/README.md) | `__constructor(admin)`, single-step `set_admin`, single-slot `set_minter`/`clear_minter`, minter-gated `mint`, holder-authorized `transfer`/`burn`, `balance`, TTLs (`7d/30d` Instance, `30d/90d` Persistent), `cqt_v1` events | `CCEF...SKKP`: empty Instance storage (`[]`); no `Minter` authorization; no upgrade method; no `cqt_v1` events |
| [`quest-reward-contract`](quest-reward-contract/README.md) | `__constructor(admin, token_contract)`, `set_verifier_key`/`clear_verifier_key`, `create_quest`, `create_reward`, `edit_reward`, 4-arg Ed25519 voucher `complete_quest`, `Completed` replay guard, `redeem_reward`, TTLs, `cq_v1` events | `CDQA...AVXY`: stores `Admin` and `TokenContract`; no `VerifierKey`; legacy 2-arg `complete_quest` ABI only; `QuestIds`/`RewardIds` archived (`liveUntil: 0`); no `set_admin`; no upgrade method |

---

## Local Setup & Testing Evidence

### Prerequisites & Setup
- Node.js (`v18+`), `npm`, Rust + `cargo`, and Stellar CLI (`stellar` `27.0.0`) for contract builds.
- See [Frontend README](campus-quest-frontend/README.md#local-setup) for development server and server-side environment variable **names** (never commit `.env` or expose secrets via `VITE_`).

### Observed Testing & Build Evidence (Historical / Previously Verified — Not Rerun Here)
Local automated suites test logic and mocked boundaries; they do **not** establish live Testnet integration for the upgraded contracts:

| Suite / Check | Scope & Type | Previously Verified Result | Important Caveats |
| --- | --- | --- | --- |
| `campus-quest-frontend` `npm test` | Mocked Vitest (`jsdom` + `node`, 10 files) | **118/118 passed** (Phase 9.2C.1) | Uses mocked WalletKit, RPC, and `fetch` |
| `campus-quest-frontend` `npm run lint` | ESLint static check | **0 errors, 0 warnings** (Phase 9.2C.1) | — |
| `campus-quest-frontend` `npm run build` | Vite `8.4.2` production bundle | **Passed** (`529` modules transformed, Phase 9.2C.1) | Main JS chunk `778.82 kB` (`> 500 kB`) |
| `campus-token-contract` `cargo test` | Local Soroban `Env` unit tests | **39 passed, 0 failed** (historical Phase 9.0/9.1) | `cargo fmt --check` **exits `1`** (formatting diffs in `src/lib.rs` & `src/test.rs`); local `.wasm` from `2026-11-30` is **stale** |
| `quest-reward-contract` `cargo test` | Local Soroban `Env` + cross-contract + XDR parity | **59 passed, 0 failed** (historical Phase 9.0/9.1); `cargo fmt --check` exits `0` | Local `.wasm` from `2026-11-30` is **stale** |
| Testnet RPC Read-Only Checks | `getLedgerEntries` on `soroban-testnet.stellar.org` | Verified legacy `TOKEN_ID` / `QUEST_ID` state (Phase 9.3/9.4) | **Zero** live Testnet transactions executed for upgraded contracts |

---

## Known Limitations

1. **Testnet Deployment Mismatch & Stale WASMs:** Legacy Testnet contracts remain configured by default; updated WASMs (`2026-11-30`) must be rebuilt from current source (`2026-12-04`) and deployed to fresh contract IDs.
2. **Voucher Flow Inactive by Default:** `VITE_ENABLE_VOUCHER_CLAIM` defaults to `'false'`; enabling `'true'` without deploying the upgraded contracts and Vercel secrets will fail against the legacy quest contract.
3. **No Global Indexer or Database:** No historical transaction feed or persistent global multi-user leaderboard exists.
4. **QR Cross-Student Sharing Within 45s & Sybil Risk:** `CQ_QR_V1` QR tokens bind `questId` and timestamps (`45s` TTL), not `studentAddress`. Sharing a live QR across distinct wallets within 45 seconds is not blocked.
5. **Isolate-Local Serverless Limits:** Vercel rate-limit maps and SEP-10 challenge replay tracking are isolate-local best-effort only.
6. **Immutable Quests & Single-Step Token Admin:** Quests cannot be edited/deleted after creation (`edit_quest` not implemented); `quest-reward-contract` lacks `set_admin`, and `campus-token-contract` `set_admin` is single-step.
7. **Spendable-Balance Badges:** Token badges unlock/re-lock based on current spendable wallet balance rather than cumulative lifetime earnings; time-based badge expiration is not implemented.

---

## Future Development Roadmap (`Planned / Not Implemented`)

These stages outline planned next steps only and are **not** currently implemented:

### Stage 1 — Complete Testnet Migration
- Resolve `cargo fmt --check` diffs in `campus-token-contract` and re-run both Rust test suites.
- Rebuild WASM artifacts (`stellar contract build`) from latest source and verify `contractspecv0` & SHA-256 hashes.
- Deploy new `campus-token-contract` and `quest-reward-contract` instances (`Admin`-signed `__constructor`), authorize `NEW_QUEST_ID` via `set_minter`, and register `VerifierKey` via `set_verifier_key`.
- Update `TOKEN_ID` / `QUEST_ID` / `QUEST_CONTRACT_ID` consistently, verify controlled Vercel Preview E2E workflows, and enable `VITE_ENABLE_VOUCHER_CLAIM=true` only after checkpoints pass.

### Stage 2 — Improve Attendance Security
- Bind QR check-ins or claim authorizations to verified student attendance rather than transferable short-TTL tokens.
- Evaluate persistent single-use check-in state or per-student roster verification to block cross-student sharing within the 45s window and harden Sybil resistance while staying affordable for a student portfolio.

### Stage 3 — Improve Data and Leaderboard Architecture
- Evaluate lightweight persistent storage / event indexing (for example, a small PostgreSQL instance, Supabase free tier, or a Stellar event-indexing service — options to evaluate, not mandatory paid commitments) to index `cq_v1` / `cqt_v1` events.
- Build a persistent multi-user leaderboard, cumulative earned/spent token tracking, historical quest activity views, and lifetime-achievement badge rules.

### Stage 4 — Improve Admin Functionality
- Add `edit_quest` / quest deactivation on-chain, safer two-step admin ownership transfer, and admin UI views for organizer allowlist / operational status and activity logs.

### Stage 5 — Improve AI Recommendations
- Enrich recommendation context using structured quest categories, completion history, and reward pacing with clearer explainability while keeping deterministic fallback active.

### Stage 6 — UX, Accessibility & Performance
- Further polish mobile layouts, loading/error recovery states, keyboard/screen-reader flows, onboarding clarity, and code-splitting / lazy loading to reduce the Vite bundle size (`> 500 kB`).

---

## Vercel & GitHub Deployment Notes

If deployed via Vercel Git integration:
- Local changes must be reviewed, staged, committed, and pushed manually by the repository maintainer.
- Vercel automatically builds Preview or Production deployments depending on the connected GitHub repository, branch configuration, and configured project environment variables (`VITE_ENABLE_VOUCHER_CLAIM`, server-side secrets, `QUEST_CONTRACT_ID`).
- A Git push alone does not confirm a working deployment; always verify the live deployment URL, environment variable parity, and read-only contract state afterward.

---

## Visual Walkthrough

Outdated July 2026 screenshot galleries have been temporarily removed from the README files because the UI changed significantly across Phases 7A–8.2 (such as `Quest #id` badges, `Campus Tokens` units, `Demo`/`You` leaderboard disclosures, Reward Store affordability checks, updated balance-badge wording, and split tab-specific Admin panels).

Updated screenshots and a refreshed visual walkthrough will be added after the next UI and Testnet review.
