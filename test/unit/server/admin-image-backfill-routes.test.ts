import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const routesDirectory = new URL('../../../server/api/admin/images/', import.meta.url)

describe('admin image backfill routes', () => {
  it('uses the dynamic parameter name expected by the existing image routes', () => {
    const jobRoute = new URL('[id].get.ts', routesDirectory)
    const batchRoute = new URL('[id]/batch.post.ts', routesDirectory)

    expect(existsSync(jobRoute)).toBe(true)
    expect(existsSync(batchRoute)).toBe(true)
    expect(existsSync(new URL('[jobId].get.ts', routesDirectory))).toBe(false)
    expect(existsSync(new URL('[jobId]/batch.post.ts', routesDirectory))).toBe(false)
    expect(readFileSync(jobRoute, 'utf8')).toContain("getRouterParam(event, 'id')")
    expect(readFileSync(batchRoute, 'utf8')).toContain("getRouterParam(event, 'id')")
  })
})
