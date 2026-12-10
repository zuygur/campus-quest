#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{
    storage::{Instance as _, Persistent as _},
    Address as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
};
use soroban_sdk::{symbol_short, vec, IntoVal, Map, Symbol, Val};

/// Test env that does not write `test_snapshots/*.json` files on drop.
fn test_env() -> Env {
    let mut env = Env::default();
    env.set_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env
}

/// Registers the contract through its constructor (which requires admin auth),
/// sets a minter, then returns to enforcing mode so unauthorized tests are real.
fn setup(env: &Env) -> (ContractClient<'_>, Address, Address, Address) {
    env.mock_all_auths();

    let admin = Address::generate(env);
    let minter = Address::generate(env);
    let contract_id = env.register(Contract, (admin.clone(),));
    let client = ContractClient::new(env, &contract_id);
    client.set_minter(&minter);

    env.mock_auths(&[]);
    (client, admin, contract_id, minter)
}

fn seed_balance(env: &Env, contract_id: &Address, address: &Address, amount: i128) {
    env.as_contract(contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::Balance(address.clone()), &amount);
    });
}

fn mock_mint_auth(
    env: &Env,
    contract_id: &Address,
    minter: &Address,
    to: &Address,
    amount: i128,
) {
    env.mock_auths(&[MockAuth {
        address: minter,
        invoke: &MockAuthInvoke {
            contract: contract_id,
            fn_name: "mint",
            args: (to.clone(), amount).into_val(env),
            sub_invokes: &[],
        },
    }]);
}

fn mint_as_minter(
    env: &Env,
    client: &ContractClient<'_>,
    contract_id: &Address,
    minter: &Address,
    to: &Address,
    amount: i128,
) {
    mock_mint_auth(env, contract_id, minter, to, amount);
    client.mint(to, &amount);
    env.mock_auths(&[]);
}

// ---------------------------------------------------------------------------
// Constructor (initialization authorization)
// ---------------------------------------------------------------------------

#[test]
#[should_panic]
fn test_constructor_requires_admin_auth() {
    let env = test_env();
    let admin = Address::generate(&env);

    // No authorization entries: the constructor's admin.require_auth() must fail.
    env.register(Contract, (admin,));
}

// ---------------------------------------------------------------------------
// Minter management
// ---------------------------------------------------------------------------

#[test]
fn test_mint_requires_a_configured_minter() {
    let env = test_env();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(Contract, (admin,));
    let client = ContractClient::new(&env, &contract_id);
    env.mock_auths(&[]);

    let user = Address::generate(&env);
    let result = client.try_mint(&user, &10);

    assert!(result.is_err(), "mint must fail when no minter is set");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_set_minter_requires_admin_auth() {
    let env = test_env();
    let (client, _admin, _id, _minter) = setup(&env);
    let new_minter = Address::generate(&env);

    let result = client.try_set_minter(&new_minter);
    assert!(result.is_err(), "non-admin set_minter must fail");
}

#[test]
fn test_clear_minter_requires_admin_auth() {
    let env = test_env();
    let (client, _admin, _id, _minter) = setup(&env);

    let result = client.try_clear_minter();
    assert!(result.is_err(), "non-admin clear_minter must fail");
}

#[test]
fn test_non_admin_with_auth_cannot_set_minter() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let intruder = Address::generate(&env);
    let new_minter = Address::generate(&env);

    env.mock_auths(&[MockAuth {
        address: &intruder,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "set_minter",
            args: (new_minter.clone(),).into_val(&env),
            sub_invokes: &[],
        },
    }]);

    let result = client.try_set_minter(&new_minter);
    assert!(result.is_err(), "non-admin authorization must not be accepted");
}

#[test]
fn test_clear_minter_revokes_minting() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    env.mock_all_auths();
    client.clear_minter();
    env.mock_auths(&[]);

    // Even the former minter's authorization cannot mint now.
    mock_mint_auth(&env, &contract_id, &minter, &user, 10);
    let result = client.try_mint(&user, &10);

    assert!(result.is_err(), "mint must fail after minter is cleared");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_set_minter_replaces_minter() {
    let env = test_env();
    let (client, _admin, contract_id, old_minter) = setup(&env);
    let new_minter = Address::generate(&env);
    let user = Address::generate(&env);

    env.mock_all_auths();
    client.set_minter(&new_minter);
    env.mock_auths(&[]);

    // Old minter is no longer accepted.
    mock_mint_auth(&env, &contract_id, &old_minter, &user, 10);
    assert!(client.try_mint(&user, &10).is_err());
    assert_eq!(client.balance(&user), 0);
    env.mock_auths(&[]);

    // New minter is accepted.
    mint_as_minter(&env, &client, &contract_id, &new_minter, &user, 10);
    assert_eq!(client.balance(&user), 10);
}

