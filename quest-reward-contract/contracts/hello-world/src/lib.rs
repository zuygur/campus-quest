#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, vec, xdr::ToXdr, Address,
    Bytes, BytesN, Env, IntoVal, String, Vec,
};

const CLAIM_VOUCHER_DOMAIN: &[u8] = b"CQ_CLAIM_V1";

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
pub struct Quest {
    pub id: u64,
    pub title: String,
    pub reward_amount: i128,
}

#[derive(Clone)]
#[contracttype]
pub struct Reward {
    pub id: u64,
    pub title: String,
    pub cost: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ContractError {
    NotInitialized = 1,
    VerifierNotConfigured = 2,
    VoucherExpired = 3,
    InvalidVoucherSignature = 4,
    QuestAlreadyCompleted = 5,
    QuestNotFound = 6,
    InvalidQuest = 7,
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Admin,
    TokenContract,
    VerifierKey,
    Quest(u64),
    Reward(u64),
    Completed(u64, Address),
    QuestIds,
    RewardIds,
}

#[contractevent(topics = ["cq_v1", "ver_set"])]
pub struct VerifierKeySetEvent {
    pub verifier_key: BytesN<32>,
}

#[contractevent(topics = ["cq_v1", "ver_clr"])]
pub struct VerifierKeyClearedEvent {
    pub version: u32,
}

#[contractevent(topics = ["cq_v1", "quest_new"])]
pub struct QuestCreatedEvent {
    #[topic]
    pub quest_id: u64,
    pub title: String,
    pub reward_amount: i128,
}

#[contractevent(topics = ["cq_v1", "quest_ok"])]
pub struct QuestCompletedEvent {
    #[topic]
    pub quest_id: u64,
    #[topic]
    pub student: Address,
    pub reward_amount: i128,
}

#[contractevent(topics = ["cq_v1", "rew_new"])]
pub struct RewardCreatedEvent {
    #[topic]
    pub reward_id: u64,
    pub title: String,
    pub cost: i128,
}

#[contractevent(topics = ["cq_v1", "rew_edit"])]
pub struct RewardEditedEvent {
    #[topic]
    pub reward_id: u64,
    pub title: String,
    pub cost: i128,
}

#[contractevent(topics = ["cq_v1", "rew_red"])]
pub struct RewardRedeemedEvent {
    #[topic]
    pub reward_id: u64,
    #[topic]
    pub student: Address,
    pub cost: i128,
}

#[contract]
pub struct Contract;

#[contractimpl]
impl Contract {
    /// Runs atomically at deployment. Requiring the admin's authorization
    /// prevents a deployer from installing an admin that did not consent.
    pub fn __constructor(env: Env, admin: Address, token_contract: Address) {
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::TokenContract, &token_contract);
        extend_instance_ttl(&env);
    }

    /// Admin-only. Sets or rotates the Ed25519 public key used to verify claim vouchers.
    pub fn set_verifier_key(env: Env, new_key: BytesN<32>) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        if new_key == BytesN::from_array(&env, &[0u8; 32]) {
            panic!("invalid verifier key");
        }

        env.storage()
            .instance()
            .set(&DataKey::VerifierKey, &new_key);
        extend_instance_ttl(&env);

