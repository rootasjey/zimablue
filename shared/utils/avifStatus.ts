export type AvifGenerationStatus = 'generated' | 'missing' | 'not_applicable'

const EXPECTED_AVIF_SIZES = ['xs', 'sm', 'md', 'lg']

export function getAvifGenerationStatus(
  mimeType: string,
  variants: Array<{ size: string, format?: string }>,
): AvifGenerationStatus {
  if (mimeType === 'image/gif') return 'not_applicable'

  const generatedSizes = new Set(
    variants.filter(variant => variant.format === 'avif').map(variant => variant.size),
  )

  return EXPECTED_AVIF_SIZES.every(size => generatedSizes.has(size))
    ? 'generated'
    : 'missing'
}
