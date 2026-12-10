import { describe, expect, it, vi } from 'vitest'

vi.mock('./wallet', () => ({
  signTransaction: vi.fn(),
  verifyActiveWallet: vi.fn(async () => {}),
}))

import { Account, nativeToScVal, scValToNative } from '@stellar/stellar-sdk'
import {
  completeQuest,
  createQuest,
  createReward,
  editReward,
  getTokenBalance,
  redeemReward,
} from './campusQuest'
import { QUEST_ID, TOKEN_ID } from './contracts'
import { isVoucherClaimEnabled } from './voucher'

const ADMIN_ADDR = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'

describe('campusQuest wrappers and validation', () => {
  it('validates createQuest and createReward inputs before calling RPC', async () => {
    const rpcServer = { getAccount: vi.fn(), simulateTransaction: vi.fn() }

    await expect(createQuest('', 'Workshop', '50', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject(
      { code: 'INVALID_INPUT' }
    )
    await expect(createQuest('1', '   ', '50', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(createQuest('1', 'Workshop', '0', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject(
      { code: 'INVALID_INPUT' }
    )
    await expect(
      createReward('1.5', 'Coffee', '20', ADMIN_ADDR, { rpcServer })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      createReward('1', 'Coffee', '-10', ADMIN_ADDR, { rpcServer })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(getTokenBalance('invalid-addr', { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })

    expect(rpcServer.simulateTransaction).not.toHaveBeenCalled()
  })

  it('encodes exact contract arguments and types matching Rust signatures', async () => {
    const rpcServer = {
      simulateTransaction: vi.fn(async () => ({
        id: 'sim',
        latestLedger: 1,
        events: [],
        transactionData: { build: () => ({}) },
        result: { auth: [], retval: nativeToScVal(42n, { type: 'i128' }) },
        _parsed: true,
      })),
    }

    const balance = await getTokenBalance(ADMIN_ADDR, { rpcServer })
    expect(balance).toBe(42n)

    const simulatedTx = rpcServer.simulateTransaction.mock.calls[0][0]
    const invoke = simulatedTx.operations[0].func.invokeContract()
    expect(invoke.functionName().toString()).toBe('balance')
    expect(scValToNative(invoke.args()[0])).toBe(ADMIN_ADDR)
    expect(TOKEN_ID).toMatch(/^C/)
    expect(QUEST_ID).toMatch(/^C/)
  })

  it('rejects non-integer quest/reward IDs on completeQuest and redeemReward', async () => {
    const rpcServer = { getAccount: vi.fn(), simulateTransaction: vi.fn() }
    await expect(completeQuest('-2', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(redeemReward('abc', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('validates editReward inputs before calling RPC', async () => {
    const rpcServer = { getAccount: vi.fn(), simulateTransaction: vi.fn() }
    await expect(editReward('', 'Tea', '25', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(editReward('1', '  ', '25', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(editReward('1', 'Tea', '0', ADMIN_ADDR, { rpcServer })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(rpcServer.simulateTransaction).not.toHaveBeenCalled()
  })

  it('defaults voucher claim feature flag to disabled and uses 2-arg complete_quest in legacy mode', async () => {
    expect(isVoucherClaimEnabled({})).toBe(false)
    expect(isVoucherClaimEnabled({ VITE_ENABLE_VOUCHER_CLAIM: 'false' })).toBe(false)
    expect(isVoucherClaimEnabled({ VITE_ENABLE_VOUCHER_CLAIM: 'true' })).toBe(true)

    let capturedTx = null
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(ADMIN_ADDR, '0')),
      simulateTransaction: vi.fn(async (tx) => {
        capturedTx = tx
        throw new Error('captured')
      }),
    }

    await expect(
      completeQuest(3, ADMIN_ADDR, { rpcServer, voucherMode: false })
    ).rejects.toThrow()

    const invoke = capturedTx.operations[0].func.invokeContract()
    expect(invoke.functionName().toString()).toBe('complete_quest')
    expect(invoke.args()).toHaveLength(2)
    expect(scValToNative(invoke.args()[0])).toBe(3n)
    expect(scValToNative(invoke.args()[1])).toBe(ADMIN_ADDR)
  })

  it('encodes 4-arg complete_quest in voucher mode and blocks missing/expired/malformed vouchers without fallback', async () => {
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(ADMIN_ADDR, '0')),
      simulateTransaction: vi.fn(async (tx) => ({ capturedTx: tx })),
    }

    await expect(
      completeQuest(3, ADMIN_ADDR, { rpcServer, voucherMode: true })
    ).rejects.toMatchObject({ code: 'VOUCHER_REQUIRED' })

    await expect(
      completeQuest(3, ADMIN_ADDR, {
        rpcServer,
        voucherMode: true,
        nowFn: () => 2000_000,
        voucher: { expiresAt: 1999, signatureHex: 'aa'.repeat(64) },
      })
    ).rejects.toMatchObject({ code: 'VOUCHER_EXPIRED' })

    await expect(
      completeQuest(3, ADMIN_ADDR, {
        rpcServer,
        voucherMode: true,
        nowFn: () => 1000_000,
        voucher: { expiresAt: 2000, signatureHex: 'not-hex' },
      })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    expect(rpcServer.simulateTransaction).not.toHaveBeenCalled()

    let capturedTx = null
    const captureRpc = {
      getAccount: vi.fn(async () => new Account(ADMIN_ADDR, '0')),
      simulateTransaction: vi.fn(async (tx) => {
        capturedTx = tx
        throw new Error('captured')
      }),
    }
    const sigHex = 'ab'.repeat(64)
    await expect(
      completeQuest(5, ADMIN_ADDR, {
        rpcServer: captureRpc,
        voucherMode: true,
        nowFn: () => 1000_000,
        voucher: { expiresAt: 1200, signatureHex: sigHex },
      })
    ).rejects.toThrow()

    const invoke = capturedTx.operations[0].func.invokeContract()
    expect(invoke.functionName().toString()).toBe('complete_quest')
    expect(invoke.args()).toHaveLength(4)
    expect(scValToNative(invoke.args()[0])).toBe(5n)
    expect(scValToNative(invoke.args()[1])).toBe(ADMIN_ADDR)
    expect(scValToNative(invoke.args()[2])).toBe(1200n)
    const sigHexDecoded = Array.from(scValToNative(invoke.args()[3]))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
    expect(sigHexDecoded).toBe(sigHex)
  })

  it('compares voucher expiry timestamps using BigInt without losing boundary or u64 precision', async () => {
    const sigHex = 'cd'.repeat(64)
    const simulatedCalls = []
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(ADMIN_ADDR, '0')),
      simulateTransaction: vi.fn(async (tx) => {
        simulatedCalls.push(tx)
        throw new Error('captured-after-expiry-check')
      }),
    }

    // expiresAt === nowSec is valid (not expired)
    await expect(
      completeQuest(2, ADMIN_ADDR, {
        rpcServer,
        voucherMode: true,
        nowFn: () => 2000_000,
        voucher: { expiresAt: 2000n, signatureHex: sigHex },
      })
    ).rejects.toMatchObject({ code: 'CONTRACT_ERROR' })
    expect(simulatedCalls).toHaveLength(1)

    // expiresAt === nowSec - 1s is rejected as VOUCHER_EXPIRED
    await expect(
      completeQuest(2, ADMIN_ADDR, {
        rpcServer,
        voucherMode: true,
        nowFn: () => 2001_000,
        voucher: { expiresAt: 2000n, signatureHex: sigHex },
      })
    ).rejects.toMatchObject({ code: 'VOUCHER_EXPIRED' })
    expect(simulatedCalls).toHaveLength(1)

    // Full u64 BigInt expiry beyond Number.MAX_SAFE_INTEGER preserves exact u64 value
    const maxU64 = (1n << 64n) - 1n
    await expect(
      completeQuest(2, ADMIN_ADDR, {
        rpcServer,
        voucherMode: true,
        nowFn: () => 2000_000,
        voucher: { expiresAt: maxU64, signatureHex: sigHex },
      })
    ).rejects.toMatchObject({ code: 'CONTRACT_ERROR' })
    expect(simulatedCalls).toHaveLength(2)
    const lastInvoke = simulatedCalls[1].operations[0].func.invokeContract()
    expect(scValToNative(lastInvoke.args()[2])).toBe(maxU64)
  })
})