        VerifierKeySetEvent {
            verifier_key: new_key,
        }
        .publish(&env);
    }

    /// Admin-only. Clears the verifier key so quest completions fail closed until rotated.
    pub fn clear_verifier_key(env: Env) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        env.storage().instance().remove(&DataKey::VerifierKey);
        extend_instance_ttl(&env);

        VerifierKeyClearedEvent { version: 1 }.publish(&env);
    }

    pub fn create_quest(env: Env, quest_id: u64, title: String, reward_amount: i128) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        if title.is_empty() {
            panic!("title cannot be empty");
        }

        if reward_amount <= 0 {
            panic!("reward amount must be positive");
        }

        let quest_key = DataKey::Quest(quest_id);
        if env.storage().persistent().has(&quest_key) {
            panic!("quest already exists");
        }

        let quest = Quest {
            id: quest_id,
            title: title.clone(),
            reward_amount,
        };
        env.storage().persistent().set(&quest_key, &quest);
        extend_persistent_ttl(&env, &quest_key);

        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::QuestIds)
            .unwrap_or(vec![&env]);

        let mut exists = false;

        for id in ids.iter() {
            if id == quest_id {
                exists = true;
                break;
            }
        }

        if !exists {
            ids.push_back(quest_id);
            env.storage().persistent().set(&DataKey::QuestIds, &ids);
        }
        extend_persistent_ttl(&env, &DataKey::QuestIds);
        extend_instance_ttl(&env);

        QuestCreatedEvent {
            quest_id,
            title,
            reward_amount,
        }
        .publish(&env);
    }

    pub fn complete_quest(
        env: Env,
        quest_id: u64,
        student: Address,
        expires_at: u64,
        signature: BytesN<64>,
    ) -> Result<(), ContractError> {
        student.require_auth();

        let completed_key = DataKey::Completed(quest_id, student.clone());
        if env.storage().persistent().has(&completed_key) {
            return Err(ContractError::QuestAlreadyCompleted);
        }

        let verifier_key: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::VerifierKey)
            .ok_or(ContractError::VerifierNotConfigured)?;

        if env.ledger().timestamp() > expires_at {
            return Err(ContractError::VoucherExpired);
        }

        if signature == BytesN::from_array(&env, &[0u8; 64]) {
            return Err(ContractError::InvalidVoucherSignature);
        }

        let payload = build_claim_voucher_payload(&env, quest_id, &student, expires_at);
        // Host traps and rolls back the invocation if the Ed25519 signature is invalid.
        env.crypto()
            .ed25519_verify(&verifier_key, &payload, &signature);

        let quest_key = DataKey::Quest(quest_id);
        let quest: Quest = env
            .storage()
            .persistent()
            .get(&quest_key)
            .ok_or(ContractError::QuestNotFound)?;

        if quest.reward_amount <= 0 {
            return Err(ContractError::InvalidQuest);
        }

        let token_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenContract)
            .ok_or(ContractError::NotInitialized)?;

        let args: Vec<soroban_sdk::Val> = vec![
            &env,
            student.clone().into_val(&env),
            quest.reward_amount.into_val(&env),
        ];

        env.invoke_contract::<()>(
            &token_contract,
            &soroban_sdk::Symbol::new(&env, "mint"),
            args,
        );

        env.storage().persistent().set(&completed_key, &true);
        extend_persistent_ttl(&env, &completed_key);
        extend_persistent_ttl(&env, &quest_key);
        if env.storage().persistent().has(&DataKey::QuestIds) {
            extend_persistent_ttl(&env, &DataKey::QuestIds);
        }
        extend_instance_ttl(&env);

        // Emit only after voucher verification, mint, Completed write, and TTL updates succeed.
        QuestCompletedEvent {
            quest_id,
            student,
            reward_amount: quest.reward_amount,
        }
        .publish(&env);

        Ok(())
    }

    pub fn get_quest(env: Env, quest_id: u64) -> Quest {
        env.storage()
            .persistent()
            .get(&DataKey::Quest(quest_id))
            .expect("quest not found")
    }

    pub fn has_completed(env: Env, quest_id: u64, student: Address) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Completed(quest_id, student))
    }

    pub fn create_reward(env: Env, reward_id: u64, title: String, cost: i128) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        if title.is_empty() {
            panic!("title cannot be empty");
        }

        if cost <= 0 {
            panic!("cost must be positive");
        }

        let reward_key = DataKey::Reward(reward_id);
        if env.storage().persistent().has(&reward_key) {
            panic!("reward already exists");
        }

        let reward = Reward {
            id: reward_id,
            title: title.clone(),
            cost,
        };

        env.storage().persistent().set(&reward_key, &reward);
        extend_persistent_ttl(&env, &reward_key);

        let mut ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::RewardIds)
            .unwrap_or(vec![&env]);

        let mut exists = false;

        for id in ids.iter() {
            if id == reward_id {
                exists = true;
                break;
            }
        }

        if !exists {
            ids.push_back(reward_id);
            env.storage().persistent().set(&DataKey::RewardIds, &ids);
        }
        extend_persistent_ttl(&env, &DataKey::RewardIds);
        extend_instance_ttl(&env);

        RewardCreatedEvent {
            reward_id,
            title,
            cost,
        }
        .publish(&env);
    }

    pub fn edit_reward(env: Env, reward_id: u64, title: String, cost: i128) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        let reward_key = DataKey::Reward(reward_id);
        if !env.storage().persistent().has(&reward_key) {
            panic!("reward not found");
        }

        if title.is_empty() {
            panic!("title cannot be empty");
        }

        if cost <= 0 {
            panic!("cost must be positive");
        }

        let reward = Reward {
            id: reward_id,
            title: title.clone(),
            cost,
        };
        env.storage().persistent().set(&reward_key, &reward);
        extend_persistent_ttl(&env, &reward_key);
        if env.storage().persistent().has(&DataKey::RewardIds) {
            extend_persistent_ttl(&env, &DataKey::RewardIds);
        }
        extend_instance_ttl(&env);

        RewardEditedEvent {
            reward_id,
            title,
            cost,
        }
        .publish(&env);
    }

    pub fn get_reward(env: Env, reward_id: u64) -> Reward {
        env.storage()
            .persistent()
            .get(&DataKey::Reward(reward_id))
            .expect("reward not found")
    }

    pub fn redeem_reward(env: Env, reward_id: u64, student: Address) {
        student.require_auth();

        let reward_key = DataKey::Reward(reward_id);
        let reward: Reward = env
            .storage()
            .persistent()
            .get(&reward_key)
            .expect("reward not found");

        if reward.cost <= 0 {
            panic!("cost must be positive");
        }

        let token_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::TokenContract)
            .expect("not initialized");

        let args: Vec<soroban_sdk::Val> = vec![
            &env,
            student.clone().into_val(&env),
            reward.cost.into_val(&env),
        ];

        env.invoke_contract::<()>(
            &token_contract,
            &soroban_sdk::Symbol::new(&env, "burn"),
            args,
        );

        extend_persistent_ttl(&env, &reward_key);
        if env.storage().persistent().has(&DataKey::RewardIds) {
            extend_persistent_ttl(&env, &DataKey::RewardIds);
        }
        extend_instance_ttl(&env);

        // Emit only after burn and TTL updates succeed.
        RewardRedeemedEvent {
            reward_id,
            student,
            cost: reward.cost,
        }
        .publish(&env);
    }

    pub fn get_all_quests(env: Env) -> Vec<Quest> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::QuestIds)
            .unwrap_or(vec![&env]);

        let mut quests: Vec<Quest> = vec![&env];

        for id in ids.iter() {
            if let Some(quest) = env.storage().persistent().get(&DataKey::Quest(id)) {
                quests.push_back(quest);
            }
        }

        quests
    }

    pub fn get_all_rewards(env: Env) -> Vec<Reward> {
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&DataKey::RewardIds)
            .unwrap_or(vec![&env]);

        let mut rewards: Vec<Reward> = vec![&env];

        for id in ids.iter() {
            if let Some(reward) = env.storage().persistent().get(&DataKey::Reward(id)) {
                rewards.push_back(reward);
            }
        }

        rewards
    }
}

pub fn build_claim_voucher_payload(
    env: &Env,
    quest_id: u64,
    student: &Address,
    expires_at: u64,
) -> Bytes {
    let fields: Vec<soroban_sdk::Val> = vec![
        env,
        Bytes::from_slice(env, CLAIM_VOUCHER_DOMAIN).into_val(env),
        env.ledger().network_id().into_val(env),
        env.current_contract_address().into_val(env),
        quest_id.into_val(env),
        student.clone().into_val(env),
        expires_at.into_val(env),
    ];
    fields.to_xdr(env)
}

mod test;
