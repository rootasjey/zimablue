import { db } from 'hub:db'
import { z } from 'zod'
import { Jimp } from 'jimp'
import type { VariantType } from '~~/shared/types/image'
import { and, eq, exists, gt } from 'drizzle-orm'
import { blob } from 'hub:blob'
import { imageVariantBackfillJobs, images } from '../../../../db/schema'
import { generateImageVariants } from '../../../../utils/generateImageVariants'

const extToMime = (ext: string): 'image/jpeg' | 'image/png' | 'image/gif' | 'image/bmp' | 'image/tiff' | 'image/x-ms-bmp' => {
  switch (ext.toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'png':
      return 'image/png'
    case 'gif':
      return 'image/gif'
    case 'bmp':
    case 'dib':
      return 'image/bmp'
    case 'tiff':
    case 'tif':
      return 'image/tiff'
    default:
      return 'image/jpeg'
  }
}

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  if (!session?.user || session.user.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Admin access required' })
  }

  const backfillJobId = getRequestHeader(event, 'x-image-backfill-job')
  const backfillLockToken = getRequestHeader(event, 'x-image-backfill-lock')
  if (Boolean(backfillJobId) !== Boolean(backfillLockToken)) {
    throw createError({ statusCode: 400, statusMessage: 'Incomplete backfill ownership context' })
  }
  const assertBackfillOwnership = async () => {
    if (!backfillJobId || !backfillLockToken) return
    const now = new Date()
    const owner = await db.select({ id: imageVariantBackfillJobs.id })
      .from(imageVariantBackfillJobs)
      .where(and(
        eq(imageVariantBackfillJobs.id, backfillJobId),
        eq(imageVariantBackfillJobs.lockToken, backfillLockToken),
        gt(imageVariantBackfillJobs.lockedUntil, now),
      ))
      .get()
    if (!owner) {
      throw createError({ statusCode: 409, statusMessage: 'Backfill job lease was lost' })
    }
  }
  await assertBackfillOwnership()

  const { id } = await getValidatedRouterParams(event, z.object({ id: z.string().min(1) }).parse)

  // Fetch image row
  const imageRow = await db.select()
    .from(images)
    .where(eq(images.id, Number(id)))
    .get()
    
  if (!imageRow) {
    throw createError({ statusCode: 404, statusMessage: 'Image not found' })
  }

  let variants: VariantType[] = []
  try {
    const v = imageRow.variants
    variants = JSON.parse(typeof v === 'string' ? v : '[]')
  } catch {
    variants = []
  }

  // Only regenerate from the original so no stored derivative is overwritten
  // while it is still being used as the source.
  const original = variants.find(v => v.size === 'original')
  if (!original?.pathname) {
    throw createError({ statusCode: 404, statusMessage: 'Original image is unavailable for regeneration' })
  }
  const sourcePath = original.pathname

  const sourceBlob = await blob.get(sourcePath)
  if (!sourceBlob) {
    throw createError({ statusCode: 404, statusMessage: 'Source blob not found' })
  }
  const buffer = Buffer.from(await sourceBlob.arrayBuffer())
  const image = await Jimp.fromBuffer(buffer)

  // Determine extension and mime from source path
  const ext = sourcePath.split('.').pop() || 'jpg'
  const mime = extToMime(ext)

  // Regenerate derivatives without re-encoding or overwriting the source blob.
  const originalPath = original?.pathname || sourcePath
  const pathForPrefix = originalPath
  const prefix = pathForPrefix.substring(0, pathForPrefix.lastIndexOf('/'))
  const variantOutputPrefix = backfillJobId && backfillLockToken
    ? `${prefix}/_backfill/${backfillJobId}/${backfillLockToken}`
    : prefix
  const newVariants: VariantType[] = await generateImageVariants({
    image,
    imagePrefix: variantOutputPrefix,
    originalPath,
    extension: ext,
    mimeType: mime,
    existingVariants: variants,
    beforeWrite: assertBackfillOwnership,
    ignoreExistingPaths: Boolean(backfillJobId),
  })

  // Update DB
  await assertBackfillOwnership()
  const updateCondition = backfillJobId && backfillLockToken
    ? and(
        eq(images.id, Number(id)),
        eq(images.variants, imageRow.variants ?? '[]'),
        exists(db.select({ id: imageVariantBackfillJobs.id })
          .from(imageVariantBackfillJobs)
          .where(and(
            eq(imageVariantBackfillJobs.id, backfillJobId),
            eq(imageVariantBackfillJobs.lockToken, backfillLockToken),
            gt(imageVariantBackfillJobs.lockedUntil, new Date()),
          ))),
      )
    : eq(images.id, Number(id))
  const updated = await db.update(images)
    .set({
      variants: JSON.stringify(newVariants),
      updatedAt: new Date()
    })
    .where(updateCondition)
    .returning()
    .get()
  if (!updated) {
    throw createError({ statusCode: 409, statusMessage: 'Image changed or backfill lease was lost before publishing variants' })
  }

  return { success: true, data: updated }
})