// ---------------------------------------------------------------------------
// Mint authorization and exact balances
// ---------------------------------------------------------------------------

#[test]
fn test_mint_requires_minter_auth() {
    let env = test_env();
    let (client, _admin, _id, _minter) = setup(&env);
    let user = Address::generate(&env);

    let result = client.try_mint(&user, &10);
    assert!(result.is_err(), "mint without minter auth must fail");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_mint_by_non_minter_account_fails() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let intruder = Address::generate(&env);
    let user = Address::generate(&env);

    mock_mint_auth(&env, &contract_id, &intruder, &user, 10);
    let result = client.try_mint(&user, &10);

    assert!(result.is_err(), "non-minter authorization must not be accepted");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_mint_by_minter_increases_balance_exactly() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 25);
    assert_eq!(client.balance(&user), 25);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 7);
    assert_eq!(client.balance(&user), 32);
}

#[test]
fn test_mint_zero_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mock_mint_auth(&env, &contract_id, &minter, &user, 0);
    let result = client.try_mint(&user, &0);

    assert!(result.is_err(), "mint(0) must fail");
    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_mint_negative_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mock_mint_auth(&env, &contract_id, &minter, &user, -50);
    let result = client.try_mint(&user, &-50);

    assert!(result.is_err(), "negative mint must fail");
    assert_eq!(client.balance(&user), 0);
}

#[test]
#[should_panic]
fn test_mint_overflow_panics() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, i128::MAX);
    mint_as_minter(&env, &client, &contract_id, &minter, &user, 1);
}

// ---------------------------------------------------------------------------
// balance
// ---------------------------------------------------------------------------

#[test]
fn test_balance_defaults_to_zero() {
    let env = test_env();
    let (client, _admin, _id, _minter) = setup(&env);
    let user = Address::generate(&env);

    assert_eq!(client.balance(&user), 0);
}

// ---------------------------------------------------------------------------
// transfer
// ---------------------------------------------------------------------------

#[test]
fn test_transfer_moves_exact_amount() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

    env.mock_all_auths();
    client.transfer(&from, &to, &4);

    assert_eq!(client.balance(&from), 6);
    assert_eq!(client.balance(&to), 4);
}

#[test]
fn test_transfer_insufficient_balance_panics() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 5);

    env.mock_all_auths();
    let result = client.try_transfer(&from, &to, &6);

    assert!(result.is_err(), "transfer above balance must fail");
    assert_eq!(client.balance(&from), 5);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_zero_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

    env.mock_all_auths();
    let result = client.try_transfer(&from, &to, &0);

    assert!(result.is_err(), "transfer(0) must fail");
    assert_eq!(client.balance(&from), 10);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_negative_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

    env.mock_all_auths();
    let result = client.try_transfer(&from, &to, &-5);

    assert!(result.is_err(), "negative transfer must fail");
    assert_eq!(client.balance(&from), 10);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_to_self_is_noop() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

    env.mock_all_auths();
    client.transfer(&from, &from, &4);

    assert_eq!(client.balance(&from), 10);
}

#[test]
#[should_panic]
fn test_transfer_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

    client.transfer(&from, &to, &4);
}

#[test]
fn test_transfer_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    seed_balance(&env, &contract_id, &from, 10);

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
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 10);

    env.mock_all_auths();
    client.burn(&user, &4);

    assert_eq!(client.balance(&user), 6);
}

#[test]
fn test_burn_entire_balance() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 10);

    env.mock_all_auths();
    client.burn(&user, &10);

    assert_eq!(client.balance(&user), 0);
}

#[test]
fn test_burn_insufficient_balance_panics() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 5);

    env.mock_all_auths();
    let result = client.try_burn(&user, &6);

    assert!(result.is_err(), "burn above balance must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
fn test_burn_zero_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 5);

    env.mock_all_auths();
    let result = client.try_burn(&user, &0);

    assert!(result.is_err(), "burn(0) must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
fn test_burn_negative_panics_without_state_change() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 5);

    env.mock_all_auths();
    let result = client.try_burn(&user, &-5);

    assert!(result.is_err(), "negative burn must fail");
    assert_eq!(client.balance(&user), 5);
}

#[test]
#[should_panic]
fn test_burn_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 10);

    client.burn(&user, &4);
}

