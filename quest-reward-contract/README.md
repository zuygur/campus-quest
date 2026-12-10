# Quest & Reward Contract (`quest-reward-contract`)

Soroban smart contract written in Rust (`soroban-sdk = "26.1.1"`) managing campus quests, reward definitions, Ed25519 voucher verification (`CQ_CLAIM_V1`), replay protection, and cross-contract Campus Token minting/burning.

See the [Root Project README](../README.md) for overall system architecture, frontend/API integration, Testnet status, and future roadmap.

---

## Current Deployment Mismatch & Legacy Limitations (`Important`)

- **Local source (`Implemented locally`):** Requires a four-argument `complete_quest(quest_id, student, expires_at, signature)` invocation verified against an on-chain Ed25519 `VerifierKey`, emits `cq_v1` events, and stores `Admin` and `TokenContract` in an atomic `__constructor`.
- **Deployed legacy Testnet `QUEST_ID` (`CDQA...AVXY` — `Read-only Testnet verified`):** Read-only `getLedgerEntries` inspection verified that the live contract exposes only the two-argument self-claim `complete_quest(quest_id, student)` ABI, has no `VerifierKey`, lacks an on-chain `upgrade` method, and currently holds archived `QuestIds` / `RewardIds` persistent entries (`liveUntilLedgerSeq: 0`).
- **WASM build status:** Local `.wasm` artifacts on disk (`2026-11-30`) predate `src/lib.rs` (`2026-12-04`) and **`contractspecv0` confirms they still export the 2-arg `complete_quest` and `events: []`**. Rebuilding and deploying to a **new contract ID** is required.

---

## Contract Responsibilities & Interface

Implemented in [contracts/hello-world/src/lib.rs](contracts/hello-world/src/lib.rs):

- **Atomic Constructor (`__constructor(env, admin, token_contract)`):** Requires `admin.require_auth()` at deployment, sets immutable `DataKey::Admin` and `DataKey::TokenContract` in Instance storage, and extends Instance TTL. *(Note: `set_admin` and post-deploy `set_token_contract` are not implemented.)*
- **Admin Verifier Key Controls:**
  - `set_verifier_key(new_key: BytesN<32>)` — admin-only; rejects `[0u8; 32]`, stores `DataKey::VerifierKey`, extends TTL, emits `VerifierKeySetEvent`.
  - `clear_verifier_key()` — admin-only fail-closed kill switch; removes `VerifierKey` so voucher claims return `ContractError::VerifierNotConfigured (#2)`.
- **Quest & Reward Management:**
  - `create_quest(quest_id, title, reward_amount)` — admin-only; checks non-empty title, positive reward, and unique `quest_id`. *(Note: `edit_quest` and quest deletion are not implemented.)*
  - `create_reward(reward_id, title, cost)` and `edit_reward(reward_id, title, cost)` — admin-only; checks non-empty title and positive cost.
  - `get_quest`, `get_all_quests`, `get_reward`, `get_all_rewards`, `has_completed` — read-only queries without bumping TTL.
- **Voucher-Verified Quest Completion (`complete_quest`):**
  1. Verifies `student.require_auth()`.
  2. Rejects duplicate claims via Persistent `DataKey::Completed(quest_id, student)` (`ContractError::QuestAlreadyCompleted = 5`).
  3. Requires configured `DataKey::VerifierKey` (`ContractError::VerifierNotConfigured = 2`).
  4. Enforces `env.ledger().timestamp() <= expires_at` (`ContractError::VoucherExpired = 3`).
  5. Rejects all-zero 64-byte signatures (`ContractError::InvalidVoucherSignature = 4`), constructs canonical XDR bytes via `build_claim_voucher_payload`:
     ```text
     ScVal::Vec([
       Bytes("CQ_CLAIM_V1"),
       BytesN<32>(env.ledger().network_id()),
       Address(env.current_contract_address()),
       u64(quest_id),
       Address(student),
       u64(expires_at),
     ])
     ```
     and calls `env.crypto().ed25519_verify(&verifier_key, &payload, &signature)` (trapping atomically on signature, network, contract, quest, or student mismatch).
  6. Validates `Quest` (`#6 QuestNotFound`) and positive reward (`#7 InvalidQuest`), invokes `token_contract.mint(student, quest.reward_amount)`, records `Completed(quest_id, student)`, extends TTLs, and publishes `QuestCompletedEvent`.
- **Reward Redemption (`redeem_reward(reward_id, student)`):** Verifies `student.require_auth()`, validates positive cost, calls `token_contract.burn(student, reward.cost)` cross-contract, extends TTLs, and publishes `RewardRedeemedEvent`.

---

## Storage, TTL Strategy & Events

- **Instance Storage (`Admin`, `TokenContract`, `VerifierKey`):** 7-day threshold / 30-day extension (`17,280` ledgers/day), clamped to `env.storage().max_ttl()`.
- **Persistent Storage (`Quest(u64)`, `Reward(u64)`, `Completed(u64, Address)`, `QuestIds`, `RewardIds`):** 30-day threshold / 90-day extension, clamped to `max_ttl()`.
- **Versioned Events (`cq_v1`):** `ver_set`, `ver_clr`, `quest_new`, `quest_ok`, `rew_new`, `rew_edit`, `rew_red` publish strictly after state mutations and cross-contract calls succeed (`0` events on failure).

---

## Testing & Deployment Prerequisites

Run formatting and local unit/cross-contract integration tests inside `quest-reward-contract/`:

```bash
cargo fmt --check
cargo test
```

Previously observed local results (historical prior runs — not re-executed during documentation review):
- **`cargo test`:** **59 passed, 0 failed, 0 ignored** (including real `campus-token-contract` cross-contract mint/burn/rollback tests, `ContractError` `#1`–`#7` negative cases, TTL restoration tests, and byte-exact canonical `CQ_CLAIM_V1` XDR parity tests matching `@stellar/stellar-sdk`).
- **`cargo fmt --check`:** **Exited `0`**.

### Before Any Future Testnet Deployment
1. Rebuild fresh WASM bytecode from `contracts/hello-world/` via `stellar contract build` (`stellar 27.0.0`, `wasm32v1-none`), verify `contractspecv0` exports 4-arg `complete_quest`, `set_verifier_key`, `clear_verifier_key`, and `cq_v1` events, and record its SHA-256 hash.
2. Deploy `NEW_TOKEN_ID` first and verify its `Admin`, then deploy `NEW_QUEST_ID` passing `<ADMIN_ADDRESS>` and `<NEW_TOKEN_ID>` to `__constructor` (signed by `<ADMIN_ADDRESS>`).
3. Authorize `NEW_QUEST_ID` via `set_minter(NEW_QUEST_ID)` on `NEW_TOKEN_ID`, register the `VERIFIER_SECRET` public key via `set_verifier_key(...)` on `NEW_QUEST_ID`, seed quests/rewards, and update frontend/Vercel contract IDs together before enabling `VITE_ENABLE_VOUCHER_CLAIM=true`.
