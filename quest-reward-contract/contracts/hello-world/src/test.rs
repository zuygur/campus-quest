#![cfg(test)]

use super::*;
use campus_token::{Contract as TokenContract, ContractClient as TokenContractClient};
use soroban_sdk::testutils::{
    storage::{Instance as _, Persistent as _},
    Address as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
};
use soroban_sdk::{symbol_short, Map, Symbol, Val};

#[contract]
pub struct MockToken;

#[contractimpl]
impl MockToken {
    pub fn mint(env: Env, to: Address, amount: i128) {
        let key = (to, "balance");
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        env.storage().persistent().set(&key, &(current + amount));
    }

    pub fn burn(env: Env, from: Address, amount: i128) {
        let key = (from, "balance");
        let current: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        if current < amount {
            panic!("insufficient balance");
        }
        env.storage().persistent().set(&key, &(current - amount));
    }
}

/// Test-only contract used to prove a non-minter contract cannot mint.
#[contract]
pub struct RogueMinter;

#[contractimpl]
impl RogueMinter {
    pub fn mint_via_token(env: Env, token: Address, to: Address, amount: i128) {
        let args: Vec<soroban_sdk::Val> = vec![&env, to.into_val(&env), amount.into_val(&env)];
        env.invoke_contract::<()>(&token, &soroban_sdk::Symbol::new(&env, "mint"), args);
    }
}

const TEST_VERIFIER_PK1_HEX: &str =
    "8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c";
const TEST_VERIFIER_PK2_HEX: &str =
    "8139770ea87d175f56a35466c34c7ecccb8d8a91b4ee37a25df60f5b8fc9b394";
const DEFAULT_VOUCHER_EXPIRES_AT: u64 = 1000;
const DEFAULT_SIG_Q1_HEX: &str =
    "7877d8f3f6b9e47968efbef387d760ae1415e0e2f33021524af11028e7c809326f927ee4b4677f0dd29c14798b8c715eac85dbcd4a00c69e62385e28fcc55b08";
const DEFAULT_SIG_Q2_HEX: &str =
    "1bc07b207f78e7d5758f301d6eaa66ddc5d70960e2b991e1b1007708c053718b4cc88cfd47b798830176ee13b78a5c9b311a66351370ca030732ce137ce4fc01";
const DEFAULT_SIG_Q99_HEX: &str =
    "d059b8d7826770071ec3daad2f37762716b7649923af26b27b4f581de7e5aae3855f0e3a48838ef70c1e7c74c80c693c0e4e9cc1d9d7971d6ac21c301f061007";

fn decode_hex_array<const N: usize>(hex: &str) -> [u8; N] {
    let raw = hex.as_bytes();
    assert_eq!(raw.len(), N * 2, "unexpected hex length");
    let nibble = |b: u8| -> u8 {
        match b {
            b'0'..=b'9' => b - b'0',
            b'a'..=b'f' => b - b'a' + 10,
            b'A'..=b'F' => b - b'A' + 10,
            _ => panic!("invalid hex char"),
        }
    };
    let mut out = [0u8; N];
    let mut i = 0;
    while i < N {
        out[i] = (nibble(raw[i * 2]) << 4) | nibble(raw[i * 2 + 1]);
        i += 1;
    }
    out
}

fn bytes_n_from_hex<const N: usize>(env: &Env, hex: &str) -> BytesN<N> {
    BytesN::from_array(env, &decode_hex_array::<N>(hex))
}

fn configure_test_verifier(env: &Env, client: &ContractClient<'_>) {
    client.set_verifier_key(&bytes_n_from_hex::<32>(env, TEST_VERIFIER_PK1_HEX));
}

/// Test env that does not write `test_snapshots/*.json` files on drop.
/// The three original tests keep `Env::default()` so their snapshots are
/// intentionally captured; all newer tests use this env.
fn test_env() -> Env {
    let mut env = Env::default();
    env.set_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env
}

/// Registers the quest contract through its constructor (which requires admin
/// auth), then returns to enforcing mode so unauthorized tests are meaningful.
fn setup(env: &Env) -> (ContractClient<'_>, Address, Address, Address) {
    env.mock_all_auths();

    let admin = Address::generate(env);
    let token_id = env.register(MockToken, ());
    let contract_id = env.register(Contract, (admin.clone(), token_id.clone()));
    let client = ContractClient::new(env, &contract_id);

    env.mock_auths(&[]);
    (client, admin, contract_id, token_id)
}

/// Read the MockToken balance without changing the mock's entry points.
fn token_balance(env: &Env, token_id: &Address, address: &Address) -> i128 {
    env.as_contract(token_id, || {
        let key = (address.clone(), "balance");
        let balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        balance
    })
}

/// Registers the REAL campus-token contract and the quest contract, wires the
/// quest contract as the token's minter, then returns to enforcing mode.
fn integration_setup(
    env: &Env,
) -> (
    ContractClient<'_>,
    TokenContractClient<'_>,
    Address,
    Address,
    Address,
) {
    env.mock_all_auths();

    let admin = Address::generate(env);
    let token_id = env.register(TokenContract, (admin.clone(),));
    let quest_id = env.register(Contract, (admin.clone(), token_id.clone()));

    let quest = ContractClient::new(env, &quest_id);
    let token = TokenContractClient::new(env, &token_id);
    token.set_minter(&quest_id);

    env.mock_auths(&[]);
    (quest, token, admin, quest_id, token_id)
}

// ---------------------------------------------------------------------------
// Original tests (kept, with stronger assertions)
// ---------------------------------------------------------------------------

