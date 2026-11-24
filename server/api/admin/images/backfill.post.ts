import { db } from 'hub:db'
import { asc, eq } from 'drizzle-orm'
import { images, imageVariantBackfillItems, imageVariantBackfillJobs } from '../../../db/schema'
import { IMAGE_SIZES } from '../../../utils/images'

function expectedVariants(pathname: string): string[] {
  const extension = pathname.split('.').pop()?.toLowerCase()
  const variants = IMAGE_SIZES.map(({ suffix }) => `${suffix}:${extension === 'jpg' ? 'jpeg' : extension}`)
  if (extension !== 'gif') {
    for (const size of ['xs', 'sm', 'md', 'lg']) variants.push(`${size}:avif`)
  }
  return variants
}

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  if (session?.user?.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Admin access required' })
  }

  const snapshotAt = new Date()
  const rows = await db.select({ id: images.id, pathname: images.pathname })
    .from(images)
    .orderBy(asc(images.id))
    .all()
  const jobId = crypto.randomUUID()

  await db.insert(imageVariantBackfillJobs).values({
    id: jobId,
    snapshotAt,
    maxImageId: rows.at(-1)?.id ?? 0,
    totalImages: rows.length,
    status: 'snapshotting',
  })

  try {
    for (let offset = 0; offset < rows.length; offset += 100) {
      const values = rows.slice(offset, offset + 100).map((row) => ({
        jobId,
        imageId: row.id,
        expectedVariants: JSON.stringify(expectedVariants(row.pathname)),
      }))
      if (values.length) await db.insert(imageVariantBackfillItems).values(values)
    }

    await db.update(imageVariantBackfillJobs)
      .set({ status: rows.length ? 'pending' : 'completed', updatedAt: new Date() })
      .where(eq(imageVariantBackfillJobs.id, jobId))
  } catch (error) {
    await db.delete(imageVariantBackfillJobs).where(eq(imageVariantBackfillJobs.id, jobId))
    throw error
  }

  return {
    success: true,
    jobId,
    snapshotAt: snapshotAt.toISOString(),
    totalImages: rows.length,
    maxImageId: rows.at(-1)?.id ?? 0,
    batchSize: 20,
  }
})
