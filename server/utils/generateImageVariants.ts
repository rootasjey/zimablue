import type { VariantType } from '~~/shared/types/image'
import { blob } from 'hub:blob'
import { IMAGE_SIZES, JPEG_VARIANT_QUALITY } from './images'
import { CloudflareImagesError, encodeAvifWithImagesBinding, type CloudflareImagesBinding } from './cloudflareImages'
import { MAX_CLOUDFLARE_IMAGES_INPUT_BYTES } from '../../shared/utils/imageLimits'

const AVIF_SIZES = new Set(['xs', 'sm', 'md', 'lg'])

interface JimpImageLike {
  bitmap: { data: Uint8Array; width: number; height: number }
  width: number
  height: number
  clone(): JimpImageLike
  resize(options: { w: number }): JimpImageLike
  getBuffer(mimeType: string, options?: { quality: number }): Promise<Buffer>
}

export async function generateImageVariants(options: {
  image: JimpImageLike
  sourceBytes: Uint8Array
  imagePrefix: string
  originalPath?: string
  extension: string
  mimeType: string
  imagesBinding?: CloudflareImagesBinding
  avifFailureMode?: 'omit' | 'throw'
  existingVariants?: VariantType[]
  beforeWrite?: () => Promise<void>
  ignoreExistingPaths?: boolean
}): Promise<VariantType[]> {
  const {
    image,
    sourceBytes,
    imagePrefix,
    originalPath,
    extension,
    mimeType,
    imagesBinding,
    avifFailureMode = 'omit',
    existingVariants = [],
    beforeWrite,
    ignoreExistingPaths = false,
  } = options
  const variants: VariantType[] = [{
    size: 'original',
    width: image.width,
    height: image.height,
    pathname: originalPath ?? `${imagePrefix}/original.${extension}`,
  }]

  const avifUnavailableReason = sourceBytes.byteLength > MAX_CLOUDFLARE_IMAGES_INPUT_BYTES
    ? `Source image exceeds the Cloudflare Images 20 MB limit (${sourceBytes.byteLength} bytes)`
    : !imagesBinding
      ? 'Cloudflare Images binding is unavailable; AVIF was not generated'
      : undefined

  if (avifUnavailableReason && avifFailureMode === 'throw' && mimeType !== 'image/gif') {
    throw new CloudflareImagesError(avifUnavailableReason)
  }
  if (avifUnavailableReason && mimeType !== 'image/gif') {
    console.warn(avifUnavailableReason)
  }

  const writtenPaths: string[] = []
  let avifGenerationFailed = false

  try {
    for (const size of IMAGE_SIZES) {
      const resized = image.clone().resize({ w: size.width })
      const existing = existingVariants.find(v => v.size === size.suffix && v.format !== 'avif')

      const variantPath = !ignoreExistingPaths && existing?.pathname
        ? existing.pathname
        : `${imagePrefix}/${size.suffix}.${extension}`

      const buffer = mimeType === 'image/jpeg'
        ? await resized.getBuffer('image/jpeg', { quality: JPEG_VARIANT_QUALITY })
        : await resized.getBuffer(mimeType as Parameters<typeof resized.getBuffer>[0])

      await beforeWrite?.()
      const response = await blob.put(variantPath, new Blob([new Uint8Array(buffer)], { type: mimeType }), {
        addRandomSuffix: false,
      })
      writtenPaths.push(response.pathname)

      variants.push({
        size: size.suffix,
        width: resized.width,
        height: resized.height,
        pathname: response.pathname,
      })

      if (!AVIF_SIZES.has(size.suffix) || mimeType === 'image/gif') continue
      if (avifUnavailableReason || avifGenerationFailed || !imagesBinding) continue

      try {
        const avifBuffer = await encodeAvifWithImagesBinding(imagesBinding, sourceBytes, size.width)
        const existingAvif = existingVariants.find(v => v.size === size.suffix && v.format === 'avif')

        const avifPath = !ignoreExistingPaths && existingAvif?.pathname
          ? existingAvif.pathname
          : `${imagePrefix}/${size.suffix}.avif`

        await beforeWrite?.()
        const avifResponse = await blob.put(avifPath, new Blob([avifBuffer], { type: 'image/avif' }), {
          addRandomSuffix: false,
        })
        writtenPaths.push(avifResponse.pathname)

        variants.push({
          size: size.suffix,
          width: resized.width,
          height: resized.height,
          pathname: avifResponse.pathname,
          format: 'avif',
        })
      } catch (error) {
        if (avifFailureMode === 'throw') {
          if (error instanceof CloudflareImagesError) throw error
          throw new CloudflareImagesError('Cloudflare Images transformation failed')
        }
        console.warn(`AVIF ${size.suffix} generation failed; keeping the standard image variant`, error)
        avifGenerationFailed = true
      }
    }

    return variants
  } catch (error) {
    await Promise.all(writtenPaths.map(path => blob.del(path).catch((cleanupError) => {
      console.warn(`Failed to clean up generated image variant ${path}`, cleanupError)
    })))
    throw error
  }
}