#[test]
fn test_create_and_complete_quest() {
    let env = Env::default();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    env.mock_all_auths();

    let student = Address::generate(&env);

    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Attend Workshop"), &50i128);

    let quest = client.get_quest(&1u64);
    assert_eq!(quest.id, 1);
    assert_eq!(quest.reward_amount, 50);
    assert_eq!(quest.title, String::from_str(&env, "Attend Workshop"));

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    assert!(client.has_completed(&1u64, &student));
    assert_eq!(token_balance(&env, &token_id, &student), 50);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn test_cannot_complete_quest_twice() {
    let env = Env::default();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let student = Address::generate(&env);
    configure_test_verifier(&env, &client);

    client.create_quest(&2u64, &String::from_str(&env, "Join Club"), &30i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q2_HEX);
    client.complete_quest(&2u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    client.complete_quest(&2u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
}

#[test]
fn test_create_and_get_reward() {
    let env = Env::default();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_reward(&1u64, &String::from_str(&env, "Free Coffee"), &20i128);

    let reward = client.get_reward(&1u64);
    assert_eq!(reward.id, 1);
    assert_eq!(reward.cost, 20);
    assert_eq!(reward.title, String::from_str(&env, "Free Coffee"));
}

// ---------------------------------------------------------------------------
// Constructor (initialization authorization)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_constructor_requires_admin_auth() {
    let env = test_env();
    let admin = Address::generate(&env);
    let token_id = env.register(MockToken, ());

    // No authorization entries: the constructor's admin.require_auth() must fail.
    env.register(Contract, (admin, token_id));
}

// ---------------------------------------------------------------------------
// Authorization: create / edit (admin only)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_create_quest_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
}

#[test]
fn test_create_quest_with_exact_mock_auth() {
    let env = test_env();
    let (client, admin, contract_id, _token_id) = setup(&env);
    let title = String::from_str(&env, "Workshop");

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "create_quest",
            args: (1u64, title.clone(), 50i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.create_quest(&1u64, &title, &50i128);
    assert_eq!(client.get_quest(&1u64).title, title);
}

#[test]
#[should_panic]
fn test_create_reward_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);
}

#[test]
fn test_create_reward_with_exact_mock_auth() {
    let env = test_env();
    let (client, admin, contract_id, _token_id) = setup(&env);
    let title = String::from_str(&env, "Coffee");

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "create_reward",
            args: (1u64, title.clone(), 20i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.create_reward(&1u64, &title, &20i128);
    assert_eq!(client.get_reward(&1u64).cost, 20);
}

#[test]
#[should_panic]
fn test_edit_reward_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    env.mock_auths(&[]);
    client.edit_reward(&1u64, &String::from_str(&env, "Tea"), &25i128);
}

#[test]
fn test_edit_reward_with_exact_mock_auth() {
    let env = test_env();
    let (client, admin, contract_id, _token_id) = setup(&env);
    let old_title = String::from_str(&env, "Coffee");
    let new_title = String::from_str(&env, "Tea");

    env.mock_all_auths();
    client.create_reward(&1u64, &old_title, &20i128);

    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "edit_reward",
            args: (1u64, new_title.clone(), 25i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.edit_reward(&1u64, &new_title, &25i128);

    let reward = client.get_reward(&1u64);
    assert_eq!(reward.title, new_title);
    assert_eq!(reward.cost, 25);
}

// ---------------------------------------------------------------------------
// Validation: create_quest
// ---------------------------------------------------------------------------

#[test]
fn test_create_quest_empty_title_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_quest(&1u64, &String::from_str(&env, ""), &50i128);

    assert!(result.is_err(), "empty title must fail");
    assert_eq!(client.get_all_quests().len(), 0);
}

#[test]
fn test_create_quest_zero_reward_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_quest(&1u64, &String::from_str(&env, "Workshop"), &0i128);

    assert!(result.is_err(), "zero reward must fail");
    assert_eq!(client.get_all_quests().len(), 0);
}

#[test]
fn test_create_quest_negative_reward_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_quest(&1u64, &String::from_str(&env, "Workshop"), &-50i128);

    assert!(result.is_err(), "negative reward must fail");
    assert_eq!(client.get_all_quests().len(), 0);
}

#[test]
fn test_create_quest_duplicate_id_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_quest(&1u64, &String::from_str(&env, "Original"), &50i128);
    let result = client.try_create_quest(&1u64, &String::from_str(&env, "Replacement"), &999i128);

    assert!(result.is_err(), "duplicate quest id must fail");
    let quest = client.get_quest(&1u64);
    assert_eq!(quest.title, String::from_str(&env, "Original"));
    assert_eq!(quest.reward_amount, 50);
    assert_eq!(client.get_all_quests().len(), 1);
}

// ---------------------------------------------------------------------------
// Validation: create_reward
// ---------------------------------------------------------------------------

#[test]
fn test_create_reward_empty_title_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_reward(&1u64, &String::from_str(&env, ""), &20i128);

    assert!(result.is_err(), "empty title must fail");
    assert_eq!(client.get_all_rewards().len(), 0);
}

#[test]
fn test_create_reward_zero_cost_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_reward(&1u64, &String::from_str(&env, "Coffee"), &0i128);

    assert!(result.is_err(), "zero cost must fail");
    assert_eq!(client.get_all_rewards().len(), 0);
}

#[test]
fn test_create_reward_negative_cost_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let result = client.try_create_reward(&1u64, &String::from_str(&env, "Coffee"), &-20i128);

    assert!(result.is_err(), "negative cost must fail");
    assert_eq!(client.get_all_rewards().len(), 0);
}

#[test]
fn test_create_reward_duplicate_id_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);
    let result = client.try_create_reward(&1u64, &String::from_str(&env, "Tea"), &999i128);

    assert!(result.is_err(), "duplicate reward id must fail");
    let reward = client.get_reward(&1u64);
    assert_eq!(reward.title, String::from_str(&env, "Coffee"));
    assert_eq!(reward.cost, 20);
    assert_eq!(client.get_all_rewards().len(), 1);
}

