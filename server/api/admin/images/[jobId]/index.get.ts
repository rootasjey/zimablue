import { db } from 'hub:db'
import { eq, gt } from 'drizzle-orm'
import { images, imageVariantBackfillItems, imageVariantBackfillJobs } from '../../../../db/schema'

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  if (session?.user?.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Admin access required' })
  }

  const jobId = getRouterParam(event, 'jobId')
  if (!jobId) throw createError({ statusCode: 400, statusMessage: 'Job ID is required' })

  const job = await db.select().from(imageVariantBackfillJobs)
    .where(eq(imageVariantBackfillJobs.id, jobId))
    .get()
  
  if (!job || job.status === 'snapshotting') {
    throw createError({ statusCode: 404, statusMessage: 'Backfill job not found' })
  }

  const items = await db.select().from(imageVariantBackfillItems)
    .where(eq(imageVariantBackfillItems.jobId, jobId))
    .all()
  
  const liveImageRows = await db.select({ id: images.id }).from(images).all()
  const liveImageIds = new Set(liveImageRows.map(image => image.id))
  
  const results = items.map((item) => {
    const missing = !liveImageIds.has(item.imageId)
    return {
      imageId: item.imageId,
      expectedVariants: JSON.parse(item.expectedVariants) as string[],
      status: missing ? 'failed' : item.status,
      attempts: item.attempts,
      lastError: missing ? 'Image was deleted before the backfill report' : item.lastError,
      updatedAt: item.updatedAt.toISOString(),
    }
  })
  
  const statusCounts = { pending: 0, processing: 0, completed: 0, failed: 0 }
  for (const item of results) statusCounts[item.status]++
  
  const hasIncompleteItems = statusCounts.pending > 0 || statusCounts.processing > 0
  const reportStatus = hasIncompleteItems
    ? job.status
    : statusCounts.failed > 0 ? 'completed_with_errors' : 'completed'
  
  const addedImages = await db.select({ id: images.id })
    .from(images)
    .where(gt(images.id, job.maxImageId))
    .all()

  return {
    success: true,
    job: {
      id: job.id,
      status: reportStatus,
      snapshotAt: job.snapshotAt.toISOString(),
      maxImageId: job.maxImageId,
      totalImages: job.totalImages,
      statusCounts,
      addedSinceSnapshot: addedImages,
      results,
    },
  }
})
