import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { createApp, createError, createRouter, defineEventHandler, eventHandler, getQuery, getRouterParam, getRouterParams, readBody, toWebHandler } from 'h3'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('hub:db', () => ({ get db() { return state.db } }))
const client = createClient({ url: 'file::memory:' })
let request: ReturnType<typeof toWebHandler>
let adminRequest: ReturnType<typeof toWebHandler>

beforeAll(async () => {
  state.db = drizzle(client)
  vi.stubGlobal('requireUserSession', async () => ({ user: { role: 'admin' } }))
  vi.stubGlobal('isAdminSession', () => true)
  for (const [name, value] of Object.entries({ defineEventHandler, eventHandler, getQuery, getRouterParam, getRouterParams, readBody, createError })) vi.stubGlobal(name, value)
  for (const migration of ['0000_schema.sql', '0003_add_aspect_groups.sql', '0007_add_catalog_revision.sql']) {
    await client.executeMultiple(readFileSync(`server/db/migrations/${migration}`, 'utf8'))
  }
  await client.execute("INSERT INTO users (id,name,email,password) VALUES (1,'Admin','a@example.test','unused')")
  await client.execute("INSERT INTO tags (id,name,slug,created_at,updated_at) VALUES (1,'Night','night',1700000000,1700000000), (2,'Day','day',1700000000,1700000000), (3,'Empty','empty',1700000000,1700000000)")
  await client.execute("INSERT INTO images (id,name,pathname,slug,user_id,created_at,updated_at,aspect_group_id) VALUES (1,'One','one','one',1,1700000000,1700000000,NULL), (2,'Two','two','two',1,1700000000,1700000000,NULL), (3,'Variant','variant','variant',1,1700000000,1700000000,1)")
  await client.execute('INSERT INTO image_tags (image_id,tag_id) VALUES (1,1),(1,2),(2,1),(3,1)')
  const handler = (await import('../../../server/api/images/index.get')).default
  request = toWebHandler(createApp().use('/api/images', handler))
  const deleteTag = (await import('../../../server/api/tags/[id].delete')).default
  const promote = (await import('../../../server/api/admin/images/[id]/aspect-variants/promote.post')).default
  const router = createRouter().delete('/api/tags/:id', deleteTag).post('/api/admin/images/:id/promote', promote)
  adminRequest = toWebHandler(createApp().use(router))
})
afterAll(() => client.close())

type Page = { data: { id: number, tags: { id: number }[] }[], pagination: { total: number, hasMore: boolean }, revision: number }
async function get(query: string) { return request(new Request(`http://localhost/api/images?${query}`)) }

describe('real tagged images API', () => {
  it('returns stable pages with all image tags and the same revision', async () => {
    const first = await get('tag_id=1&limit=1')
    expect(first.status).toBe(200)
    const page = await first.json() as Page
    expect(page.data.map(item => item.id)).toEqual([1])
    expect(page.data[0]?.tags.map(tag => tag.id).sort()).toEqual([1, 2])
    expect(page.pagination).toMatchObject({ total: 2, hasMore: true })
    const second = await get(`tag_id=1&limit=1&offset=1&revision=${page.revision}`)
    expect(second.status).toBe(200)
    const next = await second.json() as Page
    expect(next.data.map(item => item.id)).toEqual([2])
    expect(next.revision).toBe(page.revision)
    expect(next.pagination.hasMore).toBe(false)
  })
  it('rejects invalid parameters and distinguishes missing and empty tags', async () => {
    expect((await get('tag_id=0')).status).toBe(400)
    expect((await get('tag_id=1&offset=1')).status).toBe(400)
    expect((await get('tag_id=999')).status).toBe(404)
    const empty = await get('tag_id=3')
    expect(empty.status).toBe(200)
    expect((await empty.json() as Page).data).toEqual([])
  })
  it('ignores view counters but invalidates pages after content changes', async () => {
    const original = await (await get('tag_id=1&limit=1')).json() as Page
    await client.execute('UPDATE images SET stats_views=stats_views+1 WHERE id=1')
    expect((await get(`tag_id=1&limit=1&offset=1&revision=${original.revision}`)).status).toBe(200)
    await client.execute("UPDATE images SET name='Updated' WHERE id=1")
    expect((await get(`tag_id=1&limit=1&offset=1&revision=${original.revision}`)).status).toBe(409)
  })
  it('rejects an outdated revision after an association changes', async () => {
    const original = await (await get('tag_id=1&limit=1')).json() as Page
    await client.execute('DELETE FROM image_tags WHERE image_id=2 AND tag_id=1')
    const stale = await get(`tag_id=1&limit=1&offset=1&revision=${original.revision}`)
    expect(stale.status).toBe(409)
    const refreshed = await (await get('tag_id=1')).json() as Page
    expect(refreshed.data.map(item => item.id)).toEqual([1])
    expect(refreshed.revision).toBeGreaterThan(original.revision)
  })
  it('preserves the unfiltered paginated response', async () => {
    const response = await get('limit=1&offset=0')
    expect(response.status).toBe(200)
    const body = await response.json() as { data: unknown[], pagination: { total: number }, revision?: number }
    expect(body.data).toHaveLength(1)
    expect(body.pagination.total).toBe(2)
    expect(body.revision).toBeUndefined()
  })
  it('deletes a tag and its associations together', async () => {
    const response = await adminRequest(new Request('http://localhost/api/tags/2?force=true', { method: 'DELETE' }))
    expect(response.status).toBe(200)
    expect((await get('tag_id=2')).status).toBe(404)
    expect(Number((await client.execute('SELECT COUNT(*) AS n FROM image_tags WHERE tag_id=2')).rows[0]?.n)).toBe(0)
  })
  it('rolls back a failed promotion and promotes the whole group atomically', async () => {
    await client.execute("CREATE TRIGGER reject_promotion BEFORE UPDATE OF aspect_group_id ON images WHEN OLD.id=3 BEGIN SELECT RAISE(ABORT, 'test rejection'); END")
    const promote = () => adminRequest(new Request('http://localhost/api/admin/images/1/promote', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ newPrimaryId: 3 }),
    }))
    try {
      expect((await promote()).status).toBe(500)
      expect((await client.execute('SELECT aspect_group_id FROM images WHERE id=1')).rows[0]?.aspect_group_id).toBeNull()
    } finally {
      await client.execute('DROP TRIGGER reject_promotion')
    }
    expect((await promote()).status).toBe(200)
    expect((await client.execute('SELECT aspect_group_id FROM images WHERE id=1')).rows[0]?.aspect_group_id).toBe(3)
    expect((await client.execute('SELECT aspect_group_id FROM images WHERE id=3')).rows[0]?.aspect_group_id).toBeNull()
  })

})