// ---------------------------------------------------------------------------
// Validation: edit_reward
// ---------------------------------------------------------------------------

#[test]
fn test_edit_reward_empty_title_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    let result = client.try_edit_reward(&1u64, &String::from_str(&env, ""), &25i128);

    assert!(result.is_err(), "empty title must fail");
    assert_eq!(client.get_reward(&1u64).cost, 20);
}

#[test]
fn test_edit_reward_zero_cost_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    let result = client.try_edit_reward(&1u64, &String::from_str(&env, "Tea"), &0i128);

    assert!(result.is_err(), "zero cost must fail");
    assert_eq!(
        client.get_reward(&1u64).title,
        String::from_str(&env, "Coffee")
    );
}

#[test]
#[should_panic(expected = "reward not found")]
fn test_edit_reward_nonexistent_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.edit_reward(&99u64, &String::from_str(&env, "Ghost"), &10i128);
}

#[test]
fn test_edit_reward_updates_fields() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    client.edit_reward(&1u64, &String::from_str(&env, "Tea"), &25i128);

    let reward = client.get_reward(&1u64);
    assert_eq!(reward.id, 1);
    assert_eq!(reward.title, String::from_str(&env, "Tea"));
    assert_eq!(reward.cost, 25);
    assert_eq!(client.get_all_rewards().len(), 1);
}

// ---------------------------------------------------------------------------
// Quest completion (mock token unit coverage)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_complete_quest_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    env.mock_auths(&[]);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
}

#[test]
fn test_complete_quest_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    env.mock_auths(&[MockAuth {
        address: &student,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "complete_quest",
            args: (
                1u64,
                student.clone(),
                DEFAULT_VOUCHER_EXPIRES_AT,
                sig.clone(),
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    assert!(client.has_completed(&1u64, &student));
    assert_eq!(token_balance(&env, &token_id, &student), 50);
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn test_complete_nonexistent_quest_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);
    env.mock_all_auths();
    configure_test_verifier(&env, &client);

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q99_HEX);
    client.complete_quest(&99u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
}

// ---------------------------------------------------------------------------
// Reward redemption (mock token unit coverage)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_redeem_reward_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    env.mock_auths(&[]);
    client.redeem_reward(&1u64, &student);
}

#[test]
fn test_redeem_reward_burns_exact_cost() {
    let env = test_env();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    env.mock_all_auths();
    token.mint(&student, &100i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    client.redeem_reward(&1u64, &student);

    assert_eq!(token_balance(&env, &token_id, &student), 70);
}

#[test]
fn test_redeem_reward_insufficient_balance_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    env.mock_all_auths();
    token.mint(&student, &10i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    let result = client.try_redeem_reward(&1u64, &student);

    assert!(result.is_err(), "redemption above balance must fail");
    assert_eq!(token_balance(&env, &token_id, &student), 10);
}

#[test]
fn test_repeated_redemption_until_insufficient() {
    let env = test_env();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    env.mock_all_auths();
    token.mint(&student, &100i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    client.redeem_reward(&1u64, &student);
    client.redeem_reward(&1u64, &student);
    client.redeem_reward(&1u64, &student);
    assert_eq!(token_balance(&env, &token_id, &student), 10);

    let result = client.try_redeem_reward(&1u64, &student);
    assert!(
        result.is_err(),
        "redemption beyond remaining balance must fail"
    );
    assert_eq!(token_balance(&env, &token_id, &student), 10);
}

#[test]
#[should_panic(expected = "reward not found")]
fn test_redeem_nonexistent_reward_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);
    env.mock_all_auths();

    client.redeem_reward(&99u64, &student);
}

// ---------------------------------------------------------------------------
// Getters
// ---------------------------------------------------------------------------

#[test]
fn test_has_completed_false_then_true() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    let student = Address::generate(&env);

    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    assert!(!client.has_completed(&1u64, &student));

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert!(client.has_completed(&1u64, &student));
}

#[test]
fn test_get_all_quests_returns_all_in_insertion_order() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_quest(&2u64, &String::from_str(&env, "Second"), &20i128);
    client.create_quest(&1u64, &String::from_str(&env, "First"), &10i128);

    let quests = client.get_all_quests();
    assert_eq!(quests.len(), 2);
    assert_eq!(quests.get(0).unwrap().id, 2);
    assert_eq!(quests.get(1).unwrap().id, 1);
}

#[test]
fn test_get_all_rewards_returns_all_in_insertion_order() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_reward(&2u64, &String::from_str(&env, "Second"), &20i128);
    client.create_reward(&1u64, &String::from_str(&env, "First"), &10i128);

    let rewards = client.get_all_rewards();
    assert_eq!(rewards.len(), 2);
    assert_eq!(rewards.get(0).unwrap().id, 2);
    assert_eq!(rewards.get(1).unwrap().id, 1);
}

#[test]
#[should_panic(expected = "quest not found")]
fn test_get_quest_nonexistent_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

    client.get_quest(&99u64);
}

#[test]
#[should_panic(expected = "reward not found")]
fn test_get_reward_nonexistent_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

    client.get_reward(&99u64);
}

// ---------------------------------------------------------------------------
// Real cross-contract integration (actual campus-token contract)
// ---------------------------------------------------------------------------

