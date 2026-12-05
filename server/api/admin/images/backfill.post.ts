import { db } from 'hub:db'
import { asc, eq } from 'drizzle-orm'
import { images, imageVariantBackfillItems, imageVariantBackfillJobs } from '../../../db/schema'
import { IMAGE_SIZES } from '../../../utils/images'

const D1_MAX_PARAMETERS = 100
// Drizzle binds jobId, imageId, expectedVariants, status, and attempts per row.
const PARAMETERS_PER_ITEM = 5
const SNAPSHOT_CHUNK_SIZE = Math.floor(D1_MAX_PARAMETERS / PARAMETERS_PER_ITEM)

function getOriginalPath(variantsJson: string | null): string | undefined {
  try {
    const variants = JSON.parse(variantsJson || '[]') as Array<{ size?: string, pathname?: string }>
    return variants.find(variant => variant.size === 'original')?.pathname
  } catch {
    return undefined
  }
}

function expectedVariants(originalPath?: string): string[] {
  if (!originalPath) return []
  const extension = originalPath.split('.').pop()?.toLowerCase()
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
  const rows = await db.select({ id: images.id, variants: images.variants })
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
    for (let offset = 0; offset < rows.length; offset += SNAPSHOT_CHUNK_SIZE) {
      const values = rows.slice(offset, offset + SNAPSHOT_CHUNK_SIZE).map((row) => ({
        jobId,
        imageId: row.id,
        expectedVariants: JSON.stringify(expectedVariants(getOriginalPath(row.variants))),
      }))
      
      if (values.length) await db.insert(imageVariantBackfillItems).values(values)
    }

    await db.update(imageVariantBackfillJobs)
      .set({ status: rows.length ? 'pending' : 'completed', updatedAt: new Date() })
      .where(eq(imageVariantBackfillJobs.id, jobId))

    if (rows.length) {
      const firstItem = await db.select({ updatedAt: imageVariantBackfillItems.updatedAt })
        .from(imageVariantBackfillItems)
        .where(eq(imageVariantBackfillItems.jobId, jobId))
        .get()
      
      if (!firstItem || !(firstItem.updatedAt instanceof Date) || Number.isNaN(firstItem.updatedAt.getTime())) {
        throw new Error('Backfill snapshot timestamps could not be read as valid dates')
      }
    }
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
