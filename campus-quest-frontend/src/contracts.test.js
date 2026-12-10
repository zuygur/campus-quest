// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('./wallet', () => ({
  signTransaction: vi.fn(),
  verifyActiveWallet: vi.fn(async () => {}),
}))

import {
  Account,
  Networks,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { QUEST_ID, TOKEN_ID, callContract, extractFailureDetail, readContract } from './contracts'

const SOURCE_ADDR = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'

function makeSuccessSimulation(retval = xdr.ScVal.scvVoid()) {
  const sorobanData = new SorobanDataBuilder().setResourceFee(500)
  return {
    id: 'sim-1',
    latestLedger: 100,
    events: [],
    transactionData: sorobanData,
    minResourceFee: '500',
    result: {
      auth: [],
      retval,
    },
    _parsed: true,
  }
}

function makeRestoreSimulation() {
  const base = makeSuccessSimulation()
  return {
    ...base,
    restorePreamble: {
      minResourceFee: '300',
      transactionData: new SorobanDataBuilder().setResourceFee(300),
    },
  }
}

function makeSignFn({ rejectOnCall } = {}) {
  let callIndex = 0
  return vi.fn(async (rawXdr) => {
    callIndex += 1
    if (rejectOnCall === callIndex) {
      throw new Error('User rejected signature')
    }
    const tx = TransactionBuilder.fromXDR(rawXdr, Networks.TESTNET)
    return { signedTxXdr: tx.toXDR() }
  })
}

describe('contracts Soroban transaction pipeline', () => {
  it('simulates, signs, submits, polls, and confirms in order', async () => {
    const stages = []
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeSuccessSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'tx-hash-1' })),
      getTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
    }
    const signFn = makeSignFn()

    const result = await callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
      onStatus: (s) => stages.push(s),
      rpcServer,
      signFn,
      verifyWalletFn: vi.fn(async () => {}),
      pollAttempts: 3,
      pollIntervalMs: 0,
      sleepFn: async () => {},
    })

    expect(result).toEqual({ hash: 'tx-hash-1' })
    expect(stages).toEqual([
      'preparing',
      'awaiting_signature',
      'submitting',
      'confirming',
      'confirmed',
    ])
    expect(signFn).toHaveBeenCalledTimes(1)
  })

  it('stops before signing when simulation fails', async () => {
    const stages = []
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => ({
        id: 'sim-err',
        latestLedger: 100,
        error: 'Error(Contract, #1): quest already completed',
        events: [],
        _parsed: true,
      })),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    }
    const signFn = makeSignFn()

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        onStatus: (s) => stages.push(s),
        rpcServer,
        signFn,
        verifyWalletFn: vi.fn(async () => {}),
      })
    ).rejects.toMatchObject({ code: 'QUEST_ALREADY_COMPLETED' })

    expect(signFn).not.toHaveBeenCalled()
    expect(rpcServer.sendTransaction).not.toHaveBeenCalled()
    expect(stages).toEqual(['preparing', 'failed'])
  })

  it('handles TRY_AGAIN_LATER, DUPLICATE, FAILED, and polling timeout without reporting success', async () => {
    const baseOpts = {
      signFn: makeSignFn(),
      verifyWalletFn: vi.fn(async () => {}),
      pollAttempts: 2,
      pollIntervalMs: 0,
      sleepFn: async () => {},
    }

    const busyRpc = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeSuccessSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'TRY_AGAIN_LATER', hash: 'h1' })),
      getTransaction: vi.fn(),
    }
    await expect(callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, { ...baseOpts, rpcServer: busyRpc }))
      .rejects.toMatchObject({ code: 'TX_TRY_AGAIN_LATER' })

    const dupNoHashRpc = {
      ...busyRpc,
      sendTransaction: vi.fn(async () => ({ status: 'DUPLICATE' })),
    }
    const txNoHash = await callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
      ...baseOpts,
      rpcServer: {
        ...dupNoHashRpc,
        getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS })),
      },
    })
    expect(txNoHash.hash).toMatch(/^[0-9a-f]{64}$/)

    const dupConfirmedRpc = {
      ...busyRpc,
      sendTransaction: vi.fn(async () => ({ status: 'DUPLICATE', hash: 'dup-hash-1' })),
      getTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
    }
    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, { ...baseOpts, rpcServer: dupConfirmedRpc })
    ).resolves.toEqual({ hash: 'dup-hash-1' })

    const failedRpc = {
      ...busyRpc,
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'h3' })),
      getTransaction: vi.fn(async () => ({
        status: rpc.Api.GetTransactionStatus.FAILED,
        diagnosticEventsXdr: ['insufficient balance'],
      })),
    }
    await expect(callContract(QUEST_ID, 'redeem_reward', [], SOURCE_ADDR, { ...baseOpts, rpcServer: failedRpc }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' })

    const timeoutRpc = {
      ...busyRpc,
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'h4' })),
      getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })),
    }
    await expect(callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, { ...baseOpts, rpcServer: timeoutRpc }))
      .rejects.toMatchObject({
        code: 'TX_TIMEOUT',
        userMessage: expect.stringMatching(/status is currently unknown/i),
      })
  })

  it('restores archived footprint, reloads account, re-simulates, and then confirms original tx', async () => {
    const stages = []
    const rpcServer = {
      getAccount: vi
        .fn()
        .mockResolvedValueOnce(new Account(SOURCE_ADDR, '10'))
        .mockResolvedValueOnce(new Account(SOURCE_ADDR, '11')),
      simulateTransaction: vi
        .fn()
        .mockResolvedValueOnce(makeRestoreSimulation())
        .mockResolvedValueOnce(makeSuccessSimulation()),
      sendTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: 'PENDING', hash: 'restore-hash' })
        .mockResolvedValueOnce({ status: 'PENDING', hash: 'main-hash' }),
      getTransaction: vi
        .fn()
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.SUCCESS })
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
    }
    const signFn = makeSignFn()

    const result = await callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
      onStatus: (s) => stages.push(s),
      rpcServer,
      signFn,
      verifyWalletFn: vi.fn(async () => {}),
      pollAttempts: 3,
      pollIntervalMs: 0,
      sleepFn: async () => {},
    })

    expect(result).toEqual({ hash: 'main-hash' })
    expect(signFn).toHaveBeenCalledTimes(2)
    expect(rpcServer.getAccount).toHaveBeenCalledTimes(2)
    expect(rpcServer.simulateTransaction).toHaveBeenCalledTimes(2)
    expect(stages).toEqual([
      'preparing',
      'restoring',
      'preparing',
      'awaiting_signature',
      'submitting',
      'confirming',
      'confirmed',
    ])

    const restoreTx = TransactionBuilder.fromXDR(signFn.mock.calls[0][0], Networks.TESTNET)
    expect(restoreTx.operations[0].type).toBe('restoreFootprint')
    expect(restoreTx.sequence).toBe('11')

    const mainTx = TransactionBuilder.fromXDR(signFn.mock.calls[1][0], Networks.TESTNET)
    expect(mainTx.operations[0].type).toBe('invokeHostFunction')
    expect(mainTx.sequence).toBe('12')
  })

  it('aborts cleanly if restoration signature is rejected', async () => {
    const stages = []
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeRestoreSimulation()),
      sendTransaction: vi.fn(),
      getTransaction: vi.fn(),
    }
    const signFn = makeSignFn({ rejectOnCall: 1 })

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        onStatus: (s) => stages.push(s),
        rpcServer,
        signFn,
        verifyWalletFn: vi.fn(async () => {}),
      })
    ).rejects.toMatchObject({ code: 'RESTORE_REJECTED' })

    expect(signFn).toHaveBeenCalledTimes(1)
    expect(rpcServer.sendTransaction).not.toHaveBeenCalled()
    expect(rpcServer.simulateTransaction).toHaveBeenCalledTimes(1)
    expect(stages).toEqual(['preparing', 'restoring', 'failed'])
  })

  it('aborts without executing original tx if restoration fails on-chain', async () => {
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeRestoreSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'restore-hash' })),
      getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.FAILED })),
    }
    const signFn = makeSignFn()

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer,
        signFn,
        verifyWalletFn: vi.fn(async () => {}),
        pollAttempts: 2,
        pollIntervalMs: 0,
        sleepFn: async () => {},
      })
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' })

    expect(signFn).toHaveBeenCalledTimes(1)
    expect(rpcServer.simulateTransaction).toHaveBeenCalledTimes(1)
  })

  it('aborts without reporting success if restoration confirmation times out', async () => {
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeRestoreSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'restore-hash' })),
      getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })),
    }
    const signFn = makeSignFn()

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer,
        signFn,
        verifyWalletFn: vi.fn(async () => {}),
        pollAttempts: 2,
        pollIntervalMs: 0,
        sleepFn: async () => {},
      })
    ).rejects.toMatchObject({ code: 'RESTORE_TIMEOUT' })

    expect(signFn).toHaveBeenCalledTimes(1)
    expect(rpcServer.simulateTransaction).toHaveBeenCalledTimes(1)
  })

  it('readContract decodes simulation result without calling getAccount and maps errors', async () => {
    const rpcServer = {
      getAccount: vi.fn(),
      simulateTransaction: vi
        .fn()
        .mockResolvedValueOnce(
          makeSuccessSimulation(nativeToScVal(125n, { type: 'i128' }))
        )
        .mockResolvedValueOnce({
          id: 'sim-read-err',
          latestLedger: 100,
          error: 'quest not found',
          events: [],
          _parsed: true,
        }),
    }

    const bal = await readContract(
      TOKEN_ID,
      'balance',
      [nativeToScVal(SOURCE_ADDR, { type: 'address' })],
      SOURCE_ADDR,
      { rpcServer }
    )
    expect(bal).toBe(125n)
    expect(rpcServer.getAccount).not.toHaveBeenCalled()

    await expect(
      readContract(QUEST_ID, 'get_quest', [], SOURCE_ADDR, { rpcServer })
    ).rejects.toMatchObject({ code: 'QUEST_NOT_FOUND' })
  })

  it('re-verifies wallet before main signature after restoration and aborts on account mismatch', async () => {
    const rpcServer = {
      getAccount: vi
        .fn()
        .mockResolvedValueOnce(new Account(SOURCE_ADDR, '10'))
        .mockResolvedValueOnce(new Account(SOURCE_ADDR, '11')),
      simulateTransaction: vi
        .fn()
        .mockResolvedValueOnce(makeRestoreSimulation())
        .mockResolvedValueOnce(makeSuccessSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'restore-hash' })),
      getTransaction: vi.fn(async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS })),
    }
    const signFn = makeSignFn()
    const verifyWalletFn = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({
        code: 'ACCOUNT_MISMATCH',
        userMessage: 'Your active wallet account changed.',
      })

    const { AppError } = await import('./sorobanErrors')
    verifyWalletFn
      .mockReset()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new AppError('ACCOUNT_MISMATCH', 'Account changed'))

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer,
        signFn,
        verifyWalletFn,
        pollAttempts: 2,
        pollIntervalMs: 0,
        sleepFn: async () => {},
      })
    ).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })

    // Signed only the restore tx, never the main tx.
    expect(signFn).toHaveBeenCalledTimes(1)
    expect(verifyWalletFn).toHaveBeenCalledTimes(2)
  })

  it('rejects network mismatch before signing', async () => {
    const { AppError } = await import('./sorobanErrors')
    const signFn = makeSignFn()
    const rpcServer = { getAccount: vi.fn(), simulateTransaction: vi.fn() }

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer,
        signFn,
        verifyWalletFn: vi.fn(async () => {
          throw new AppError('NETWORK_MISMATCH', 'Wrong Stellar network')
        }),
      })
    ).rejects.toMatchObject({ code: 'NETWORK_MISMATCH' })

    expect(signFn).not.toHaveBeenCalled()
    expect(rpcServer.getAccount).not.toHaveBeenCalled()
  })

  it('retries past transient RPC errors during polling and respects overall pollTimeoutMs', async () => {
    const rpcServer = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeSuccessSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'tx-transient' })),
      getTransaction: vi
        .fn()
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.NOT_FOUND })
        .mockResolvedValueOnce({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
    }

    const res = await callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
      rpcServer,
      signFn: makeSignFn(),
      verifyWalletFn: vi.fn(async () => {}),
      pollAttempts: 4,
      pollIntervalMs: 0,
      sleepFn: async () => {},
    })
    expect(res).toEqual({ hash: 'tx-transient' })
    expect(rpcServer.getTransaction).toHaveBeenCalledTimes(3)

    // Wall-clock timeout stops polling even if pollAttempts is high.
    let now = 0
    const timeoutRpc = {
      ...rpcServer,
      getTransaction: vi.fn(async () => {
        now += 20_000
        return { status: rpc.Api.GetTransactionStatus.NOT_FOUND }
      }),
    }
    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer: timeoutRpc,
        signFn: makeSignFn(),
        verifyWalletFn: vi.fn(async () => {}),
        pollAttempts: 20,
        pollTimeoutMs: 30_000,
        pollIntervalMs: 0,
        sleepFn: async () => {},
        nowFn: () => now,
      })
    ).rejects.toMatchObject({
      code: 'TX_TIMEOUT',
      userMessage: expect.stringMatching(/status is currently unknown/i),
    })
    expect(timeoutRpc.getTransaction).toHaveBeenCalledTimes(2)
  })

  it('decodes real XDR DiagnosticEvent and TransactionResult objects into mapped errors', async () => {
    const diagEvent = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: new xdr.ExtensionPoint(0),
        contractId: null,
        type: xdr.ContractEventType.diagnostic(),
        body: new xdr.ContractEventBody(
          0,
          new xdr.ContractEventV0({
            topics: [xdr.ScVal.scvSymbol('error')],
            data: xdr.ScVal.scvString('quest already completed'),
          })
        ),
      }),
    })

    const detail = extractFailureDetail({ diagnosticEventsXdr: [diagEvent] })
    expect(detail).toContain('quest already completed')

    const failedRpc = {
      getAccount: vi.fn(async () => new Account(SOURCE_ADDR, '10')),
      simulateTransaction: vi.fn(async () => makeSuccessSimulation()),
      sendTransaction: vi.fn(async () => ({ status: 'PENDING', hash: 'xdr-fail' })),
      getTransaction: vi.fn(async () => ({
        status: rpc.Api.GetTransactionStatus.FAILED,
        diagnosticEventsXdr: [diagEvent],
      })),
    }

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer: failedRpc,
        signFn: makeSignFn(),
        verifyWalletFn: vi.fn(async () => {}),
        pollAttempts: 2,
        pollIntervalMs: 0,
        sleepFn: async () => {},
      })
    ).rejects.toMatchObject({
      code: 'QUEST_ALREADY_COMPLETED',
      userMessage: 'You have already completed this quest.',
    })

    const badSeqResult = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('100'),
      result: xdr.TransactionResultResult.txBadSeq(),
      ext: new xdr.TransactionResultExt(0),
    })
    const sendErrorRpc = {
      ...failedRpc,
      sendTransaction: vi.fn(async () => ({
        status: 'ERROR',
        errorResult: badSeqResult,
      })),
    }

    await expect(
      callContract(QUEST_ID, 'complete_quest', [], SOURCE_ADDR, {
        rpcServer: sendErrorRpc,
        signFn: makeSignFn(),
        verifyWalletFn: vi.fn(async () => {}),
      })
    ).rejects.toMatchObject({ code: 'TX_BAD_SEQ' })
  })
})
