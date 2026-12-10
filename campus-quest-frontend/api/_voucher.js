import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

export const CLAIM_VOUCHER_DOMAIN = 'CQ_CLAIM_V1'
export const VOUCHER_TTL_SECONDS = 180
export const DEFAULT_QUEST_CONTRACT_ID =
  'CDQA6Y5IQ526AW6WVW7K6RHU3HRQB7WQJ5N5VEZXSNWU73FKQ6DKAVXY'
export const DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org'

export function resolveQuestContractId() {
  const configured = process.env.QUEST_CONTRACT_ID
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim()
  }
  return DEFAULT_QUEST_CONTRACT_ID
}

export function getVerifierKeypair() {
  const secret = process.env.VERIFIER_SECRET
  if (typeof secret !== 'string' || !secret.trim()) {
    return null
  }
  try {
    return Keypair.fromSecret(secret.trim())
  } catch {
    return null
  }
}

/**
 * Builds canonical XDR bytes matching quest-reward-contract's
 * `build_claim_voucher_payload` byte-for-byte:
 * ScVal::Vec([
 *   Bytes("CQ_CLAIM_V1"),
 *   BytesN<32>(network_id),
 *   Address(contract_id),
 *   u64(quest_id),
 *   Address(student),
 *   u64(expires_at),
 * ])
 */
export function buildCanonicalVoucherPayload({
  networkPassphrase = Networks.TESTNET,
  contractId = resolveQuestContractId(),
  questId,
  studentAddress,
  expiresAt,
}) {
  const networkId = hash(networkPassphrase)
  const payload = xdr.ScVal.scvVec([
    nativeToScVal(Buffer.from(CLAIM_VOUCHER_DOMAIN, 'ascii'), { type: 'bytes' }),
    nativeToScVal(networkId, { type: 'bytes' }),
    new Address(contractId).toScVal(),
    nativeToScVal(BigInt(questId), { type: 'u64' }),
    new Address(studentAddress).toScVal(),
    nativeToScVal(BigInt(expiresAt), { type: 'u64' }),
  ])
  return payload.toXDR()
}

export function signClaimVoucher({
  verifierKeypair,
  networkPassphrase = Networks.TESTNET,
  contractId = resolveQuestContractId(),
  questId,
  studentAddress,
  expiresAt,
}) {
  const payloadBytes = buildCanonicalVoucherPayload({
    networkPassphrase,
    contractId,
    questId,
    studentAddress,
    expiresAt,
  })
  const signature = Buffer.from(verifierKeypair.sign(payloadBytes))
  return {
    expiresAt,
    signatureHex: signature.toString('hex'),
  }
}

export async function precheckHasCompletedQuest({
  questId,
  studentAddress,
  contractId = resolveQuestContractId(),
  networkPassphrase = Networks.TESTNET,
  rpcUrl = process.env.SOROBAN_RPC_URL || DEFAULT_RPC_URL,
  rpcServer = null,
}) {
  try {
    const server = rpcServer || new rpc.Server(rpcUrl)
    const contract = new Contract(contractId)
    const sourceAccount = new Account(studentAddress, '0')
    const tx = new TransactionBuilder(sourceAccount, {
      fee: '100',
      networkPassphrase,
    })
      .addOperation(
        contract.call(
          'has_completed',
          nativeToScVal(BigInt(questId), { type: 'u64' }),
          new Address(studentAddress).toScVal()
        )
      )
      .setTimeout(15)
      .build()

    const simulated = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationSuccess(simulated) && simulated.result?.retval) {
      return Boolean(scValToNative(simulated.result.retval))
    }
    return false
  } catch {
    // RPC pre-check is advisory UX only; authoritative duplicate check lives on-chain.
    return false
  }
}
