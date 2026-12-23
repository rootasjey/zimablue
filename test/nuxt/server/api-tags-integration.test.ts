import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { createApp, defineEventHandler, getQuery, toWebHandler } from 'h3'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('hub:db', () => ({ get db() { return state.db } }))

const client = createClient({ url: 'file::memory:' })
let request: ReturnType<typeof toWebHandler>

beforeAll(async () => {
  state.db = drizzle(client)
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('getQuery', getQuery)
  const handler = (await import('../../../server/api/tags/index.get')).default
  request = toWebHandler(createApp().use('/api/tags', handler))
  await client.execute(`CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, description TEXT, color TEXT, usage_count INTEGER, created_at INTEGER, updated_at INTEGER)`)
  await client.execute({ sql: 'INSERT INTO tags VALUES (?, ?, ?, ?, ?, ?, ?, ?)', args: [1, "L'été", 'summer', 'summer', '#fff', 1, 100, 100] })
  await client.execute({ sql: 'INSERT INTO tags VALUES (?, ?, ?, ?, ?, ?, ?, ?)', args: [2, 'Night', 'night', 'dark', '#000', 2, 100, 100] })
})
afterAll(() => client.close())

describe('real tag listing route', () => {
  it('treats search text containing quotes as data', async () => {
    const response = await request(new Request('http://localhost/api/tags?query=L%27%C3%A9t%C3%A9'))
    expect(response.status).toBe(200)
    const body = await response.json() as { data: { name: string }[], pagination: { total: number } }
    expect(body.data.map(tag => tag.name)).toEqual(["L'été"])
    expect(body.pagination.total).toBe(1)
  })
  it('keeps sorting and pagination behavior', async () => {
    const response = await request(new Request('http://localhost/api/tags?sort_by=name&sort_order=asc&limit=1&offset=1'))
    const body = await response.json() as { data: { name: string }[], pagination: { total: number, hasMore: boolean } }
    expect(body.data.map(tag => tag.name)).toEqual(['Night'])
    expect(body.pagination).toMatchObject({ total: 2, hasMore: false })
  })
  it('handles invalid sort keys and fractional limits safely', async () => {
    const response = await request(new Request('http://localhost/api/tags?sort_by=toString&limit=0.1'))
    expect(response.status).toBe(200)
    const body = await response.json() as { data: { name: string }[], pagination: { limit: number } }
    expect(body.data.map(tag => tag.name)).toEqual(['Night'])
    expect(body.pagination.limit).toBe(1)
  })
  it('treats SQL-like search text as a literal pattern', async () => {
    const query = encodeURIComponent("' OR 1=1 --")
    const response = await request(new Request(`http://localhost/api/tags?query=${query}`))
    expect(response.status).toBe(200)
    const body = await response.json() as { data: unknown[], pagination: { total: number } }
    expect(body.data).toEqual([])
    expect(body.pagination.total).toBe(0)
  })

})
