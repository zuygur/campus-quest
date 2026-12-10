import { Address, nativeToScVal } from '@stellar/stellar-sdk'
import { QUEST_ID, TOKEN_ID, callContract, readContract } from './contracts'
import { AppError, parsePositiveI128Input, parseU64Input } from './sorobanErrors'
import { isVoucherClaimEnabled } from './voucher'

function toAddressScVal(address, label = 'Address') {
  try {
    return new Address(address).toScVal()
  } catch (err) {
    throw new AppError('INVALID_INPUT', `${label} is not a valid Stellar address.`, {
      retryable: false,
      cause: err,
    })
  }
}

function validateTitle(title, label = 'Title') {
  const trimmed = String(title ?? '').trim()
  if (!trimmed) {
    throw new AppError('INVALID_INPUT', `${label} cannot be empty.`, { retryable: false })
  }
  return trimmed
}

export async function getTokenBalance(address, options) {
  const args = [toAddressScVal(address, 'Wallet address')]
  return readContract(TOKEN_ID, 'balance', args, address, options)
}

export async function getQuest(questId, sourceAddress, options) {
  const parsedId = parseU64Input(questId, 'Quest ID')
  const args = [nativeToScVal(parsedId, { type: 'u64' })]
  return readContract(QUEST_ID, 'get_quest', args, sourceAddress, options)
}

export async function getAllQuests(sourceAddress, options) {
  return readContract(QUEST_ID, 'get_all_quests', [], sourceAddress, options)
}

export async function hasCompletedQuest(questId, studentAddress, options) {
  const parsedId = parseU64Input(questId, 'Quest ID')
  const args = [
    nativeToScVal(parsedId, { type: 'u64' }),
    toAddressScVal(studentAddress, 'Student address'),
  ]
  return readContract(QUEST_ID, 'has_completed', args, studentAddress, options)
}

function hexToBytes64(hex) {
  const trimmed = String(hex ?? '').trim()
  if (!/^[0-9a-fA-F]{128}$/.test(trimmed)) {
    throw new AppError('INVALID_INPUT', 'Voucher signature must be a 64-byte hex string.', {
      retryable: false,
    })
  }
  const bytes = new Uint8Array(64)
  for (let i = 0; i < 64; i += 1) {
    bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

export async function completeQuest(questId, studentAddress, options = {}) {
  const parsedId = parseU64Input(questId, 'Quest ID')
  const voucherMode = options.voucherMode ?? isVoucherClaimEnabled()

  let args
  if (voucherMode) {
    const voucher = options.voucher
    if (!voucher || typeof voucher !== 'object') {
      throw new AppError(
        'VOUCHER_REQUIRED',
        'A valid organizer claim voucher is required to complete this quest.',
        { retryable: false }
      )
    }
    const parsedExpiresAt = parseU64Input(voucher.expiresAt, 'Voucher expiration')
    const nowSec = BigInt(
      Math.floor((options.nowFn ? options.nowFn() : Date.now()) / 1000)
    )
    if (parsedExpiresAt < nowSec) {
      throw new AppError(
        'VOUCHER_EXPIRED',
        'Your claim voucher has expired. Please scan the live QR code again.',
        { retryable: false }
      )
    }
    const sigBytes = hexToBytes64(voucher.signatureHex)
    args = [
      nativeToScVal(parsedId, { type: 'u64' }),
      toAddressScVal(studentAddress, 'Student address'),
      nativeToScVal(parsedExpiresAt, { type: 'u64' }),
      nativeToScVal(sigBytes, { type: 'bytes' }),
    ]
  } else {
    args = [
      nativeToScVal(parsedId, { type: 'u64' }),
      toAddressScVal(studentAddress, 'Student address'),
    ]
  }

  return callContract(QUEST_ID, 'complete_quest', args, studentAddress, options)
}

export async function getReward(rewardId, sourceAddress, options) {
  const parsedId = parseU64Input(rewardId, 'Reward ID')
  const args = [nativeToScVal(parsedId, { type: 'u64' })]
  return readContract(QUEST_ID, 'get_reward', args, sourceAddress, options)
}

export async function redeemReward(rewardId, studentAddress, options) {
  const parsedId = parseU64Input(rewardId, 'Reward ID')
  const args = [
    nativeToScVal(parsedId, { type: 'u64' }),
    toAddressScVal(studentAddress, 'Student address'),
  ]
  return callContract(QUEST_ID, 'redeem_reward', args, studentAddress, options)
}

export async function createQuest(questId, title, rewardAmount, adminAddress, options) {
  const parsedId = parseU64Input(questId, 'Quest ID')
  const trimmedTitle = validateTitle(title, 'Quest title')
  const parsedReward = parsePositiveI128Input(rewardAmount, 'Reward amount')

  const args = [
    nativeToScVal(parsedId, { type: 'u64' }),
    nativeToScVal(trimmedTitle),
    nativeToScVal(parsedReward, { type: 'i128' }),
  ]

  return callContract(QUEST_ID, 'create_quest', args, adminAddress, options)
}

export async function getAllRewards(sourceAddress, options) {
  return readContract(QUEST_ID, 'get_all_rewards', [], sourceAddress, options)
}

export async function createReward(rewardId, title, cost, adminAddress, options) {
  const parsedId = parseU64Input(rewardId, 'Reward ID')
  const trimmedTitle = validateTitle(title, 'Reward title')
  const parsedCost = parsePositiveI128Input(cost, 'Reward cost')

  const args = [
    nativeToScVal(parsedId, { type: 'u64' }),
    nativeToScVal(trimmedTitle),
    nativeToScVal(parsedCost, { type: 'i128' }),
  ]

  return callContract(QUEST_ID, 'create_reward', args, adminAddress, options)
}

export async function editReward(rewardId, title, cost, adminAddress, options) {
  const parsedId = parseU64Input(rewardId, 'Reward ID')
  const trimmedTitle = validateTitle(title, 'Reward title')
  const parsedCost = parsePositiveI128Input(cost, 'Reward cost')

  const args = [
    nativeToScVal(parsedId, { type: 'u64' }),
    nativeToScVal(trimmedTitle),
    nativeToScVal(parsedCost, { type: 'i128' }),
  ]

  return callContract(QUEST_ID, 'edit_reward', args, adminAddress, options)
}
