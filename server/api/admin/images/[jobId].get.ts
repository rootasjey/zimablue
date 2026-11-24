import { db } from 'hub:db'
import { eq, gt } from 'drizzle-orm'
import { images, imageVariantBackfillItems, imageVariantBackfillJobs } from '../../../db/schema'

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
  const statusCounts = Object.fromEntries(
    ['pending', 'processing', 'completed', 'failed'].map(status => [
      status,
      items.filter(item => item.status === status).length,
    ]),
  )
  const addedImages = await db.select({ id: images.id })
    .from(images)
    .where(gt(images.id, job.maxImageId))
    .all()

  return {
    success: true,
    job: {
      id: job.id,
      status: job.status,
      snapshotAt: job.snapshotAt.toISOString(),
      maxImageId: job.maxImageId,
      totalImages: job.totalImages,
      statusCounts,
      addedSinceSnapshot: addedImages,
      results: items.map(item => ({
        imageId: item.imageId,
        expectedVariants: JSON.parse(item.expectedVariants) as string[],
        status: item.status,
        attempts: item.attempts,
        lastError: item.lastError,
        updatedAt: item.updatedAt.toISOString(),
      })),
    },
  }
})
