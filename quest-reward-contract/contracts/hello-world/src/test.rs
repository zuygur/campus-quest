#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke};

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

/// Test env that does not write `test_snapshots/*.json` files on drop.
/// The three original tests keep `Env::default()` so their snapshots are
/// intentionally regenerated; every test added in Phase 2 uses this env.
fn test_env() -> Env {
    let mut env = Env::default();
    env.set_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env
}

fn setup(env: &Env) -> (ContractClient<'_>, Address, Address, Address) {
    let admin = Address::generate(env);
    let token_id = env.register(MockToken, ());

    let contract_id = env.register(Contract, ());
    let client = ContractClient::new(env, &contract_id);
    client.initialize(&admin, &token_id);

    (client, admin, contract_id, token_id)
}

/// Read the MockToken balance without adding a `balance` entry point to the
/// mock (which would change its contract hash and churn the snapshots).
fn token_balance(env: &Env, token_id: &Address, address: &Address) -> i128 {
    env.as_contract(token_id, || {
        let key = (address.clone(), "balance");
        let balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        balance
    })
}

// ---------------------------------------------------------------------------
// Original tests (kept, with stronger assertions)
// ---------------------------------------------------------------------------

#[test]
fn test_create_and_complete_quest() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);

    client.create_quest(&1u64, &String::from_str(&env, "Attend Workshop"), &50i128);

    let quest = client.get_quest(&1u64);
    assert_eq!(quest.id, 1);
    assert_eq!(quest.reward_amount, 50);
    assert_eq!(quest.title, String::from_str(&env, "Attend Workshop"));

    client.complete_quest(&1u64, &student);

    assert!(client.has_completed(&1u64, &student));
    assert_eq!(token_balance(&env, &token_id, &student), 50);
}

#[test]
#[should_panic(expected = "quest already completed")]
fn test_cannot_complete_quest_twice() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    client.create_quest(&2u64, &String::from_str(&env, "Join Club"), &30i128);
    client.complete_quest(&2u64, &student);
    client.complete_quest(&2u64, &student);
}

#[test]
fn test_create_and_get_reward() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin, _contract_id, _token_id) = setup(&env);

    client.create_reward(&1u64, &String::from_str(&env, "Free Coffee"), &20i128);

    let reward = client.get_reward(&1u64);
    assert_eq!(reward.id, 1);
    assert_eq!(reward.cost, 20);
    assert_eq!(reward.title, String::from_str(&env, "Free Coffee"));
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_twice_panics() {
    let env = test_env();
    let (client, admin, _contract_id, token_id) = setup(&env);

    let result = client.try_initialize(&admin, &token_id);
    assert!(result.is_err(), "second initialize must fail");
}

#[test]
fn test_initialize_does_not_require_auth_current_behavior() {
    // KNOWN SECURITY ISSUE (Phase 3): initialize() has no caller authorization,
    // so the first caller can install an arbitrary admin. Documented, not endorsed.
    let env = test_env();
    let first_caller = Address::generate(&env);
    let token_id = env.register(MockToken, ());
    let contract_id = env.register(Contract, ());
    let client = ContractClient::new(&env, &contract_id);

    client.initialize(&first_caller, &token_id);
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
    let (client, _admin, contract_id, _token_id) = setup(&env);
    let _ = contract_id;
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
    let result =
        client.try_create_quest(&1u64, &String::from_str(&env, "Replacement"), &999i128);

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
    assert_eq!(client.get_reward(&1u64).title, String::from_str(&env, "Coffee"));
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
// Quest completion
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_complete_quest_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    env.mock_auths(&[]);
    client.complete_quest(&1u64, &student);
}

#[test]
fn test_complete_quest_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    env.mock_auths(&[MockAuth {
        address: &student,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "complete_quest",
            args: (1u64, student.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.complete_quest(&1u64, &student);

    assert!(client.has_completed(&1u64, &student));
    assert_eq!(token_balance(&env, &token_id, &student), 50);
}

#[test]
#[should_panic(expected = "quest not found")]
fn test_complete_nonexistent_quest_panics() {
    let env = test_env();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);
    env.mock_all_auths();

    client.complete_quest(&99u64, &student);
}

// ---------------------------------------------------------------------------
// Reward redemption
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
    env.mock_all_auths();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    token.mint(&student, &100i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    client.redeem_reward(&1u64, &student);

    assert_eq!(token_balance(&env, &token_id, &student), 70);
}

#[test]
fn test_redeem_reward_insufficient_balance_panics_without_state_change() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    token.mint(&student, &10i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    let result = client.try_redeem_reward(&1u64, &student);

    assert!(result.is_err(), "redemption above balance must fail");
    assert_eq!(token_balance(&env, &token_id, &student), 10);
}

#[test]
fn test_repeated_redemption_until_insufficient() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _contract_id, token_id) = setup(&env);
    let student = Address::generate(&env);
    let token = MockTokenClient::new(&env, &token_id);

    token.mint(&student, &100i128);
    client.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    client.redeem_reward(&1u64, &student);
    client.redeem_reward(&1u64, &student);
    client.redeem_reward(&1u64, &student);
    assert_eq!(token_balance(&env, &token_id, &student), 10);

    let result = client.try_redeem_reward(&1u64, &student);
    assert!(result.is_err(), "redemption beyond remaining balance must fail");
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
    env.mock_all_auths();
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    let student = Address::generate(&env);

    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    assert!(!client.has_completed(&1u64, &student));

    client.complete_quest(&1u64, &student);
    assert!(client.has_completed(&1u64, &student));
}

#[test]
fn test_get_all_quests_returns_all_in_insertion_order() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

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
    env.mock_all_auths();
    let (client, _admin, _contract_id, _token_id) = setup(&env);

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