#[test]
fn test_integration_complete_quest_mints_exact_reward() {
    let env = test_env();
    let (quest, token, _admin, quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    env.mock_auths(&[MockAuth {
        address: &student,
        invoke: &MockAuthInvoke {
            contract: &quest_id,
            fn_name: "complete_quest",
            args: (
                1u64,
                student.clone(),
                DEFAULT_VOUCHER_EXPIRES_AT,
                sig.clone(),
            )
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    assert!(quest.has_completed(&1u64, &student));
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_integration_reward_minted_exactly_once() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    let second = quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert_eq!(second, Err(Ok(ContractError::QuestAlreadyCompleted)));
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_integration_direct_mint_is_unauthorized() {
    let env = test_env();
    let (_quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let attacker = Address::generate(&env);

    let result = token.try_mint(&attacker, &1_000);
    assert!(result.is_err(), "direct mint must be unauthorized");
    assert_eq!(token.balance(&attacker), 0);
}

#[test]
fn test_integration_non_minter_contract_cannot_mint() {
    let env = test_env();
    let (_quest, token, _admin, _quest_id, token_id) = integration_setup(&env);
    let attacker = Address::generate(&env);

    let rogue_id = env.register(RogueMinter, ());
    let rogue = RogueMinterClient::new(&env, &rogue_id);

    let result = rogue.try_mint_via_token(&token_id, &attacker, &1_000);
    assert!(
        result.is_err(),
        "non-minter contract must not be able to mint"
    );
    assert_eq!(token.balance(&attacker), 0);
}

#[test]
fn test_integration_wrong_token_without_minter_rolls_back() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let bad_token_id = env.register(TokenContract, (admin.clone(),));
    let bad_quest_id = env.register(Contract, (admin.clone(), bad_token_id.clone()));
    let bad_quest = ContractClient::new(&env, &bad_quest_id);
    let bad_token = TokenContractClient::new(&env, &bad_token_id);
    let student = Address::generate(&env);

    configure_test_verifier(&env, &bad_quest);
    bad_quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    let result = bad_quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    assert!(
        result.is_err(),
        "mint from a token without a minter must fail"
    );
    assert!(!bad_quest.has_completed(&1u64, &student));
    assert_eq!(bad_token.balance(&student), 0);
}

#[test]
fn test_integration_non_contract_token_address_rolls_back() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let fake_token = Address::generate(&env);
    let fixed_quest_id = Address::from_str(
        &env,
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHK3M",
    );
    let quest_id = env.register_at(&fixed_quest_id, Contract, (admin, fake_token));
    let quest = ContractClient::new(&env, &quest_id);
    let student = Address::from_str(
        &env,
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAITA4",
    );

    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    let result = quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    assert!(
        result.is_err(),
        "invoking a non-contract token address must fail"
    );
    assert!(!quest.has_completed(&1u64, &student));
}

#[test]
fn test_integration_clear_minter_blocks_completion_and_rolls_back() {
    let env = test_env();
    let (quest, token, _admin, quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    token.clear_minter();

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    let result = quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert!(
        result.is_err(),
        "completion must fail once minter is revoked"
    );
    assert!(!quest.has_completed(&1u64, &student));
    assert_eq!(token.balance(&student), 0);

    token.set_minter(&quest_id);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_integration_redeem_burns_exact_cost() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths_allowing_non_root_auth();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    quest.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    quest.redeem_reward(&1u64, &student);
    assert_eq!(token.balance(&student), 70);
}

#[test]
fn test_integration_redeem_with_explicit_auth_tree() {
    let env = test_env();
    let (quest, token, _admin, quest_id, token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    quest.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);
    env.mock_auths(&[]);

    // The student authorizes redeem_reward, whose nested token burn the
    // student must also authorize. This models the real call tree.
    let sub_invokes = [MockAuthInvoke {
        contract: &token_id,
        fn_name: "burn",
        args: (student.clone(), 30i128).into_val(&env),
        sub_invokes: &[],
    }];
    let root = MockAuthInvoke {
        contract: &quest_id,
        fn_name: "redeem_reward",
        args: (1u64, student.clone()).into_val(&env),
        sub_invokes: &sub_invokes,
    };

    env.mock_auths(&[MockAuth {
        address: &student,
        invoke: &root,
    }]);
    quest.redeem_reward(&1u64, &student);

    assert_eq!(token.balance(&student), 70);
}

#[test]
fn test_integration_redeem_insufficient_balance_rolls_back() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths_allowing_non_root_auth();
    quest.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    let result = quest.try_redeem_reward(&1u64, &student);
    assert!(result.is_err(), "redemption without balance must fail");
    assert_eq!(token.balance(&student), 0);
}

#[test]
fn test_integration_repeated_redemption_until_insufficient() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths_allowing_non_root_auth();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    quest.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    quest.redeem_reward(&1u64, &student);
    quest.redeem_reward(&1u64, &student);
    quest.redeem_reward(&1u64, &student);
    assert_eq!(token.balance(&student), 10);

    let result = quest.try_redeem_reward(&1u64, &student);
    assert!(result.is_err(), "redemption beyond balance must fail");
    assert_eq!(token.balance(&student), 10);
}

// ---------------------------------------------------------------------------
// Phase 4: Storage & TTL Management
// ---------------------------------------------------------------------------

#[test]
fn test_write_paths_extend_ttl_and_avoid_unnecessary_bumps() {
    let env = test_env();
    let (client, _admin, contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
    });

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Quest(1)),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::QuestIds),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Reward(1)),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::RewardIds),
            PERSISTENT_TTL_EXTEND_TO
        );
    });

    // Advance by 100_000 ledgers (all entries remain above their thresholds).
    // edit_reward must NOT extend TTL unnecessarily.
    env.ledger().set_sequence_number(100_000);
    client.edit_reward(&1u64, &String::from_str(&env, "Latte"), &25i128);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().instance().get_ttl(),
            INSTANCE_TTL_EXTEND_TO - 100_000
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Reward(1)),
            PERSISTENT_TTL_EXTEND_TO - 100_000
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::RewardIds),
            PERSISTENT_TTL_EXTEND_TO - 100_000
        );
    });

    // Advance so both instance (<= 120_960) and persistent (<= 518_400) are below threshold.
    let target_seq = PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD + 1;
    env.ledger().set_sequence_number(target_seq);

    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    client.redeem_reward(&1u64, &student);

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Quest(1)),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::QuestIds),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Completed(1, student.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Reward(1)),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::RewardIds),
            PERSISTENT_TTL_EXTEND_TO
        );
    });
}

