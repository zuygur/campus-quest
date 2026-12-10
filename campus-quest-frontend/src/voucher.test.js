import { describe, expect, it, vi } from 'vitest'

vi.mock('./wallet', () => ({
  signTransaction: vi.fn(),
  verifyActiveWallet: vi.fn(async () => {}),
}))

import {
  authenticateOrganizerSession,
  buildClaimUrl,
  fetchOrganizerQrToken,
  getQuestAbiMode,
  isVoucherClaimEnabled,
  parseClaimInput,
  parseClaimParamsFromSearch,
  requestQuestVoucher,
} from './voucher'

const ORGANIZER_ADDR = 'GDG5FK6IJWVD6KBDSQDSEMYECGHJONBPQS5MB57NXQEOS2EA3IGPRU4N'
const STUDENT_ADDR = 'GD5R2O3KDJP4AWAXVIPFQKTKYIKYJJLO6LD3XOJU6J5Z62DEKVOLZ6YK'

describe('voucher helper utilities and backend clients', () => {
  it('parses claim URLs, query parameters, and standalone tokens cleanly', () => {
    expect(isVoucherClaimEnabled({ VITE_ENABLE_VOUCHER_CLAIM: 'true' })).toBe(true)
    expect(isVoucherClaimEnabled({})).toBe(false)
    expect(getQuestAbiMode({ VITE_ENABLE_VOUCHER_CLAIM: 'true' })).toBe('voucher')
    expect(getQuestAbiMode({})).toBe('legacy')

    const url = buildClaimUrl('https://campus-quest.example', 7, 'tok_abc.sig')
    expect(url).toBe('https://campus-quest.example/?claimQuest=7&qr=tok_abc.sig')

    expect(parseClaimParamsFromSearch('?claimQuest=7&qr=tok_abc.sig')).toEqual({
      questId: 7,
      qrToken: 'tok_abc.sig',
    })
    expect(parseClaimParamsFromSearch('?claimQuest=invalid&qr=tok_abc')).toBeNull()

    expect(parseClaimInput(url)).toEqual({ questId: 7, qrToken: 'tok_abc.sig' })
    expect(parseClaimInput('  raw_payload12.raw_signature12  ')).toEqual({
      questId: null,
      qrToken: 'raw_payload12.raw_signature12',
    })
    expect(parseClaimInput('not-a-valid-token')).toBeNull()
    expect(parseClaimInput('   ')).toBeNull()
  })

  it('authenticates organizer wallet via SEP-10 challenge -> signature -> session', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          challengeToken: 'ch.tok',
          challengeXdr: 'AAAA_XDR',
          expiresAt: 1700000180,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          organizerAddress: ORGANIZER_ADDR,
          expiresAt: 1700003600,
        }),
      })
    const verifyWalletFn = vi.fn(async () => {})
    const signFn = vi.fn(async () => 'SIGNED_XDR')

    const session = await authenticateOrganizerSession(ORGANIZER_ADDR, {
      fetchFn,
      verifyWalletFn,
      signFn,
    })

    expect(session).toEqual({
      organizerAddress: ORGANIZER_ADDR,
      expiresAt: 1700003600,
    })
    expect(verifyWalletFn).toHaveBeenCalledWith(ORGANIZER_ADDR)
    expect(signFn).toHaveBeenCalledWith('AAAA_XDR', expect.any(String), ORGANIZER_ADDR)
    expect(fetchFn.mock.calls[1][1].credentials).toBe('same-origin')
  })

  it('maps unauthorized organizer and user signature cancellation cleanly', async () => {
    const fetch403 = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        error: 'This wallet is not authorized as an organizer.',
        code: 'ORGANIZER_UNAUTHORIZED',
      }),
    }))

    await expect(
      authenticateOrganizerSession(STUDENT_ADDR, {
        fetchFn: fetch403,
        verifyWalletFn: vi.fn(async () => {}),
        signFn: vi.fn(),
      })
    ).rejects.toMatchObject({
      code: 'ORGANIZER_UNAUTHORIZED',
    })

    const fetchChallengeOk = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        challengeToken: 'ch.tok',
        challengeXdr: 'AAAA_XDR',
      }),
    }))
    await expect(
      authenticateOrganizerSession(ORGANIZER_ADDR, {
        fetchFn: fetchChallengeOk,
        verifyWalletFn: vi.fn(async () => {}),
        signFn: vi.fn(async () => {
          throw new Error('User rejected access')
        }),
      })
    ).rejects.toMatchObject({ code: 'USER_REJECTED' })
  })

  it('handles organizer QR polling responses including 401 session expiry and 429 throttle', async () => {
    const fetchOk = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        qrToken: 'qr_1.sig',
        questId: 4,
        issuedAt: 1000,
        expiresAt: 1045,
      }),
    }))
    const qr = await fetchOrganizerQrToken(4, { fetchFn: fetchOk })
    expect(qr).toEqual({
      qrToken: 'qr_1.sig',
      questId: 4,
      issuedAt: 1000,
      expiresAt: 1045,
    })

    const fetch401 = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({
        error: 'Organizer session expired.',
        code: 'SESSION_EXPIRED',
      }),
    }))
    await expect(fetchOrganizerQrToken(4, { fetchFn: fetch401 })).rejects.toMatchObject({
      code: 'ORGANIZER_SESSION_EXPIRED',
    })

    const fetch429 = vi.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({
        error: 'Too many requests',
        code: 'RATE_LIMITED',
      }),
    }))
    await expect(fetchOrganizerQrToken(4, { fetchFn: fetch429 })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    })
  })

  it('issues valid vouchers and maps 410, 403, 400, 409, 503, and malformed/expired responses', async () => {
    const sigHex = 'cd'.repeat(64)
    const nowFn = () => 1000_000

    const fetchOk = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        expiresAt: 1120,
        signatureHex: sigHex,
      }),
    }))

    const voucher = await requestQuestVoucher(2, STUDENT_ADDR, 'qr_tok', {
      fetchFn: fetchOk,
      nowFn,
    })
    expect(voucher).toEqual({ expiresAt: 1120, signatureHex: sigHex })

    const cases = [
      [410, 'QR_EXPIRED', 'QR expired', 'QR_EXPIRED'],
      [403, 'INVALID_QR', 'Invalid QR', 'INVALID_QR'],
      [400, 'QUEST_MISMATCH', 'Wrong quest', 'QUEST_MISMATCH'],
      [409, 'ALREADY_COMPLETED', 'Already completed', 'QUEST_ALREADY_COMPLETED'],
      [503, 'SERVICE_UNAVAILABLE', 'RPC down', 'VOUCHER_UNAVAILABLE'],
    ]
    for (const [status, apiCode, error, expectedCode] of cases) {
      await expect(
        requestQuestVoucher(2, STUDENT_ADDR, 'qr_tok', {
          fetchFn: vi.fn(async () => ({
            ok: false,
            status,
            json: async () => ({ error, code: apiCode }),
          })),
          nowFn,
        })
      ).rejects.toMatchObject({ code: expectedCode })
    }

    await expect(
      requestQuestVoucher(2, STUDENT_ADDR, 'qr_tok', {
        fetchFn: vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => ({ expiresAt: 999, signatureHex: sigHex }),
        })),
        nowFn,
      })
    ).rejects.toMatchObject({ code: 'VOUCHER_EXPIRED' })

    await expect(
      requestQuestVoucher(2, STUDENT_ADDR, 'qr_tok', {
        fetchFn: vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => ({ expiresAt: 1120, signatureHex: 'short' }),
        })),
        nowFn,
      })
    ).rejects.toMatchObject({ code: 'INVALID_VOUCHER_RESPONSE' })
  })
})