#[test]
fn test_burn_with_exact_mock_auth() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);
    seed_balance(&env, &contract_id, &user, 50);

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
fn test_set_admin_unauthorized_panics() {
    let env = test_env();
    let (client, _admin, _id, _minter) = setup(&env);
    let new_admin = Address::generate(&env);

    assert!(client.try_set_admin(&new_admin).is_err());
}

#[test]
fn test_set_admin_rotates_authority() {
    let env = test_env();
    let (client, admin, contract_id, _minter) = setup(&env);
    let new_admin = Address::generate(&env);
    let third_admin = Address::generate(&env);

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
    }]);
    client.set_admin(&third_admin);
}

// ---------------------------------------------------------------------------
// Phase 4: Storage & TTL Management
// ---------------------------------------------------------------------------

#[test]
fn test_instance_ttl_extended_and_respects_threshold() {
    let env = test_env();
    let (client, _admin, contract_id, _minter) = setup(&env);

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
    });

    // Advance while still above INSTANCE_TTL_THRESHOLD (518_400 - 10_000 > 120_960):
    // set_minter must NOT unnecessarily extend instance TTL.
    env.ledger().set_sequence_number(10_000);
    let minter_2 = Address::generate(&env);
    env.mock_all_auths();
    client.set_minter(&minter_2);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().instance().get_ttl(),
            INSTANCE_TTL_EXTEND_TO - 10_000
        );
    });

    // Advance until remaining TTL == INSTANCE_TTL_THRESHOLD: write must extend back to 30 days.
    env.ledger()
        .set_sequence_number(INSTANCE_TTL_EXTEND_TO - INSTANCE_TTL_THRESHOLD);
    client.clear_minter();

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
    });
}

#[test]
fn test_balance_ttl_extended_on_mint_transfer_and_burn() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);
    let recipient = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 100);
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
    });

    // Advance by 100_000 ledgers (remaining 1_455_200 > PERSISTENT_TTL_THRESHOLD 518_400):
    // transfer should not bump user's TTL unnecessarily, while new recipient gets 90 days.
    env.ledger().set_sequence_number(100_000);
    env.mock_all_auths();
    client.transfer(&user, &recipient, &40);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            PERSISTENT_TTL_EXTEND_TO - 100_000
        );
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Balance(recipient.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
    });

    // Advance so user's balance TTL drops below PERSISTENT_TTL_THRESHOLD and instance drops below 7d.
    let target_seq = PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD + 1;
    env.ledger().set_sequence_number(target_seq);

    client.burn(&user, &10);
    // recipient was created at ledger 100_000, so remaining TTL (618_399) is still > threshold.
    client.transfer(&recipient, &recipient, &5);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Balance(recipient.clone())),
            100_000 + PERSISTENT_TTL_EXTEND_TO - target_seq
        );
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
    });

    // Advance until recipient's balance TTL also drops below PERSISTENT_TTL_THRESHOLD.
    env.ledger()
        .set_sequence_number(100_000 + PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD + 1);
    client.transfer(&recipient, &recipient, &5);

    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Balance(recipient.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
    });
    assert_eq!(client.balance(&user), 50);
    assert_eq!(client.balance(&recipient), 40);
}

#[test]
fn test_read_balance_does_not_extend_ttl() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 25);

    let target_seq = PERSISTENT_TTL_EXTEND_TO - PERSISTENT_TTL_THRESHOLD + 50;
    env.ledger().set_sequence_number(target_seq);

    assert_eq!(client.balance(&user), 25);
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            PERSISTENT_TTL_THRESHOLD - 50
        );
    });
}

#[test]
fn test_ttl_clamped_to_env_max_entry_ttl() {
    let env = test_env();
    env.ledger().set_max_entry_ttl(50_000);
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 10);

    env.as_contract(&contract_id, || {
        assert_eq!(env.storage().instance().get_ttl(), 50_000);
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            50_000
        );
    });
}

#[test]
#[should_panic]
fn test_missing_balance_get_ttl_panics() {
    let env = test_env();
    let (_client, _admin, contract_id, _minter) = setup(&env);
    let user = Address::generate(&env);

    env.as_contract(&contract_id, || {
        let _ = env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Balance(user.clone()));
    });
}