#[test]
fn test_read_calls_do_not_extend_ttl() {
    let env = test_env();
    let (client, _admin, contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    let target_seq = PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD + 50;
    env.ledger().set_sequence_number(target_seq);

    let _ = client.get_quest(&1u64);
    let _ = client.has_completed(&1u64, &student);
    let _ = client.get_reward(&1u64);
    let _ = client.get_all_quests();
    let _ = client.get_all_rewards();

    let expected_persistent = PERSISTENT_TTL_THRESHOLD - 50;
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Quest(1)),
            expected_persistent
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::QuestIds),
            expected_persistent
        );
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Completed(1, student.clone())),
            expected_persistent
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Reward(1)),
            expected_persistent
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::RewardIds),
            expected_persistent
        );
    });
}

#[test]
fn test_ttl_clamped_to_env_max_entry_ttl() {
    let env = test_env();
    env.ledger().set_max_entry_ttl(50_000);
    let (client, _admin, contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &20i128);
    client.redeem_reward(&1u64, &student);

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), 50_000);
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Quest(1)),
            50_000
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::QuestIds),
            50_000
        );
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Completed(1, student.clone())),
            50_000
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Reward(1)),
            50_000
        );
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::RewardIds),
            50_000
        );
    });
}

#[test]
#[should_panic]
fn test_missing_completed_entry_get_ttl_panics() {
    let env = test_env();
    let (_client, _admin, contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.as_contract(&contract_id, || {
        let _ = env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Completed(1, student.clone()));
    });
}

#[test]
fn test_expired_quest_and_completed_auto_restore_in_sdk26() {
    let env = test_env();
    let (client, _admin, contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &client);
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    client.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    // Advance past PERSISTENT_TTL_EXTEND_TO so instance and persistent entries expire.
    env.ledger()
        .set_sequence_number(PERSISTENT_TTL_EXTEND_TO + 1);

    // SDK 26 emulates Protocol 23+ automatic entry restoration on access,
    // resetting TTL to min_persistent_entry_ttl - 1 and metering rent bumps.
    assert_eq!(client.get_quest(&1u64).reward_amount, 50);
    let resources = env.cost_estimate().resources();
    assert!(resources.persistent_entry_rent_bumps >= 2);
    assert_eq!(resources.write_entries, 2);

    let min_persistent_ttl = env.ledger().get().min_persistent_entry_ttl;
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Quest(1)),
            min_persistent_ttl - 1
        );
    });
}

#[test]
fn test_integration_completed_quest_persists_after_archival_and_blocks_replay() {
    let env = test_env();
    let (quest, token, _admin, quest_id, token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);

    env.as_contract(&quest_id, || {
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Completed(1, student.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
    });
    env.as_contract(&token_id, || {
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&campus_token::DataKey::Balance(student.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
    });

    // Advance past live_until for all entries (instance & persistent).
    env.ledger()
        .set_sequence_number(PERSISTENT_TTL_EXTEND_TO + 1);

    // Persistent Completed entry auto-restores in SDK 26 and blocks duplicate completion.
    assert!(quest.has_completed(&1u64, &student));
    let resources = env.cost_estimate().resources();
    assert!(resources.persistent_entry_rent_bumps >= 2);

    let replay = quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert_eq!(replay, Err(Ok(ContractError::QuestAlreadyCompleted)));
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_get_all_quests_skips_missing_records_without_panicking() {
    let env = test_env();
    let (client, _admin, contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_quest(&1u64, &String::from_str(&env, "First"), &10i128);
    client.create_quest(&2u64, &String::from_str(&env, "Second"), &20i128);

    // Simulate desynchronized storage where QuestIds still references ID 1.
    env.as_contract(&contract_id, || {
        env.storage().persistent().remove(&DataKey::Quest(1));
    });

    let quests = client.get_all_quests();
    assert_eq!(quests.len(), 1);
    assert_eq!(quests.get(0).unwrap().id, 2);
}

#[test]
fn test_get_all_rewards_skips_missing_records_without_panicking() {
    let env = test_env();
    let (client, _admin, contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &10i128);
    client.create_reward(&2u64, &String::from_str(&env, "Hoodie"), &50i128);

    // Simulate desynchronized storage where RewardIds still references ID 1.
    env.as_contract(&contract_id, || {
        env.storage().persistent().remove(&DataKey::Reward(1));
    });

    let rewards = client.get_all_rewards();
    assert_eq!(rewards.len(), 1);
    assert_eq!(rewards.get(0).unwrap().id, 2);
}

// ---------------------------------------------------------------------------
// Versioned Contract Events
// ---------------------------------------------------------------------------

#[test]
fn test_quest_and_reward_events_verify_topics_and_data() {
    let env = test_env();
    let (quest, token, _admin, quest_id, token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);

    let title = String::from_str(&env, "Attend Orientation");
    quest.create_quest(&1u64, &title, &75i128);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                quest_id.clone(),
                (symbol_short!("cq_v1"), symbol_short!("quest_new"), 1u64).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [
                        (Symbol::new(&env, "reward_amount"), 75i128.into_val(&env)),
                        (symbol_short!("title"), title.clone().into_val(&env)),
                    ]
                )
                .into_val(&env),
            ),
        ]
    );

    // complete_quest must emit TokenMintedEvent (token contract) followed by QuestCompletedEvent (quest contract).
    let sig = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                token_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("mint"), &student).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(symbol_short!("amount"), 75i128.into_val(&env))]
                )
                .into_val(&env),
            ),
            (
                quest_id.clone(),
                (
                    symbol_short!("cq_v1"),
                    symbol_short!("quest_ok"),
                    1u64,
                    &student
                )
                    .into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(Symbol::new(&env, "reward_amount"), 75i128.into_val(&env))]
                )
                .into_val(&env),
            ),
        ]
    );

    let rew_title = String::from_str(&env, "Campus Mug");
    quest.create_reward(&10u64, &rew_title, &40i128);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                quest_id.clone(),
                (symbol_short!("cq_v1"), symbol_short!("rew_new"), 10u64).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [
                        (symbol_short!("cost"), 40i128.into_val(&env)),
                        (symbol_short!("title"), rew_title.into_val(&env)),
                    ]
                )
                .into_val(&env),
            ),
        ]
    );

    let edited_title = String::from_str(&env, "Thermal Mug");
    quest.edit_reward(&10u64, &edited_title, &50i128);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                quest_id.clone(),
                (symbol_short!("cq_v1"), symbol_short!("rew_edit"), 10u64).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [
                        (symbol_short!("cost"), 50i128.into_val(&env)),
                        (symbol_short!("title"), edited_title.into_val(&env)),
                    ]
                )
                .into_val(&env),
            ),
        ]
    );

    // redeem_reward must emit TokenBurnedEvent (token contract) followed by RewardRedeemedEvent (quest contract).
    quest.redeem_reward(&10u64, &student);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                token_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("burn"), &student).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(symbol_short!("amount"), 50i128.into_val(&env))]
                )
                .into_val(&env),
            ),
            (
                quest_id.clone(),
                (
                    symbol_short!("cq_v1"),
                    symbol_short!("rew_red"),
                    10u64,
                    &student
                )
                    .into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(symbol_short!("cost"), 50i128.into_val(&env))]
                )
                .into_val(&env),
            ),
        ]
    );
    assert_eq!(token.balance(&student), 25);
}

