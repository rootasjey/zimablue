import { db } from 'hub:db'
import { and, asc, eq, gt, lte, ne, or, sql } from 'drizzle-orm'
import { imageVariantBackfillItems, imageVariantBackfillJobs, images } from '../../../../db/schema'

const DEFAULT_BATCH_SIZE = 20
const MAX_BATCH_SIZE = 20
const LOCK_DURATION_MS = 15 * 60 * 1000
const LOCK_RENEW_INTERVAL_MS = 60 * 1000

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
  
  const targetJobId = jobId
  const body = await readBody<{ limit?: number, retryFailed?: boolean }>(event)
  
  const limit = Number.isInteger(body?.limit)
    ? Math.max(1, Math.min(body.limit!, MAX_BATCH_SIZE))
    : DEFAULT_BATCH_SIZE
  
  const retryFailed = body?.retryFailed === true
  const now = new Date()
  const lockToken = crypto.randomUUID()

  const job = await db.update(imageVariantBackfillJobs)
    .set({
      lockToken,
      lockedUntil: new Date(now.getTime() + LOCK_DURATION_MS),
      status: 'in_progress',
      updatedAt: now,
    })
    .where(and(
      eq(imageVariantBackfillJobs.id, jobId),
      or(lte(imageVariantBackfillJobs.lockedUntil, now), sql`${imageVariantBackfillJobs.lockedUntil} IS NULL`),
    ))
    .returning({ id: imageVariantBackfillJobs.id })
    .get()
  
  if (!job) {
    throw createError({ statusCode: 409, statusMessage: 'Job is missing or another batch is running' })
  }

  async function renewLease(): Promise<void> {
    const renewedAt = new Date()
    const renewed = await db.update(imageVariantBackfillJobs)
      .set({ lockedUntil: new Date(renewedAt.getTime() + LOCK_DURATION_MS), updatedAt: renewedAt })
      .where(and(
        eq(imageVariantBackfillJobs.id, targetJobId),
        eq(imageVariantBackfillJobs.lockToken, lockToken),
        gt(imageVariantBackfillJobs.lockedUntil, renewedAt),
      ))
      .returning({ id: imageVariantBackfillJobs.id })
      .get()
    
    if (!renewed) {
      throw createError({ statusCode: 409, statusMessage: 'Backfill job lease was lost' })
    }
  }

  async function withLeaseHeartbeat<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    let leaseError: unknown
    let renewalTask = Promise.resolve()
    const controller = new AbortController()
    const timer = setInterval(() => {
      renewalTask = renewalTask
        .then(async () => {
          await renewLease()
          leaseError = undefined
        })
        .catch((error: unknown) => {
          leaseError = error
          controller.abort(error)
        })
    }, LOCK_RENEW_INTERVAL_MS)

    try {
      const result = await operation(controller.signal)
      clearInterval(timer)
      await renewalTask
      
      if (leaseError) throw leaseError
      return result
    } catch (error) {
      clearInterval(timer)
      await renewalTask
      
      if (leaseError) throw leaseError
      throw error
    }
  }

  try {
    // Processing rows left behind by an interrupted request become retryable
    // once its lease expires and another request acquires the job lock.
    await renewLease()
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
      await renewLease()
      const claimed = await db.update(imageVariantBackfillItems)
        .set({
          status: 'processing',
          attempts: sql`${imageVariantBackfillItems.attempts} + 1`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(imageVariantBackfillItems.jobId, jobId),
          eq(imageVariantBackfillItems.imageId, item.imageId),
          eq(imageVariantBackfillItems.status, 'pending'),
        ))
        .returning({ imageId: imageVariantBackfillItems.imageId })
        .get()

      if (!claimed) continue

      try {
        const response = await withLeaseHeartbeat(signal => $fetch<{ success: boolean, data?: { variants?: string | unknown[] } }>(
            `/api/admin/images/${item.imageId}/regenerate`,
            {
              method: 'POST',
              signal,
              headers: {
                cookie: getRequestHeader(event, 'cookie') ?? '',
                'x-image-backfill-job': jobId,
                'x-image-backfill-lock': lockToken,
                'x-image-backfill-expected': item.expectedVariants,
              },
            },
          ))
        
        await renewLease()
        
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

        const completed = await db.update(imageVariantBackfillItems)
          .set({ status: 'completed', lastError: null, updatedAt: new Date() })
          .where(and(
            eq(imageVariantBackfillItems.jobId, jobId),
            eq(imageVariantBackfillItems.imageId, item.imageId),
            eq(imageVariantBackfillItems.status, 'processing'),
          ))
          .returning({ imageId: imageVariantBackfillItems.imageId })
          .get()
        
        if (!completed) throw createError({ statusCode: 409, statusMessage: 'Backfill item is no longer owned by this batch' })
        results.push({ imageId: item.imageId, status: 'completed' })
      } catch (error) {
        await renewLease()
        const message = errorMessage(error)
        const failed = await db.update(imageVariantBackfillItems)
          .set({ status: 'failed', lastError: message, updatedAt: new Date() })
          .where(and(
            eq(imageVariantBackfillItems.jobId, jobId),
            eq(imageVariantBackfillItems.imageId, item.imageId),
            eq(imageVariantBackfillItems.status, 'processing'),
          ))
          .returning({ imageId: imageVariantBackfillItems.imageId })
          .get()
        
        if (!failed) throw createError({ statusCode: 409, statusMessage: 'Backfill item is no longer owned by this batch' })
        results.push({ imageId: item.imageId, status: 'failed', error: message })
      }
    }

    await renewLease()
    
    let remaining = await db.select({ imageId: imageVariantBackfillItems.imageId, status: imageVariantBackfillItems.status })
      .from(imageVariantBackfillItems)
      .where(eq(imageVariantBackfillItems.jobId, jobId))
      .all()
    
    const hasMoreWork = remaining.some(item => item.status === 'pending' || item.status === 'processing')
    
    if (!hasMoreWork) {
      const currentImages = await db.select({ id: images.id }).from(images).all()
      const currentImageIds = new Set(currentImages.map(image => image.id))
    
      for (const item of remaining) {
        if (!currentImageIds.has(item.imageId) && item.status !== 'failed') {
          await db.update(imageVariantBackfillItems)
            .set({ status: 'failed', lastError: 'Image was deleted before final backfill reconciliation', updatedAt: new Date() })
            .where(and(
              eq(imageVariantBackfillItems.jobId, jobId),
              eq(imageVariantBackfillItems.imageId, item.imageId),
              ne(imageVariantBackfillItems.status, 'failed'),
            ))
        }
      }
      
      remaining = await db.select({ imageId: imageVariantBackfillItems.imageId, status: imageVariantBackfillItems.status })
        .from(imageVariantBackfillItems)
        .where(eq(imageVariantBackfillItems.jobId, jobId))
        .all()
    }
    
    const statusCounts = { pending: 0, processing: 0, completed: 0, failed: 0 }
    
    for (const item of remaining) statusCounts[item.status]++
    const hasPending = statusCounts.pending > 0 || statusCounts.processing > 0
    
    const jobStatus = hasPending
      ? 'pending'
      : statusCounts.failed > 0 ? 'completed_with_errors' : 'completed'
    
    const released = await db.update(imageVariantBackfillJobs)
      .set({
        status: jobStatus,
        lockToken: null,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(imageVariantBackfillJobs.id, jobId),
        eq(imageVariantBackfillJobs.lockToken, lockToken),
      ))
      .returning({ id: imageVariantBackfillJobs.id })
      .get()
    
    if (!released) throw createError({ statusCode: 409, statusMessage: 'Backfill job lease was lost before release' })

    return { success: true, jobId, batchSize: batch.length, results, hasMore: hasPending, jobStatus, statusCounts }
  } catch (error) {
    await db.update(imageVariantBackfillJobs)
      .set({ lockToken: null, lockedUntil: null, updatedAt: new Date() })
      .where(and(
        eq(imageVariantBackfillJobs.id, jobId),
        eq(imageVariantBackfillJobs.lockToken, lockToken),
      ))

    throw error
  }
})
