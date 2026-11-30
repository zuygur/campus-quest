#![cfg(test)]

use super::*;
use campus_token::{Contract as TokenContract, ContractClient as TokenContractClient};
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
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();

    let student = Address::generate(&env);

    client.create_quest(&2u64, &String::from_str(&env, "Join Club"), &30i128);
    client.complete_quest(&2u64, &student);
    client.complete_quest(&2u64, &student);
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
// Quest completion (mock token unit coverage)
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
    let (client, _admin, _contract_id, _token_id) = setup(&env);
    env.mock_all_auths();
    let student = Address::generate(&env);

    client.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    assert!(!client.has_completed(&1u64, &student));

    client.complete_quest(&1u64, &student);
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
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);

    env.mock_auths(&[MockAuth {
        address: &student,
        invoke: &MockAuthInvoke {
            contract: &quest_id,
            fn_name: "complete_quest",
            args: (1u64, student.clone()).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    quest.complete_quest(&1u64, &student);

    assert!(quest.has_completed(&1u64, &student));
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_integration_reward_minted_exactly_once() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    quest.complete_quest(&1u64, &student);

    let second = quest.try_complete_quest(&1u64, &student);
    assert!(second.is_err(), "second completion must fail");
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
    assert!(result.is_err(), "non-minter contract must not be able to mint");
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

    bad_quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let result = bad_quest.try_complete_quest(&1u64, &student);

    assert!(result.is_err(), "mint from a token without a minter must fail");
    assert!(!bad_quest.has_completed(&1u64, &student));
    assert_eq!(bad_token.balance(&student), 0);
}

#[test]
fn test_integration_non_contract_token_address_rolls_back() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let fake_token = Address::generate(&env);
    let quest_id = env.register(Contract, (admin, fake_token));
    let quest = ContractClient::new(&env, &quest_id);
    let student = Address::generate(&env);

    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    let result = quest.try_complete_quest(&1u64, &student);

    assert!(result.is_err(), "invoking a non-contract token address must fail");
    assert!(!quest.has_completed(&1u64, &student));
}

#[test]
fn test_integration_clear_minter_blocks_completion_and_rolls_back() {
    let env = test_env();
    let (quest, token, _admin, quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths();
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &50i128);
    token.clear_minter();

    let result = quest.try_complete_quest(&1u64, &student);
    assert!(result.is_err(), "completion must fail once minter is revoked");
    assert!(!quest.has_completed(&1u64, &student));
    assert_eq!(token.balance(&student), 0);

    token.set_minter(&quest_id);
    quest.complete_quest(&1u64, &student);
    assert_eq!(token.balance(&student), 50);
}

#[test]
fn test_integration_redeem_burns_exact_cost() {
    let env = test_env();
    let (quest, token, _admin, _quest_id, _token_id) = integration_setup(&env);
    let student = Address::generate(&env);

    env.mock_all_auths_allowing_non_root_auth();
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    quest.complete_quest(&1u64, &student);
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
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    quest.complete_quest(&1u64, &student);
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
    quest.create_quest(&1u64, &String::from_str(&env, "Workshop"), &100i128);
    quest.complete_quest(&1u64, &student);
    quest.create_reward(&1u64, &String::from_str(&env, "Coffee"), &30i128);

    quest.redeem_reward(&1u64, &student);
    quest.redeem_reward(&1u64, &student);
    quest.redeem_reward(&1u64, &student);
    assert_eq!(token.balance(&student), 10);

    let result = quest.try_redeem_reward(&1u64, &student);
    assert!(result.is_err(), "redemption beyond balance must fail");
    assert_eq!(token.balance(&student), 10);
}
