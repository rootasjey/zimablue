import { db } from 'hub:db'
import { z } from 'zod'
import type { VariantType } from '~~/shared/types/image'
import { eq, and, inArray } from 'drizzle-orm'
import { blob } from 'hub:blob'
import { images } from '../../db/schema'

const bulkDeleteSchema = z.object({
  imageIds: z.array(z.number()).min(1, 'At least one image ID is required').max(50, 'Cannot delete more than 50 images at once')
})

export default eventHandler(async (event) => {
  // Require authentication
  const session = await requireUserSession(event)
  if (!session?.user) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Authentication required'
    })
  }
  
  if (session.user.role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Admin access required'
    })
  }

  // Validate request body
  const body = await readBody(event)
  const { imageIds } = await bulkDeleteSchema.parseAsync(body)

  if (!imageIds || imageIds.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'No image IDs provided'
    })
  }

  const userId = session.user.id
  const deletedImages: any[] = []
  const failedDeletes: { id: number, error: string }[] = []

  try {
    // Delete matching database rows in one statement so readers see one catalog state.
    const removed = await db.delete(images)
      .where(and(inArray(images.id, imageIds), eq(images.userId, userId)))
      .returning({ id: images.id, pathname: images.pathname, variants: images.variants })

    if (removed.length === 0) {
      throw createError({
        statusCode: 404,
        message: 'No images found or you do not have permission to delete these images',
      })
    }

    // Blob cleanup is intentionally separate from the database transaction.
    for (const image of removed) {
      let variants: VariantType[] = []
      try {
        const parsed: unknown = JSON.parse(image.variants || '[]')
        if (Array.isArray(parsed)) {
          variants = parsed.filter((variant): variant is VariantType =>
            variant !== null && typeof variant === 'object' && typeof variant.pathname === 'string',
          )
        } else {
          console.warn(`Invalid variants for image ${image.id}`)
        }
      } catch (parseError) {
        console.warn(`Failed to parse variants for image ${image.id}:`, parseError)
      }
      deletedImages.push({ id: image.id, pathname: image.pathname })
      for (const variant of variants) {
        try {
          if (variant.pathname) await blob.del(variant.pathname)
        } catch (blobError) {
          console.warn(`Failed to delete blob ${variant.pathname}:`, blobError)
        }
      }
    }

    // Check for images that weren't found or don't belong to user
    const foundImageIds = removed.map(image => image.id)
    const notFoundIds = imageIds.filter(id => !foundImageIds.includes(id))
    
    notFoundIds.forEach(id => {
      failedDeletes.push({
        id,
        error: 'Image not found or access denied'
      })
    })

    // Return results
    const successCount = deletedImages.length
    const failureCount = failedDeletes.length

    if (successCount === 0) {
      throw createError({
        statusCode: 400,
        statusMessage: 'No images could be deleted'
      })
    }

    return {
      success: true,
      message: `Successfully deleted ${successCount} image${successCount > 1 ? 's' : ''}${failureCount > 0 ? `, ${failureCount} failed` : ''}`,
      deleted: deletedImages,
      failed: failedDeletes,
      counts: {
        requested: imageIds.length,
        successful: successCount,
        failed: failureCount
      }
    }

  } catch (error) {
    console.error('Bulk delete operation failed:', error)
    
    // If it's already a createError, re-throw it
    if (error && typeof error === 'object' && 'statusCode' in error) {
      throw error
    }
    
    throw createError({
      statusCode: 500,
      statusMessage: 'Bulk delete operation failed'
    })
  }
})
