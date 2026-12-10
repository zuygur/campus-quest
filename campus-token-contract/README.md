# Campus Token Contract (`campus-token-contract`)

Soroban smart contract written in Rust (`soroban-sdk = "26.1.1"`) implementing **Campus Tokens** for the Campus Quest platform.

See the [Root Project README](../README.md) for overall system architecture, frontend/API integration, Testnet status, and future roadmap.

---

## Current Deployment Mismatch (`Important`)

- **Local source (`Implemented locally`):** Requires atomic constructor initialization (`__constructor(admin)`), restricts `mint()` to a single admin-configured `Minter` contract address, extends Instance and Persistent TTLs cleanly, and emits versioned `cqt_v1` events.
- **Deployed legacy Testnet `TOKEN_ID` (`CCEF...SKKP` — `Read-only Testnet verified`):** Read-only `getLedgerEntries` inspection verified that the live contract instance has empty storage (`[]` — no `Admin`, no `Minter`), runs legacy bytecode (`wasmHash: f374...89b6`), and **lacks an on-chain `upgrade` method**.
- **WASM build status:** Local compiled `.wasm` artifacts on disk (`2026-11-30`) predate current `src/lib.rs` (`2026-12-04`) and **`contractspecv0` inspection confirms they lack `cqt_v1` events**. Fresh WASMs must be rebuilt and deployed to a **new contract ID** rather than upgraded in place.

---

## Contract Responsibilities & Interface

Implemented in [contracts/hello-world/src/lib.rs](contracts/hello-world/src/lib.rs):

- **Atomic Constructor (`__constructor(env, admin)`):** Requires `admin.require_auth()` at deploy time, stores `DataKey::Admin` in Instance storage, extends Instance TTL, and publishes `AdminSetEvent`.
- **Admin & Single-Minter Controls:**
  - `set_admin(new_admin)` — requires current `Admin` authorization; single-step immediate overwrite (critical operation: transferring to an inaccessible address permanently removes admin control).
  - `set_minter(new_minter)` — admin-only; sets/replaces the **single** authorized `Minter` address (does not support multiple minters simultaneously).
  - `clear_minter()` — admin-only; deletes `DataKey::Minter` so `mint()` fails closed (`"minter not set"`).
- **Token Operations:**
  - `mint(to, amount)` — requires `Minter` authorization and `amount > 0`; credits `DataKey::Balance(to)` in Persistent storage. (The Admin wallet itself cannot call `mint` directly once `Minter` is set to the Quest contract.)
  - `transfer(from, to, amount)` — requires `from.require_auth()`, `amount > 0`, and sufficient balance (`from == to` bumps TTLs cleanly).
  - `burn(from, amount)` — requires `from.require_auth()`, `amount > 0`, and sufficient balance; invoked cross-contract by `quest-reward-contract` during `redeem_reward`.
  - `balance(address) -> i128` — read-only balance query returning `0` if absent without extending TTL.

---

## Storage, TTL Strategy & Events

- **Instance Storage (`DataKey::Admin`, `DataKey::Minter`):** Extended on state-changing writes using a 7-day threshold (`7 * 17,280` ledgers) and 30-day extension (`30 * 17,280` ledgers), clamped to `env.storage().max_ttl()`.
- **Persistent Storage (`DataKey::Balance(Address)`):** Extended on balance updates using a 30-day threshold (`30 * 17,280` ledgers) and 90-day extension (`90 * 17,280` ledgers), clamped to `max_ttl()`.
- **Versioned Events (`cqt_v1`):** `admin_set`, `mintr_set`, `mintr_clr`, `mint`, `transfer`, and `burn` are published only after storage writes succeed.

---

## Testing & Deployment Prerequisites

Run contract formatting and local Soroban `Env` unit tests inside `campus-token-contract/`:

```bash
cargo fmt --check
cargo test
```

Previously observed local results (historical prior runs — not re-executed during documentation review):
- **`cargo test`:** **39 passed, 0 failed, 0 ignored** (covering constructor/admin/minter authorization, single-minter replacement/clearing, mint/transfer/burn accounting, TTL clamping/auto-restore, and `cqt_v1` event emission).
- **`cargo fmt --check`:** **Exited `1`** due to pre-existing formatting differences in `contracts/hello-world/src/lib.rs` and `src/test.rs`.

### Before Any Future Testnet Deployment
1. Resolve `cargo fmt --check` formatting diffs (recommended release hygiene) and confirm `cargo test` passes.
2. Rebuild fresh WASM bytecode from `contracts/hello-world/` via `stellar contract build` (`stellar 27.0.0`, `wasm32v1-none`), verify `contractspecv0` includes `cqt_v1` events, and record its SHA-256 hash.
3. Deploy to a **new** Testnet `TOKEN_ID` with `--admin <ADMIN_ADDRESS>` (signed by `<ADMIN_ADDRESS>`), verify `DataKey::Admin` via read-only `getLedgerEntries`, then deploy `NEW_QUEST_ID` and authorize it via `set_minter(NEW_QUEST_ID)`.
