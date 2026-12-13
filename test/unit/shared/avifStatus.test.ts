import { describe, expect, it } from 'vitest'
import { getAvifGenerationStatus } from '../../../shared/utils/avifStatus'

describe('getAvifGenerationStatus', () => {
  it('reports complete AVIF output only when all expected sizes exist', () => {
    const variants = ['xs', 'sm', 'md', 'lg'].map(size => ({ size, format: 'avif' }))

    expect(getAvifGenerationStatus('image/png', variants)).toBe('generated')
    expect(getAvifGenerationStatus('image/png', variants.slice(0, 3))).toBe('missing')
  })

  it('does not report missing AVIF for GIF images', () => {
    expect(getAvifGenerationStatus('image/gif', [])).toBe('not_applicable')
  })
})
