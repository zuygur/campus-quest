#![no_std]
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, Address, Env};

const LEDGERS_PER_DAY: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * LEDGERS_PER_DAY;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * LEDGERS_PER_DAY;
const PERSISTENT_TTL_THRESHOLD: u32 = 30 * LEDGERS_PER_DAY;
const PERSISTENT_TTL_EXTEND_TO: u32 = 90 * LEDGERS_PER_DAY;

fn clamped_ttl(env: &Env, threshold: u32, extend_to: u32) -> (u32, u32) {
    let max_ttl = env.storage().max_ttl();
    let capped_extend_to = extend_to.min(max_ttl);
    let capped_threshold = threshold.min(capped_extend_to);
    (capped_threshold, capped_extend_to)
}

fn extend_instance_ttl(env: &Env) {
    let (threshold, extend_to) = clamped_ttl(env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
    env.storage().instance().extend_ttl(threshold, extend_to);
}

fn extend_persistent_ttl(env: &Env, key: &DataKey) {
    let (threshold, extend_to) =
        clamped_ttl(env, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
    env.storage()
        .persistent()
        .extend_ttl(key, threshold, extend_to);
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Admin,
    Minter,
    Balance(Address),
}

#[contractevent(topics = ["cqt_v1", "admin_set"])]
pub struct AdminSetEvent {
    #[topic]
    pub admin: Address,
}

#[contractevent(topics = ["cqt_v1", "mintr_set"])]
pub struct MinterSetEvent {
    #[topic]
    pub minter: Address,
}

#[contractevent(topics = ["cqt_v1", "mintr_clr"])]
pub struct MinterClearedEvent {
    pub version: u32,
}

#[contractevent(topics = ["cqt_v1", "mint"])]
pub struct TokenMintedEvent {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["cqt_v1", "transfer"])]
pub struct TokenTransferredEvent {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["cqt_v1", "burn"])]
pub struct TokenBurnedEvent {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contract]
pub struct Contract;

#[contractimpl]
impl Contract {
    /// Runs atomically at deployment. Requiring the admin's authorization
    /// prevents a deployer from installing an admin that did not consent.
    pub fn __constructor(env: Env, admin: Address) {
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        extend_instance_ttl(&env);
        AdminSetEvent { admin }.publish(&env);
    }

    pub fn set_admin(env: Env, new_admin: Address) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &new_admin);
        extend_instance_ttl(&env);
        AdminSetEvent { admin: new_admin }.publish(&env);
    }

    /// Admin-only. Grants or replaces the single address allowed to mint.
    pub fn set_minter(env: Env, new_minter: Address) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        env.storage()
            .instance()
            .set(&DataKey::Minter, &new_minter);
        extend_instance_ttl(&env);
        MinterSetEvent { minter: new_minter }.publish(&env);
    }

    /// Admin-only. Revokes minting rights. `mint` fails closed afterwards.
    pub fn clear_minter(env: Env) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        env.storage().instance().remove(&DataKey::Minter);
        extend_instance_ttl(&env);
        MinterClearedEvent { version: 1 }.publish(&env);
    }

    pub fn mint(env: Env, to: Address, amount: i128) {
        let minter: Address = env
            .storage()
            .instance()
            .get(&DataKey::Minter)
            .expect("minter not set");
        minter.require_auth();

        if amount <= 0 {
            panic!("amount must be positive");
        }

        let key = DataKey::Balance(to.clone());

        let current: i128 = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or(0);

        env.storage()
            .persistent()
            .set(&key, &(current + amount));
        extend_persistent_ttl(&env, &key);
        extend_instance_ttl(&env);
        TokenMintedEvent { to, amount }.publish(&env);
    }

    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();

        if amount <= 0 {
            panic!("amount must be positive");
        }

        let from_key = DataKey::Balance(from.clone());
        let from_balance: i128 = env.storage().persistent().get(&from_key).unwrap_or(0);

        if from_balance < amount {
            panic!("insufficient balance");
        }

        if from == to {
            extend_persistent_ttl(&env, &from_key);
            extend_instance_ttl(&env);
            return;
        }

        env.storage()
            .persistent()
            .set(&from_key, &(from_balance - amount));
        extend_persistent_ttl(&env, &from_key);

        let to_key = DataKey::Balance(to.clone());
        let to_balance: i128 = env.storage().persistent().get(&to_key).unwrap_or(0);
        env.storage().persistent().set(&to_key, &(to_balance + amount));
        extend_persistent_ttl(&env, &to_key);
        extend_instance_ttl(&env);
        TokenTransferredEvent { from, to, amount }.publish(&env);
    }

    pub fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();

        if amount <= 0 {
            panic!("amount must be positive");
        }

        let key = DataKey::Balance(from.clone());
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);

        if current < amount {
            panic!("insufficient balance");
        }

        env.storage().persistent().set(&key, &(current - amount));
        extend_persistent_ttl(&env, &key);
        extend_instance_ttl(&env);
        TokenBurnedEvent { from, amount }.publish(&env);
    }

    pub fn balance(env: Env, address: Address) -> i128 {
        let key = DataKey::Balance(address);
        env.storage().persistent().get(&key).unwrap_or(0)
    }
}

mod test;
