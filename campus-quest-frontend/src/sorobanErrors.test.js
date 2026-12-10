import { describe, expect, it } from 'vitest'
import {
  AppError,
  mapContractError,
  mapWalletError,
  parsePositiveI128Input,
  parseU64Input,
} from './sorobanErrors'

describe('sorobanErrors input parsers', () => {
  it('parses valid u64 inputs', () => {
    expect(parseU64Input('0', 'Quest ID')).toBe(0n)
    expect(parseU64Input(' 42 ', 'Quest ID')).toBe(42n)
    expect(parseU64Input(7, 'Quest ID')).toBe(7n)
    expect(parseU64Input(99n, 'Quest ID')).toBe(99n)
  })

  it('rejects invalid u64 inputs', () => {
    expect(() => parseU64Input('', 'Quest ID')).toThrow(AppError)
    expect(() => parseU64Input('-1', 'Quest ID')).toThrow(AppError)
    expect(() => parseU64Input('1.5', 'Quest ID')).toThrow(AppError)
    expect(() => parseU64Input(Number.NaN, 'Quest ID')).toThrow(AppError)
    expect(() => parseU64Input(1n << 64n, 'Quest ID')).toThrow(AppError)
  })

  it('parses positive i128 inputs and rejects zero/negatives/decimals', () => {
    expect(parsePositiveI128Input('50', 'Reward amount')).toBe(50n)
    expect(parsePositiveI128Input(10, 'Reward amount')).toBe(10n)
    expect(() => parsePositiveI128Input('0', 'Reward amount')).toThrow(AppError)
    expect(() => parsePositiveI128Input('-5', 'Reward amount')).toThrow(AppError)
    expect(() => parsePositiveI128Input('12.5', 'Reward amount')).toThrow(AppError)
    expect(() => parsePositiveI128Input('', 'Reward amount')).toThrow(AppError)
  })
})

describe('mapWalletError', () => {
  it('maps user rejection separately for connect and sign', () => {
    const connectErr = mapWalletError({ code: -4, message: 'User rejected' }, 'connect')
    expect(connectErr.code).toBe('USER_REJECTED')
    expect(connectErr.userMessage).toMatch(/cancelled/i)

    const signErr = mapWalletError(new Error('User declined access'), 'sign')
    expect(signErr.code).toBe('USER_REJECTED')
    expect(signErr.userMessage).toMatch(/nothing was submitted/i)
  })

  it('maps unavailable extension and locked wallet sessions', () => {
    const unavailable = mapWalletError(new Error('Freighter is not connected'))
    expect(unavailable.code).toBe('WALLET_UNAVAILABLE')

    const locked = mapWalletError({ code: -3, message: 'Please request access' })
    expect(locked.code).toBe('WALLET_LOCKED')
  })
})

describe('mapContractError', () => {
  it('maps known contract panics and network failures to user-friendly messages', () => {
    expect(mapContractError(new Error('HostError: insufficient balance')).code).toBe(
      'INSUFFICIENT_BALANCE'
    )
    expect(mapContractError(new Error('quest already completed')).code).toBe(
      'QUEST_ALREADY_COMPLETED'
    )
    expect(mapContractError(new Error('quest not found')).code).toBe('QUEST_NOT_FOUND')
    expect(mapContractError(new Error('reward not found')).code).toBe('REWARD_NOT_FOUND')
    expect(mapContractError(new Error('quest already exists')).code).toBe('QUEST_EXISTS')
    expect(mapContractError(new Error('reward already exists')).code).toBe('REWARD_EXISTS')
    expect(mapContractError(new Error('minter not set')).code).toBe('CONTRACT_NOT_CONFIGURED')
    expect(mapContractError(new Error('require_auth missing signature')).code).toBe(
      'UNAUTHORIZED'
    )
    expect(mapContractError(new Error('Account not found')).code).toBe('ACCOUNT_NOT_FUNDED')
    expect(mapContractError(new Error('Failed to fetch')).code).toBe('NETWORK_ERROR')
  })

  it('maps Phase 7C.1 ContractError codes and Ed25519 crypto host errors clearly', () => {
    expect(mapContractError(new Error('Error(Contract, #2)')).code).toBe(
      'VERIFIER_NOT_CONFIGURED'
    )
    expect(mapContractError(new Error('Error(Contract, #3)')).code).toBe('VOUCHER_EXPIRED')
    expect(mapContractError(new Error('Error(Contract, #4)')).code).toBe(
      'INVALID_VOUCHER_SIGNATURE'
    )
    expect(mapContractError(new Error('Error(Contract, #5)')).code).toBe(
      'QUEST_ALREADY_COMPLETED'
    )
    expect(mapContractError(new Error('Error(Contract, #6)')).code).toBe('QUEST_NOT_FOUND')
    expect(mapContractError(new Error('Error(Contract, #7)')).code).toBe('INVALID_QUEST')
    expect(mapContractError(new Error('HostError: Error(Crypto, InvalidInput) verify_sig_ed25519')).code).toBe(
      'INVALID_VOUCHER_SIGNATURE'
    )
  })
})
