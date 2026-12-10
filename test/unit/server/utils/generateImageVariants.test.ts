import { beforeEach, describe, expect, it, vi } from 'vitest'
import { blob } from 'hub:blob'
import { generateImageVariants } from '../../../../server/utils/generateImageVariants'
import type { CloudflareImagesBinding } from '../../../../server/utils/cloudflareImages'

const mockBlob = vi.hoisted(() => ({
  put: vi.fn(async (pathname: string) => ({ pathname })),
  del: vi.fn(async () => undefined),
}))

vi.mock('hub:blob', () => ({ blob: mockBlob }))

const makeImage = () => ({
  width: 100,
  height: 200,
  bitmap: { data: new Uint8Array(0), width: 100, height: 200 },
  clone() {
    return makeImage()
  },
  resize({ w }: { w: number }) {
    this.width = w
    this.height = w * 2
    return this
  },
  getBuffer: vi.fn(async () => Buffer.from([1, 2, 3])),
})

const makeFailedImagesBinding = () => {
  const transformer = {
    transform: vi.fn().mockReturnThis(),
    output: vi.fn().mockResolvedValue({
      response: () => new Response('quota exhausted', { status: 429 }),
    }),
  }
  const binding: CloudflareImagesBinding = {
    input: vi.fn().mockReturnValue(transformer),
  }
  return { binding, transformer }
}

describe('generateImageVariants AVIF failure handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keeps standard variants on upload and stops after the first AVIF failure', async () => {
    const { binding } = makeFailedImagesBinding()

    const variants = await generateImageVariants({
      image: makeImage(),
      sourceBytes: Uint8Array.from([1, 2, 3]),
      imagePrefix: 'images/preview.png',
      originalPath: 'images/preview.png/original.png',
      extension: 'png',
      mimeType: 'image/png',
      imagesBinding: binding,
    })

    expect(variants.map(variant => variant.size)).toEqual(['original', 'xxs', 'xs', 'sm', 'md', 'lg'])
    expect(binding.input).toHaveBeenCalledTimes(1)
    expect(mockBlob.put).toHaveBeenCalledTimes(5)
  })

  it('removes staged standard variants when strict backfill AVIF generation fails', async () => {
    const { binding } = makeFailedImagesBinding()

    await expect(generateImageVariants({
      image: makeImage(),
      sourceBytes: Uint8Array.from([1, 2, 3]),
      imagePrefix: 'images/preview.png/_backfill/job/token',
      originalPath: 'images/preview.png/original.png',
      extension: 'png',
      mimeType: 'image/png',
      imagesBinding: binding,
      avifFailureMode: 'throw',
      ignoreExistingPaths: true,
    })).rejects.toThrow('Cloudflare Images AVIF transformation failed with HTTP 429')

    expect(mockBlob.put).toHaveBeenCalledTimes(2)
    expect(mockBlob.del).toHaveBeenCalledTimes(2)
    expect(binding.input).toHaveBeenCalledTimes(1)
  })

  it('does not call Images for a source over 20 MB in strict mode', async () => {
    const { binding } = makeFailedImagesBinding()

    await expect(generateImageVariants({
      image: makeImage(),
      sourceBytes: new Uint8Array(20 * 1024 * 1024 + 1),
      imagePrefix: 'images/large.png/_backfill/job/token',
      originalPath: 'images/large.png/original.png',
      extension: 'png',
      mimeType: 'image/png',
      imagesBinding: binding,
      avifFailureMode: 'throw',
    })).rejects.toThrow('Source image exceeds the Cloudflare Images 20 MB limit')

    expect(mockBlob.put).not.toHaveBeenCalled()
    expect(binding.input).not.toHaveBeenCalled()
  })
})