#[test]
fn test_quest_and_reward_failed_calls_emit_no_events() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    configure_test_verifier(&env, &quest);
    quest.create_quest(&1u64, &String::from_str(&env, "Orientation"), &50i128);
    quest.create_reward(&1u64, &String::from_str(&env, "Hoodie"), &100i128);

    let sig_q1 = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q1_HEX);
    let sig_q99 = bytes_n_from_hex::<64>(&env, DEFAULT_SIG_Q99_HEX);

    // 1. Failing completion on nonexistent quest emits zero events.
    assert_eq!(
        quest.try_complete_quest(&99u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig_q99),
        Err(Ok(ContractError::QuestNotFound))
    );
    assert_eq!(env.events().all().events().len(), 0);

    // 2. Unauthorized completion emits zero events.
    env.mock_auths(&[]);
    assert!(quest
        .try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig_q1)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 3. If token mint fails (e.g. minter cleared), QuestCompletedEvent must NOT be emitted.
    env.mock_all_auths();
    token.clear_minter();
    assert!(quest
        .try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig_q1)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);
    assert!(!quest.has_completed(&1u64, &student));

    // Restore minter and succeed once, then verify duplicate completion emits zero events.
    token.set_minter(&_quest_id);
    quest.complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig_q1);
    assert_eq!(env.events().all().events().len(), 2);

    assert_eq!(
        quest.try_complete_quest(&1u64, &student, &DEFAULT_VOUCHER_EXPIRES_AT, &sig_q1),
        Err(Ok(ContractError::QuestAlreadyCompleted))
    );
    assert_eq!(env.events().all().events().len(), 0);

    // 4. Failing redemption due to insufficient balance emits zero events (neither burn nor RewardRedeemedEvent).
    assert!(quest.try_redeem_reward(&1u64, &student).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 5. Validation / missing-ID failures on create/edit emit zero events.
    assert!(quest
        .try_create_quest(&2u64, &String::from_str(&env, ""), &10i128)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    assert!(quest
        .try_edit_reward(&999u64, &String::from_str(&env, "Updated"), &10i128)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);
}

// ---------------------------------------------------------------------------
// Phase 7C.1: Verifier Key Management, Cross-Language Canonical XDR & Vouchers
// ---------------------------------------------------------------------------

const TESTNET_NET_ID_HEX: &str = "cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472";
const MAINNET_NET_ID_HEX: &str = "7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979";
const TESTNET_QUEST_CONTRACT_STR: &str = "CDQA6Y5IQ526AW6WVW7K6RHU3HRQB7WQJ5N5VEZXSNWU73FKQ6DKAVXY";
const V1_STUDENT_STR: &str = "GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK";
const V2_STUDENT_STR: &str = "GCQIGHUH63TONBR75LOGGIKFG2INVBJ6B3SVXLTO4BXX3UNI352T44CD";
const V1_EXPIRES_AT: u64 = 1_735_000_000;
const V2_EXPIRES_AT: u64 = 1_735_000_900;

const V1_XDR_HEX: &str =
    "0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d00000020cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a0000000050000000000000001000000120000000000000000fb1d3b6a1a5fc05817aa1e582a6ac21584a56ef2c7bbb934f27b9f6864555cbc00000005000000006769ffc0";
const V2_XDR_HEX: &str =
    "0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d00000020cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a000000005000000000000002a000000120000000000000000a0831e87f6e6e6863feadc6321453690da853e0ee55bae6ee06f7dd1a8df753e0000000500000000676a0344";
const V3_XDR_HEX: &str =
    "0000001000000001000000060000000d0000000b43515f434c41494d5f5631000000000d000000207ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a9790000001200000001e00f63a88775e05bd6adbeaf44f4d9e300fed04f5bda9337936d4fecaa8786a0000000050000000000000001000000120000000000000000fb1d3b6a1a5fc05817aa1e582a6ac21584a56ef2c7bbb934f27b9f6864555cbc00000005000000006769ffc0";

const V1_SIG_PK1_HEX: &str =
    "076e79f8a09dffe95512efdbaecc8ed16f47a87d426508acae302a118a9accf14a465438caa3da62b60c0e061b08795e5713d93cef76b120f756e103180adf0f";
const V1_SIG_PK2_HEX: &str =
    "13bafc62e955d686aff2da94ae531c22695797b19854419f41f4571556ce5205218e62dae7487875607fb5d6aa9dc7709c0512238c768bd21096614a8827980e";
const V2_SIG_PK1_HEX: &str =
    "7fd7bae46115bd40da99fd92092ce855957b0c471f7013fce778145f6a709e0e74b2ede7fc8cbe59b220c1f726df1ece40f1ae5ff12e638fa1651e797a416d08";
const V3_SIG_PK1_HEX: &str =
    "5da1fdaa3a16d52ee0c79965c7698cd96a20e9e0ae9a64eb5dcdda3f013a7ef9619a34d57c277ecf6952c5ad7aaa0dbb882ec2232fc21a5b9e50c91a8aac6809";

fn assert_payload_matches_hex(payload: &Bytes, expected_hex: &str) {
    let expected = decode_hex_array::<180>(expected_hex);
    assert_eq!(payload.len(), 180);
    let mut actual = [0u8; 180];
    payload.copy_into_slice(&mut actual);
    assert_eq!(actual, expected);
}

#[test]
fn test_cross_language_canonical_xdr_vectors_match_js_exact_bytes() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let token_id = env.register(TokenContract, (admin.clone(),));
    let quest_addr = Address::from_str(&env, TESTNET_QUEST_CONTRACT_STR);
    let quest_id = env.register_at(&quest_addr, Contract, (admin, token_id.clone()));

    let quest = ContractClient::new(&env, &quest_id);
    let token = TokenContractClient::new(&env, &token_id);
    token.set_minter(&quest_id);
    configure_test_verifier(&env, &quest);

    let v1_student = Address::from_str(&env, V1_STUDENT_STR);
    let v2_student = Address::from_str(&env, V2_STUDENT_STR);

    // Vector 1 & 2: Testnet network ID
    env.ledger()
        .set_network_id(decode_hex_array::<32>(TESTNET_NET_ID_HEX));
    let v1_payload = env.as_contract(&quest_id, || {
        build_claim_voucher_payload(&env, 1u64, &v1_student, V1_EXPIRES_AT)
    });
    assert_payload_matches_hex(&v1_payload, V1_XDR_HEX);

    let v2_payload = env.as_contract(&quest_id, || {
        build_claim_voucher_payload(&env, 42u64, &v2_student, V2_EXPIRES_AT)
    });
    assert_payload_matches_hex(&v2_payload, V2_XDR_HEX);

    // Vector 3: Mainnet network ID produces exact domain-isolated bytes
    env.ledger()
        .set_network_id(decode_hex_array::<32>(MAINNET_NET_ID_HEX));
    let v3_payload = env.as_contract(&quest_id, || {
        build_claim_voucher_payload(&env, 1u64, &v1_student, V1_EXPIRES_AT)
    });
    assert_payload_matches_hex(&v3_payload, V3_XDR_HEX);

    // Switch back to Testnet and complete quests 1 & 42 using real JS-signed Ed25519 signatures
    env.ledger()
        .set_network_id(decode_hex_array::<32>(TESTNET_NET_ID_HEX));
    env.ledger().set_timestamp(V1_EXPIRES_AT - 60);

    quest.create_quest(&1u64, &String::from_str(&env, "Campus Fair"), &50i128);
    quest.create_quest(&42u64, &String::from_str(&env, "Workshop"), &75i128);

    let v1_sig = bytes_n_from_hex::<64>(&env, V1_SIG_PK1_HEX);
    quest.complete_quest(&1u64, &v1_student, &V1_EXPIRES_AT, &v1_sig);
    assert_eq!(token.balance(&v1_student), 50);

    // Exact boundary timestamp == expires_at must succeed
    env.ledger().set_timestamp(V2_EXPIRES_AT);
    let v2_sig = bytes_n_from_hex::<64>(&env, V2_SIG_PK1_HEX);
    quest.complete_quest(&42u64, &v2_student, &V2_EXPIRES_AT, &v2_sig);
    assert_eq!(token.balance(&v2_student), 75);
}

