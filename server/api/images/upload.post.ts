import { db } from 'hub:db'
import { Jimp } from 'jimp'
import { generateUniquePathname } from './utils/generateUniquePathname'
import { generateUniqueSlug } from './utils/generateUniqueSlug'
import { eq } from 'drizzle-orm'
import { blob } from 'hub:blob'
import { images } from '../../db/schema'
import type { VariantType } from '~~/shared/types/image'
import { isAllowedImageType, getFileExtension, getBaseName } from '../../utils/contact'
import { generateImageVariants } from '../../utils/generateImageVariants'
import { getCloudflareImagesBinding } from '../../utils/cloudflareImages'
import { getAvifGenerationStatus } from '~~/shared/utils/avifStatus'

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  
  if (session.user.role !== 'admin') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Admin access required'
    })
  }
  
  const userId = (session.user as any).id as number

  const formData = await readMultipartFormData(event)
  const file = formData?.find(item => item.name === 'file')?.data
  const fileName = formData?.find(item => item.name === 'fileName')?.data.toString()
  const type = formData?.find(item => item.name === 'type')?.data.toString()
  const x = formData?.find(item => item.name === 'x')?.data.toString()
  const y = formData?.find(item => item.name === 'y')?.data.toString()
  const w = formData?.find(item => item.name === 'w')?.data.toString()
  const h = formData?.find(item => item.name === 'h')?.data.toString()
  const id = formData?.find(item => item.name === 'id')?.data.toString()
  const aspectGroupId = formData?.find(item => item.name === 'aspectGroupId')?.data.toString()
  const aspectLabel = formData?.find(item => item.name === 'aspectLabel')?.data.toString()

  if (!file || !fileName || !type) {
    throw createError({
      statusCode: 400,
      message: 'Missing required fields',
    })
  }

  if (!isAllowedImageType(type)) {
    throw createError({
      statusCode: 400,
      message: 'File must be an image',
    })
  }

  const extension = getFileExtension(type)
  const baseName = getBaseName(fileName)
  const imagePrefix = await generateUniquePathname(baseName, extension || 'jpg')


  // Process the original image with Jimp
  const originalImage = await Jimp.fromBuffer(file)

  // Upload original image
  const originalBuffer = await originalImage.getBuffer(type)
  const originalBlob = new Blob([originalBuffer as any], { type })

  const originalResponse = await blob.put(`${imagePrefix}/original.${extension}`, originalBlob, {
    addRandomSuffix: false,
  })

  let generatedVariants: VariantType[]
  try {
    generatedVariants = await generateImageVariants({
      image: originalImage,
      sourceBytes: file,
      imagePrefix,
      originalPath: originalResponse.pathname,
      extension,
      mimeType: type,
      imagesBinding: getCloudflareImagesBinding(event),
    })
  } catch (error) {
    await blob.del(originalResponse.pathname).catch((cleanupError) => {
      console.warn('Failed to clean up uploaded original after variant generation failed:', cleanupError)
    })
    throw error
  }

  const slug = await generateUniqueSlug(fileName)

  // Store the image metadata in the database
  let insertResponse
  try {
    insertResponse = await db.insert(images).values({
      name: fileName,
      pathname: imagePrefix,
      x: Number(x),
      y: Number(y),
      w: Number(w),
      h: Number(h),
      slug: slug,
      userId: userId,
      variants: JSON.stringify(generatedVariants),
      aspectGroupId: aspectGroupId ? Number(aspectGroupId) : undefined,
      aspectLabel: aspectLabel ?? '',
    }).returning({ id: images.id })
  } catch (error) {
    await Promise.all(generatedVariants.map(variant => blob.del(variant.pathname).catch((cleanupError) => {
      console.warn(`Failed to clean up uploaded variant ${variant.pathname} after database insert failed:`, cleanupError)
    })))
    throw error
  }

  if (!insertResponse || insertResponse.length === 0 || !insertResponse[0]?.id) {
    await Promise.all(generatedVariants.map(variant => blob.del(variant.pathname).catch((cleanupError) => {
      console.warn(`Failed to clean up uploaded variant ${variant.pathname} after database insert failed:`, cleanupError)
    })))
    throw createError({ statusCode: 500, message: 'Failed to create image record' })
  }

  const newImageId = insertResponse[0].id

  const selectResponse = await db.select()
    .from(images)
    .where(eq(images.id, newImageId))
    .get()

  return {
    success: true,
    data: selectResponse as any,
    avifStatus: getAvifGenerationStatus(type, generatedVariants),
  }
})
