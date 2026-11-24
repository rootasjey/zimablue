import { db } from 'hub:db'
import { and, asc, eq, lte, or, sql } from 'drizzle-orm'
import { imageVariantBackfillItems, imageVariantBackfillJobs } from '../../../../db/schema'

const DEFAULT_BATCH_SIZE = 20
const MAX_BATCH_SIZE = 20
const LOCK_DURATION_MS = 15 * 60 * 1000

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'data' in error) {
    const data = error.data
    if (data && typeof data === 'object' && 'statusMessage' in data && typeof data.statusMessage === 'string') {
      return data.statusMessage
    }
  }
  return error instanceof Error ? error.message : String(error)
}

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  if (session?.user?.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Admin access required' })
  }

  const jobId = getRouterParam(event, 'jobId')
  if (!jobId) throw createError({ statusCode: 400, statusMessage: 'Job ID is required' })
  const body = await readBody<{ limit?: number, retryFailed?: boolean }>(event)
  const limit = Number.isInteger(body?.limit)
    ? Math.max(1, Math.min(body.limit!, MAX_BATCH_SIZE))
    : DEFAULT_BATCH_SIZE
  const retryFailed = body?.retryFailed === true
  const now = new Date()

  const job = await db.update(imageVariantBackfillJobs)
    .set({ lockedUntil: new Date(now.getTime() + LOCK_DURATION_MS), status: 'in_progress', updatedAt: now })
    .where(and(
      eq(imageVariantBackfillJobs.id, jobId),
      or(lte(imageVariantBackfillJobs.lockedUntil, now), sql`${imageVariantBackfillJobs.lockedUntil} IS NULL`),
    ))
    .returning({ id: imageVariantBackfillJobs.id })
    .get()
  if (!job) {
    throw createError({ statusCode: 409, statusMessage: 'Job is missing or another batch is running' })
  }

  try {
    // Processing rows left behind by an interrupted request become retryable
    // once its lease expires and another request acquires the job lock.
    await db.update(imageVariantBackfillItems)
      .set({ status: 'pending', updatedAt: now })
      .where(and(
        eq(imageVariantBackfillItems.jobId, jobId),
        eq(imageVariantBackfillItems.status, 'processing'),
      ))
    if (retryFailed) {
      await db.update(imageVariantBackfillItems)
        .set({ status: 'pending', updatedAt: now })
        .where(and(
          eq(imageVariantBackfillItems.jobId, jobId),
          eq(imageVariantBackfillItems.status, 'failed'),
        ))
    }

    const batch = await db.select().from(imageVariantBackfillItems)
      .where(and(
        eq(imageVariantBackfillItems.jobId, jobId),
        eq(imageVariantBackfillItems.status, 'pending'),
      ))
      .orderBy(asc(imageVariantBackfillItems.imageId))
      .limit(limit)
      .all()

    const results: Array<{ imageId: number, status: 'completed' | 'failed', error?: string }> = []
    for (const item of batch) {
      await db.update(imageVariantBackfillItems)
        .set({
          status: 'processing',
          attempts: sql`${imageVariantBackfillItems.attempts} + 1`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(imageVariantBackfillItems.jobId, jobId),
          eq(imageVariantBackfillItems.imageId, item.imageId),
        ))

      try {
        const response = await $fetch<{ success: boolean, data?: { variants?: string | unknown[] } }>(
          `/api/admin/images/${item.imageId}/regenerate`,
          {
            method: 'POST',
            headers: { cookie: getRequestHeader(event, 'cookie') ?? '' },
          },
        )
        type GeneratedVariant = { size: string, format?: string, pathname?: string }
        const variants = typeof response.data?.variants === 'string'
          ? JSON.parse(response.data.variants) as GeneratedVariant[]
          : response.data?.variants as GeneratedVariant[] | undefined
        const actual = new Set((variants ?? []).map((variant) => {
          const extension = variant.pathname?.split('.').pop()?.toLowerCase()
          const format = variant.format ?? (extension === 'jpg' ? 'jpeg' : extension)
          return `${variant.size}:${format ?? 'jpeg'}`
        }))
        const expected = JSON.parse(item.expectedVariants) as string[]
        const missing = expected.filter(variant => !actual.has(variant))
        if (!response.success || missing.length) {
          throw new Error(missing.length ? `Expected variants missing: ${missing.join(', ')}` : 'Regeneration failed')
        }

        await db.update(imageVariantBackfillItems)
          .set({ status: 'completed', lastError: null, updatedAt: new Date() })
          .where(and(eq(imageVariantBackfillItems.jobId, jobId), eq(imageVariantBackfillItems.imageId, item.imageId)))
        results.push({ imageId: item.imageId, status: 'completed' })
      } catch (error) {
        const message = errorMessage(error)
        await db.update(imageVariantBackfillItems)
          .set({ status: 'failed', lastError: message, updatedAt: new Date() })
          .where(and(eq(imageVariantBackfillItems.jobId, jobId), eq(imageVariantBackfillItems.imageId, item.imageId)))
        results.push({ imageId: item.imageId, status: 'failed', error: message })
      }
    }

    const remaining = await db.select({ status: imageVariantBackfillItems.status })
      .from(imageVariantBackfillItems)
      .where(eq(imageVariantBackfillItems.jobId, jobId))
      .all()
    const hasPending = remaining.some(item => item.status === 'pending' || item.status === 'processing')
    await db.update(imageVariantBackfillJobs)
      .set({
        status: hasPending ? 'pending' : 'completed',
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(imageVariantBackfillJobs.id, jobId))

    return { success: true, jobId, batchSize: batch.length, results, hasMore: hasPending }
  } catch (error) {
    await db.update(imageVariantBackfillJobs)
      .set({ lockedUntil: null, updatedAt: new Date() })
      .where(eq(imageVariantBackfillJobs.id, jobId))
    throw error
  }
})