#[test]
fn test_verifier_key_management_auth_events_and_ttl() {
    let env = test_env();
    let (client, admin, contract_id, _token_id) = setup(&env);
    let pk1 = bytes_n_from_hex::<32>(&env, TEST_VERIFIER_PK1_HEX);

    // Unauthorized set/clear must fail with no state change or events.
    assert!(client.try_set_verifier_key(&pk1).is_err());
    assert!(client.try_clear_verifier_key().is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Zero verifier key must be rejected.
    env.mock_all_auths();
    let zero_key = BytesN::from_array(&env, &[0u8; 32]);
    assert!(client.try_set_verifier_key(&zero_key).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Advance ledger to Instance TTL threshold, verify exact admin mock auth extends TTL & emits event.
    env.ledger()
        .set_sequence_number(INSTANCE_TTL_EXTEND_TO - INSTANCE_TTL_THRESHOLD);
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_verifier_key",
            args: (pk1.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_verifier_key(&pk1);

    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cq_v1"), symbol_short!("ver_set"),).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(
                        Symbol::new(&env, "verifier_key"),
                        pk1.clone().into_val(&env)
                    )]
                )
                .into_val(&env),
            ),
        ]
    );
    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
        let stored: Option<BytesN<32>> = env.storage().instance().get(&DataKey::VerifierKey);
        assert_eq!(stored, Some(pk1));
    });

    // Clear verifier key requires admin auth, removes key, extends TTL, and emits event.
    env.ledger()
        .set_sequence_number((INSTANCE_TTL_EXTEND_TO - INSTANCE_TTL_THRESHOLD) * 2);
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "clear_verifier_key",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.clear_verifier_key();
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cq_v1"), symbol_short!("ver_clr"),).into_val(&env),
                Map::<Symbol, Val>::from_array(&env, [(symbol_short!("version"), 1u32.into())])
                    .into_val(&env),
            ),
        ]
    );
    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
        let stored: Option<BytesN<32>> = env.storage().instance().get(&DataKey::VerifierKey);
        assert_eq!(stored, None);
    });
}

