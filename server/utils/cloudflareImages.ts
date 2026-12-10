import type { H3Event } from 'h3'

export interface CloudflareImagesBinding {
  input(source: ReadableStream<Uint8Array>): CloudflareImageTransformer
}

interface CloudflareImageTransformer {
  transform(options: { width: number }): CloudflareImageTransformer
  output(options: { format: 'image/avif'; quality: number }): Promise<{
    response(): Response
  }>
}

const AVIF_QUALITY = 75

export function getCloudflareImagesBinding(event: H3Event): CloudflareImagesBinding | undefined {
  const context = event.context as typeof event.context & {
    cloudflare?: { env?: { IMAGES?: CloudflareImagesBinding } }
  }

  return context.cloudflare?.env?.IMAGES
}

export async function encodeAvifWithImagesBinding(
  binding: CloudflareImagesBinding,
  sourceBytes: Uint8Array,
  width: number,
): Promise<ArrayBuffer> {
  const source = new Blob([new Uint8Array(sourceBytes)]).stream()
  const output = await binding.input(source)
    .transform({ width })
    .output({ format: 'image/avif', quality: AVIF_QUALITY })
  const response = output.response()

  if (!response.ok) {
    throw new Error(`Cloudflare Images AVIF transformation failed with HTTP ${response.status}`)
  }

  return response.arrayBuffer()
}
