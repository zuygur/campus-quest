#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, MockAuth, MockAuthInvoke};
use soroban_sdk::IntoVal;

/// Test env that does not write `test_snapshots/*.json` files on drop.
fn test_env() -> Env {
    let mut env = Env::default();
    env.set_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env
}

fn setup(env: &Env) -> (ContractClient<'_>, Address, Address) {
    let admin = Address::generate(env);
    let contract_id = env.register(Contract, ());
    let client = ContractClient::new(env, &contract_id);
    client.initialize(&admin);
    (client, admin, contract_id)
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_twice_panics() {
    let env = test_env();
    let (client, admin, _id) = setup(&env);

    let result = client.try_initialize(&admin);
    assert!(result.is_err(), "second initialize must fail");
}

#[test]
fn test_initialize_does_not_require_auth_current_behavior() {
    // KNOWN SECURITY ISSUE (Phase 3): initialize() has no caller authorization,
    // so the first caller can install an arbitrary admin. This test documents
    // the current behavior; it does not endorse it.
    let env = test_env();
    let first_caller = Address::generate(&env);
    let contract_id = env.register(Contract, ());
    let client = ContractClient::new(&env, &contract_id);

    client.initialize(&first_caller);
}

// ---------------------------------------------------------------------------
// balance
// ---------------------------------------------------------------------------

#[test]
fn test_balance_defaults_to_zero() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    assert_eq!(client.balance(&user), 0);
}

// ---------------------------------------------------------------------------
// mint
// ---------------------------------------------------------------------------

#[test]
fn test_mint_increases_balance_exactly() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &25);
    assert_eq!(client.balance(&user), 25);

    client.mint(&user, &7);
    assert_eq!(client.balance(&user), 32);
}

#[test]
fn test_mint_zero_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    let result = client.try_mint(&user, &0);
    assert!(result.is_err(), "mint(0) must fail");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_mint_negative_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    let result = client.try_mint(&user, &-50);
    assert!(result.is_err(), "negative mint must fail");
    assert_eq!(client.balance(&user), 0);
}

#[test]
#[should_panic]
fn test_mint_overflow_panics() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &i128::MAX);
    client.mint(&user, &1);
}

#[test]
fn test_mint_does_not_require_authorization_current_behavior() {
    // KNOWN SECURITY ISSUE (Phase 3): mint() performs no authorization check,
    // so any caller can mint tokens to any address. This test documents the
    // current behavior; it must be reversed when minter authorization lands.
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let attacker = Address::generate(&env);

    client.mint(&attacker, &1_000);
    assert_eq!(client.balance(&attacker), 1_000);
}

// ---------------------------------------------------------------------------
// transfer
// ---------------------------------------------------------------------------

#[test]
fn test_transfer_moves_exact_amount() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &10);
    client.transfer(&from, &to, &4);

    assert_eq!(client.balance(&from), 6);
    assert_eq!(client.balance(&to), 4);
}

#[test]
fn test_transfer_insufficient_balance_panics() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &5);
    let result = client.try_transfer(&from, &to, &6);

    assert!(result.is_err(), "transfer above balance must fail");
    assert_eq!(client.balance(&from), 5);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_zero_panics_without_state_change() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &10);
    let result = client.try_transfer(&from, &to, &0);

    assert!(result.is_err(), "transfer(0) must fail");
    assert_eq!(client.balance(&from), 10);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_negative_panics_without_state_change() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &10);
    // A negative transfer must not reverse the flow (mint to sender / drain recipient).
    let result = client.try_transfer(&from, &to, &-5);

    assert!(result.is_err(), "negative transfer must fail");
    assert_eq!(client.balance(&from), 10);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_to_self_is_noop() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);

    client.mint(&from, &10);
    client.transfer(&from, &from, &4);

    assert_eq!(client.balance(&from), 10);
}

#[test]
#[should_panic]
fn test_transfer_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &10);
    // No authorization entries are installed for `from`.
    client.transfer(&from, &to, &4);
}

#[test]
fn test_transfer_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&from, &10);

    env.mock_auths(&[MockAuth {
        address: &from,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "transfer",
            args: (from.clone(), to.clone(), 4i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.transfer(&from, &to, &4);
    assert_eq!(client.balance(&from), 6);
    assert_eq!(client.balance(&to), 4);
}

// ---------------------------------------------------------------------------
// burn
// ---------------------------------------------------------------------------

#[test]
fn test_burn_reduces_balance_exactly() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &10);
    client.burn(&user, &4);

    assert_eq!(client.balance(&user), 6);
}

#[test]
fn test_burn_entire_balance() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &10);
    client.burn(&user, &10);

    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_burn_insufficient_balance_panics() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &5);
    let result = client.try_burn(&user, &6);

    assert!(result.is_err(), "burn above balance must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
fn test_burn_zero_panics_without_state_change() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &5);
    let result = client.try_burn(&user, &0);

    assert!(result.is_err(), "burn(0) must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
fn test_burn_negative_panics_without_state_change() {
    let env = test_env();
    env.mock_all_auths();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &5);
    // A negative burn must not increase the balance.
    let result = client.try_burn(&user, &-5);

    assert!(result.is_err(), "negative burn must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
#[should_panic]
fn test_burn_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &10);
    client.burn(&user, &4);
}

#[test]
fn test_burn_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&user, &50);

    env.mock_auths(&[MockAuth {
        address: &user,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "burn",
            args: (user.clone(), 10i128).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.burn(&user, &10);
    assert_eq!(client.balance(&user), 40);
}

// ---------------------------------------------------------------------------
// set_admin
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "not initialized")]
fn test_set_admin_before_initialize_panics() {
    let env = test_env();
    env.mock_all_auths();
    let contract_id = env.register(Contract, ());
    let client = ContractClient::new(&env, &contract_id);
    let new_admin = Address::generate(&env);

    client.set_admin(&new_admin);
}

#[test]
#[should_panic]
fn test_set_admin_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _id) = setup(&env);
    let new_admin = Address::generate(&env);

    client.set_admin(&new_admin);
}

#[test]
fn test_set_admin_rotates_authority() {
    let env = test_env();
    let (client, admin, contract_id) = setup(&env);
    let new_admin = Address::generate(&env);
    let third_admin = Address::generate(&env);

    // Current admin can rotate.
    env.mock_auths(&[MockAuth {
        address: &admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_admin",
            args: (new_admin.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.set_admin(&new_admin);

    // Old admin can no longer rotate.
    env.mock_auths(&[]);
    assert!(client.try_set_admin(&third_admin).is_err());

    // New admin can rotate.
    env.mock_auths(&[MockAuth {
        address: &new_admin,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_admin",
            args: (third_admin.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    },
    ]);
    client.set_admin(&third_admin);
}
