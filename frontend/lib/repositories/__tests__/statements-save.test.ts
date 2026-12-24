import { describe, it, expect, vi, beforeEach } from 'vitest'

const insert = vi.fn()
const upload = vi.fn(async () => ({ error: null }))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: '5c64ceab-d7af-424c-a16d-f7de6e5ace04' } },
        error: null,
      })),
    },
    storage: { from: vi.fn(() => ({ upload, remove: vi.fn(async () => ({})) })) },
    from: vi.fn(() => ({
      insert,
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            limit: vi.fn(async () => ({ data: [], error: null })),
          })),
        })),
      })),
    })),
  })),
}))

import { SupabaseStatementsRepository } from '@/lib/repositories/statements'

describe('SupabaseStatementsRepository.save', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    insert.mockImplementation(() => ({
      select: () => ({
        single: async () => ({ data: { id: 'stmt-1' }, error: null }),
      }),
    }))
  })

  it('inserts the statement with an explicit owner user_id', async () => {
    // Regression: the file_path guard trigger fires before the auto-fill
    // user_id trigger, so an insert without user_id was rejected with 42501
    // even for a canonical owner-folder storage key.
    const repo = new SupabaseStatementsRepository()
    const file = new File(['%PDF-1.4'], 'statement.pdf', { type: 'application/pdf' })

    const result = await repo.save({
      accountId: '11111111-1111-4111-8111-111111111111',
      bankName: 'BNI',
      statementPeriod: '2026-10-01' as never,
      openingBalance: 100,
      closingBalance: 90,
      items: [],
      file,
    })

    expect(result).toEqual({ id: 'stmt-1' })
    expect(insert).toHaveBeenCalledTimes(1)
    const row = insert.mock.calls[0][0]
    expect(row.user_id).toBe('5c64ceab-d7af-424c-a16d-f7de6e5ace04')
    expect(row.file_path.startsWith('5c64ceab-d7af-424c-a16d-f7de6e5ace04/bni/')).toBe(true)
  })
})
