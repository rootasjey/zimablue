import { db } from 'hub:db'
import { z } from 'zod'
import { Jimp } from 'jimp'
import type { VariantType } from '~~/shared/types/image'
import { and, eq, exists, gt } from 'drizzle-orm'
import { blob } from 'hub:blob'
import { imageVariantBackfillJobs, images } from '../../../../db/schema'
import { generateImageVariants } from '../../../../utils/generateImageVariants'
import { CloudflareImagesError, getCloudflareImagesBinding } from '../../../../utils/cloudflareImages'
import { IMAGE_SIZES } from '../../../../utils/images'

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
  const manifestExpectedHeader = getRequestHeader(event, 'x-image-backfill-expected')
  if (Boolean(backfillJobId) !== Boolean(backfillLockToken)) {
    throw createError({ statusCode: 400, statusMessage: 'Incomplete backfill ownership context' })
  }
  let manifestExpectedVariants: string[] | undefined
  if (manifestExpectedHeader) {
    if (!backfillJobId || !backfillLockToken) {
      throw createError({ statusCode: 400, statusMessage: 'Expected variants require backfill ownership context' })
    }
    try {
      const parsed = JSON.parse(manifestExpectedHeader) as unknown
      if (!Array.isArray(parsed) || parsed.some(value => typeof value !== 'string')) throw new Error('Invalid expected variants')
      manifestExpectedVariants = parsed as string[]
    } catch {
      throw createError({ statusCode: 400, statusMessage: 'Invalid expected variants header' })
    }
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
    : `${prefix}/_regenerate/${crypto.randomUUID()}`
  let newVariants: VariantType[]
  try {
    newVariants = await generateImageVariants({
      image,
      sourceBytes: buffer,
      imagePrefix: variantOutputPrefix,
      originalPath,
      extension: ext,
      mimeType: mime,
      imagesBinding: getCloudflareImagesBinding(event),
      avifFailureMode: 'throw',
      existingVariants: variants,
      beforeWrite: assertBackfillOwnership,
      ignoreExistingPaths: true,
    })
  } catch (error) {
    if (error instanceof CloudflareImagesError) {
      throw createError({ statusCode: 502, statusMessage: error.message })
    }
    throw error
  }

  const cleanupNewVariants = async () => {
    const sourcePath = new Set([originalPath])
    await Promise.all(newVariants
      .filter(variant => !sourcePath.has(variant.pathname))
      .map(variant => blob.del(variant.pathname).catch((error) => {
        console.warn(`Failed to clean up unpublished image variant ${variant.pathname}:`, error)
      })))
  }

  let updated
  try {
    const extension = ext.toLowerCase()
    const standardFormat = extension === 'jpg' ? 'jpeg' : extension
    const expectedVariants = [
      ...IMAGE_SIZES.map(({ suffix }) => `${suffix}:${standardFormat}`),
      ...(mime === 'image/gif' ? [] : ['xs:avif', 'sm:avif', 'md:avif', 'lg:avif']),
      ...(manifestExpectedVariants ?? []),
    ]
    const actualVariants = new Set(newVariants.map((variant) => {
      const variantExtension = variant.pathname.split('.').pop()?.toLowerCase()
      const format = variant.format ?? (variantExtension === 'jpg' ? 'jpeg' : variantExtension)
      return `${variant.size}:${format}`
    }))
    const missingVariants = [...new Set(expectedVariants)].filter(key => !actualVariants.has(key))
    if (missingVariants.length) {
      throw createError({
        statusCode: 502,
        statusMessage: `Regeneration did not produce expected variants: ${missingVariants.join(', ')}`,
      })
    }

    // Publish only the complete new set, while preserving the previous blobs.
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
      : and(eq(images.id, Number(id)), eq(images.variants, imageRow.variants ?? '[]'))
    updated = await db.update(images)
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
  } catch (error) {
    await cleanupNewVariants()
    throw error
  }

  const publishedPaths = new Set(newVariants.map(variant => variant.pathname))
  await Promise.all(variants
    .filter(variant => variant.size !== 'original' && variant.pathname && !publishedPaths.has(variant.pathname))
    .map(variant => blob.del(variant.pathname).catch((error) => {
      console.warn(`Failed to delete superseded image variant ${variant.pathname}:`, error)
    })))

  return { success: true, data: updated }
})
