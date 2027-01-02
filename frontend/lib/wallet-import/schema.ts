import { z } from '@/lib/zod'
import {
  WALLET_EVIDENCE_MAX_BYTES,
  WALLET_EVIDENCE_MIME_TYPES,
} from './constants'

const LEG_KEYS_WITHOUT_COINS = [
  'spend:1',
  'spend:2',
  'income',
  'refund',
  'transfer_out',
  'transfer_in',
  'fee',
] as const

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'SHA-256 tidak valid')

const linksSchema = z
  .record(z.string(), z.string().uuid().nullable())
  .refine(
    (links) =>
      Object.keys(links).every((key) =>
        (LEG_KEYS_WITHOUT_COINS as readonly string[]).includes(key)
      ),
    'Kunci tautan tidak valid'
  )

const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/

function isRealIsoTimestamp(value: string): boolean {
  const match = ISO_TIMESTAMP_PATTERN.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false

  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ]
  return day >= 1 && day <= daysInMonth
}

const isoDateString = z
  .string()
  .min(1)
  .refine(isRealIsoTimestamp, 'Tanggal tidak valid')

export const fileMetaSchema = z.object({
  name: z.string().trim().min(1).max(500),
  sha256: sha256Schema,
  size: z.number().int().positive().max(WALLET_EVIDENCE_MAX_BYTES),
  mime: z.enum(WALLET_EVIDENCE_MIME_TYPES),
})

export const portionSchema = z.object({
  method: z.string().trim().max(200),
  amount: z.number().finite(),
})

export const rawRowSchema = z.object({
  rowNo: z.number().int().positive(),
  externalId: z.string().trim().max(200).nullable(),
  fileName: z.string().trim().max(500).nullable(),
  occurredAt: z.string().nullable(),
  title: z.string().trim().max(1000),
  nominal: z.number().finite(),
  total: z.number().finite().nullable(),
  method: z.string().max(2000).nullable(),
  portions: z.array(portionSchema).max(20),
  cancelled: z.boolean(),
})

export const overridesSchema = z.object({
  disposition: z.enum(['spend', 'income', 'transfer', 'evidence_only']).optional(),
  accountId: z.string().uuid().optional(),
  counterpartAccountId: z.string().uuid().nullable().optional(),
  viaSource: z.string().trim().max(200).nullable().optional(),
  rupiahAmount: z.number().finite().nonnegative().optional(),
  coinAmount: z.number().finite().nonnegative().optional(),
  occurredAt: isoDateString.optional(),
  mainCategory: z.string().trim().max(200).optional(),
  subCategory: z.string().trim().max(200).optional(),
  links: linksSchema.optional(),
})

export const mappingSchema = z
  .object({
    source: z.enum(['gopay']).optional(),
    kind: z.enum(['account', 'topup_source', 'merchant_category']),
    key: z.string().trim().min(1).max(200),
    accountId: z.string().uuid().nullable().optional(),
    mainCategory: z.string().trim().max(200).nullable().optional(),
    subCategory: z.string().trim().max(200).nullable().optional(),
  })
  .superRefine((mapping, ctx) => {
    if (mapping.kind === 'account' && !mapping.accountId) {
      ctx.addIssue({
        code: 'custom',
        path: ['accountId'],
        message: 'Mapping akun wajib memilih akun',
      })
    }
    if (mapping.kind === 'merchant_category') {
      if (!mapping.mainCategory?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['mainCategory'],
          message: 'Mapping merchant wajib memilih kategori utama',
        })
      } else if (/transfer/i.test(mapping.mainCategory)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mainCategory'],
          message: 'Kategori merchant tidak boleh kategori transfer',
        })
      }
      if (mapping.accountId) {
        ctx.addIssue({
          code: 'custom',
          path: ['accountId'],
          message: 'Mapping merchant tidak memakai akun',
        })
      }
    }
  })

export const mappingListSchema = z.array(mappingSchema).max(500)

export const previewInputSchema = z.object({
  indexTsv: z.string(),
  methodTsv: z.string(),
  files: z.array(fileMetaSchema).max(2000),
  mappings: mappingListSchema.optional(),
  overrides: z.record(z.string(), overridesSchema).optional(),
})

export const commitPayloadSchema = z.object({
  raw: rawRowSchema,
  overrides: overridesSchema.default({}),
  fileSha256: sha256Schema.nullable().optional(),
  links: linksSchema.optional(),
})

export const listRecordsInputSchema = z.object({
  status: z.enum(['posted', 'evidence_only', 'needs_review']).optional(),
  hasMatchCandidate: z.boolean().optional(),
  cursor: z.string().regex(/^\d+$/).optional(),
  recordId: z.string().uuid().optional(),
})

export const updateRecordInputSchema = z.object({
  recordId: z.string().uuid(),
  expectedRevision: z.number().int().positive(),
  overrides: overridesSchema,
})

export const evidenceInputSchema = z.union([
  z.object({ recordId: z.string().uuid() }).strict(),
  z.object({ cashFlowId: z.string().uuid() }).strict(),
])

export const unitLedgerInputSchema = z.object({
  unitAccountId: z.string().uuid(),
  cursor: z.string().regex(/^\d+$/).optional(),
})

export const linkIdsSchema = z.array(z.string().uuid()).min(1).max(500)

export const changeMappingInputSchema = z.union([
  z.object({ mapping: mappingSchema }).strict(),
  z.object({ mappings: mappingListSchema }).strict(),
])