#[test]
fn test_voucher_rejects_invalid_context_expiration_and_signature_without_events() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let token_id = env.register(TokenContract, (admin.clone(),));
    let quest_addr = Address::from_str(&env, TESTNET_QUEST_CONTRACT_STR);
    let quest_id = env.register_at(&quest_addr, Contract, (admin.clone(), token_id.clone()));

    let quest = ContractClient::new(&env, &quest_id);
    let token = TokenContractClient::new(&env, &token_id);
    token.set_minter(&quest_id);

    // Secondary contract address for cross-contract isolation test
    let other_quest_id = env.register(Contract, (admin, token_id.clone()));
    let other_quest = ContractClient::new(&env, &other_quest_id);

    env.ledger()
        .set_network_id(decode_hex_array::<32>(TESTNET_NET_ID_HEX));
    env.ledger().set_timestamp(V1_EXPIRES_AT - 30);

    quest.create_quest(&1u64, &String::from_str(&env, "Fair"), &50i128);
    quest.create_quest(&2u64, &String::from_str(&env, "Talk"), &40i128);
    other_quest.create_quest(&1u64, &String::from_str(&env, "Other"), &50i128);

    let student1 = Address::from_str(&env, V1_STUDENT_STR);
    let student2 = Address::from_str(&env, V2_STUDENT_STR);
    let v1_sig = bytes_n_from_hex::<64>(&env, V1_SIG_PK1_HEX);
    let v3_mainnet_sig = bytes_n_from_hex::<64>(&env, V3_SIG_PK1_HEX);

    // 1. Missing verifier key fails closed with VerifierNotConfigured and 0 events.
    assert_eq!(
        quest.try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig),
        Err(Ok(ContractError::VerifierNotConfigured))
    );
    assert_eq!(env.events().all().events().len(), 0);

    // Configure verifier key #1
    configure_test_verifier(&env, &quest);
    configure_test_verifier(&env, &other_quest);

    // 2. Expired voucher fails with VoucherExpired and 0 events.
    env.ledger().set_timestamp(V1_EXPIRES_AT + 1);
    assert_eq!(
        quest.try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig),
        Err(Ok(ContractError::VoucherExpired))
    );
    assert_eq!(env.events().all().events().len(), 0);
    env.ledger().set_timestamp(V1_EXPIRES_AT - 30);

    // 3. Zero signature fails with InvalidVoucherSignature and 0 events.
    let zero_sig = BytesN::from_array(&env, &[0u8; 64]);
    assert_eq!(
        quest.try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &zero_sig),
        Err(Ok(ContractError::InvalidVoucherSignature))
    );
    assert_eq!(env.events().all().events().len(), 0);

    // 4. Modified signature traps cleanly and emits 0 events.
    let mut bad_sig_bytes = decode_hex_array::<64>(V1_SIG_PK1_HEX);
    bad_sig_bytes[0] ^= 0x01;
    let bad_sig = BytesN::from_array(&env, &bad_sig_bytes);
    assert!(quest
        .try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &bad_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 5. Wrong network ID (Mainnet voucher submitted on Testnet, and Testnet voucher submitted on Mainnet).
    assert!(quest
        .try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v3_mainnet_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    env.ledger()
        .set_network_id(decode_hex_array::<32>(MAINNET_NET_ID_HEX));
    assert!(quest
        .try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);
    env.ledger()
        .set_network_id(decode_hex_array::<32>(TESTNET_NET_ID_HEX));

    // 6. Wrong contract address.
    assert!(other_quest
        .try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 7. Wrong quest ID.
    assert!(quest
        .try_complete_quest(&2u64, &student1, &V1_EXPIRES_AT, &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 8. Wrong student address.
    assert!(quest
        .try_complete_quest(&1u64, &student2, &V1_EXPIRES_AT, &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // 9. Wrong expiration.
    assert!(quest
        .try_complete_quest(&1u64, &student1, &(V1_EXPIRES_AT + 1), &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    assert!(!quest.has_completed(&1u64, &student1));
    assert_eq!(token.balance(&student1), 0);

    // 10. Key rotation invalidates old PK1 signature immediately, accepts new PK2 signature and emits exact event.
    let pk2 = bytes_n_from_hex::<32>(&env, TEST_VERIFIER_PK2_HEX);
    let v1_sig_pk2 = bytes_n_from_hex::<64>(&env, V1_SIG_PK2_HEX);
    quest.set_verifier_key(&pk2);

    assert!(quest
        .try_complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig)
        .is_err());
    assert_eq!(env.events().all().events().len(), 0);

    quest.complete_quest(&1u64, &student1, &V1_EXPIRES_AT, &v1_sig_pk2);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                token_id,
                (symbol_short!("cqt_v1"), symbol_short!("mint"), &student1).into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(symbol_short!("amount"), 50i128.into_val(&env))]
                )
                .into_val(&env),
            ),
            (
                quest_id,
                (
                    symbol_short!("cq_v1"),
                    symbol_short!("quest_ok"),
                    1u64,
                    &student1
                )
                    .into_val(&env),
                Map::<Symbol, Val>::from_array(
                    &env,
                    [(Symbol::new(&env, "reward_amount"), 50i128.into_val(&env))]
                )
                .into_val(&env),
            ),
        ]
    );
    assert!(quest.has_completed(&1u64, &student1));
    assert_eq!(token.balance(&student1), 50);
}