#[test]
fn test_expired_balance_auto_restores_and_extends_on_write_in_sdk26() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let user = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &user, 75);

    // Advance past both instance and persistent live_until.
    env.ledger()
        .set_sequence_number(PERSISTENT_TTL_EXTEND_TO + 1);

    // In SDK 26 (Protocol 23+), read auto-restores archived persistent/instance entries
    // to min_persistent_entry_ttl - 1 and records rent bumps.
    assert_eq!(client.balance(&user), 75);
    let resources = env.cost_estimate().resources();
    assert!(resources.persistent_entry_rent_bumps >= 2);
    assert_eq!(resources.write_entries, 2);

    let min_persistent_ttl = env.ledger().get().min_persistent_entry_ttl;
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            min_persistent_ttl - 1
        );
    });

    // Subsequent write extends TTL back to full PERSISTENT_TTL_EXTEND_TO.
    env.mock_all_auths();
    client.burn(&user, &25);
    assert_eq!(client.balance(&user), 50);
    env.as_contract(&contract_id, || {
        assert_eq!(
            env.storage().persistent().get_ttl(&DataKey::Balance(user.clone())),
            PERSISTENT_TTL_EXTEND_TO
        );
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_TTL_EXTEND_TO);
    });
}

// ---------------------------------------------------------------------------
// Versioned Contract Events
// ---------------------------------------------------------------------------

#[test]
fn test_token_admin_and_minter_events_emitted_with_expected_topics_and_data() {
    let env = test_env();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let new_admin = Address::generate(&env);
    let minter = Address::generate(&env);
    let contract_id = env.register(Contract, (admin.clone(),));
    let client = ContractClient::new(&env, &contract_id);

    // Constructor event
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("admin_set"), &admin).into_val(&env),
                Map::<Symbol, Val>::new(&env).into_val(&env),
            ),
        ]
    );

    client.set_minter(&minter);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("mintr_set"), &minter).into_val(&env),
                Map::<Symbol, Val>::new(&env).into_val(&env),
            ),
        ]
    );

    client.clear_minter();
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("mintr_clr"),).into_val(&env),
                Map::<Symbol, Val>::from_array(&env, [(symbol_short!("version"), 1u32.into())])
                    .into_val(&env),
            ),
        ]
    );

    client.set_admin(&new_admin);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (
                    symbol_short!("cqt_v1"),
                    symbol_short!("admin_set"),
                    &new_admin
                )
                    .into_val(&env),
                Map::<Symbol, Val>::new(&env).into_val(&env),
            ),
        ]
    );
}

#[test]
fn test_token_mint_transfer_and_burn_events_emitted_after_success() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    mint_as_minter(&env, &client, &contract_id, &minter, &alice, 120);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("mint"), &alice).into_val(&env),
                Map::<Symbol, Val>::from_array(&env, [(symbol_short!("amount"), 120i128.into_val(&env))])
                    .into_val(&env),
            ),
        ]
    );

    env.mock_all_auths();
    client.transfer(&alice, &bob, &45);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (
                    symbol_short!("cqt_v1"),
                    symbol_short!("transfer"),
                    &alice,
                    &bob
                )
                    .into_val(&env),
                Map::<Symbol, Val>::from_array(&env, [(symbol_short!("amount"), 45i128.into_val(&env))])
                    .into_val(&env),
            ),
        ]
    );

    // Self-transfer is a no-op and emits no artificial transfer event.
    client.transfer(&alice, &alice, &10);
    assert_eq!(env.events().all().events().len(), 0);

    client.burn(&bob, &15);
    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("cqt_v1"), symbol_short!("burn"), &bob).into_val(&env),
                Map::<Symbol, Val>::from_array(&env, [(symbol_short!("amount"), 15i128.into_val(&env))])
                    .into_val(&env),
            ),
        ]
    );
}

#[test]
fn test_token_failed_operations_emit_no_events() {
    let env = test_env();
    let (client, _admin, contract_id, minter) = setup(&env);
    let alice = Address::generate(&env);
    let bob = Address::generate(&env);

    // Clear prior setup events via balance read / fresh calls check: check each failure produces 0 events.
    mint_as_minter(&env, &client, &contract_id, &minter, &alice, 50);

    // Unauthorized mint fails -> 0 events.
    env.mock_auths(&[]);
    assert!(client.try_mint(&alice, &10).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Non-positive mint fails -> 0 events.
    mock_mint_auth(&env, &contract_id, &minter, &alice, 0);
    assert!(client.try_mint(&alice, &0).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Insufficient burn fails -> 0 events.
    env.mock_all_auths();
    assert!(client.try_burn(&alice, &999).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Insufficient transfer fails -> 0 events.
    assert!(client.try_transfer(&alice, &bob, &999).is_err());
    assert_eq!(env.events().all().events().len(), 0);

    // Unauthorized set_admin fails -> 0 events.
    env.mock_auths(&[]);
    assert!(client.try_set_admin(&bob).is_err());
    assert_eq!(env.events().all().events().len(), 0);
}
