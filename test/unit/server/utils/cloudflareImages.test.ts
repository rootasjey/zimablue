import { describe, expect, it, vi } from 'vitest'
import { encodeAvifWithImagesBinding } from '../../../../server/utils/cloudflareImages'

describe('encodeAvifWithImagesBinding', () => {
  it('sends the source to the Images binding and returns the AVIF bytes', async () => {
    const sourceBytes = Uint8Array.from([3, 5, 8])
    const outputBytes = Uint8Array.from([13, 21, 34])
    const output = { response: () => new Response(outputBytes, { status: 200 }) }
    const transformer = {
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockResolvedValue(output),
    }
    const binding = { input: vi.fn().mockReturnValue(transformer) }

    const encoded = await encodeAvifWithImagesBinding(binding, sourceBytes, 640)
    const inputStream = binding.input.mock.calls[0]![0] as ReadableStream<Uint8Array>
    const receivedSource = new Uint8Array(await new Response(inputStream).arrayBuffer())

    expect(receivedSource).toEqual(sourceBytes)
    expect(transformer.transform).toHaveBeenCalledWith({ width: 640 })
    expect(transformer.output).toHaveBeenCalledWith({ format: 'image/avif', quality: 75 })
    expect(new Uint8Array(encoded)).toEqual(outputBytes)
  })

  it('surfaces an unsuccessful Images response', async () => {
    const transformer = {
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockResolvedValue({
        response: () => new Response('unavailable', { status: 503 }),
      }),
    }
    const binding = { input: vi.fn().mockReturnValue(transformer) }

    await expect(encodeAvifWithImagesBinding(binding, Uint8Array.from([1]), 320))
      .rejects.toThrow('Cloudflare Images AVIF transformation failed with HTTP 503')
  })
})
