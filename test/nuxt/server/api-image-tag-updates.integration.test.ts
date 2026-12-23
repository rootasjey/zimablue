import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { createApp, createError, createRouter, defineEventHandler, getRouterParam, readBody, toWebHandler } from 'h3'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('hub:db', () => ({ get db() { return state.db } }))
const client = createClient({ url: 'file::memory:' })
let request: ReturnType<typeof toWebHandler>

beforeAll(async () => {
  state.db = drizzle(client)
  for (const [name, value] of Object.entries({ defineEventHandler, getRouterParam, readBody, createError })) vi.stubGlobal(name, value)
  vi.stubGlobal('requireUserSession', async () => ({ user: { role: 'admin' } }))
  await client.executeMultiple(readFileSync('server/db/migrations/0000_schema.sql', 'utf8'))
  await client.executeMultiple(readFileSync('server/db/migrations/0003_add_aspect_groups.sql', 'utf8'))
  await client.execute("INSERT INTO users (id,name,email,password) VALUES (1,'Admin','a@example.test','unused')")
  await client.execute("INSERT INTO images (id,name,pathname,slug,user_id,created_at,updated_at) VALUES (1,'Image','one','one',1,1700000000,1700000000)")
  await client.execute("INSERT INTO tags (id,name,slug,created_at,updated_at) VALUES (1,'Night','night',1700000000,1700000000)")
  const handler = (await import('../../../server/api/images/[id].patch')).default
  request = toWebHandler(createApp().use(createRouter().patch('/api/images/:id', handler)))
})
beforeEach(async () => {
  await client.execute('DELETE FROM image_tags')
  await client.execute('INSERT INTO image_tags (image_id,tag_id) VALUES (1,1)')
})
afterAll(() => client.close())

async function update(body: unknown) {
  return request(new Request('http://localhost/api/images/1', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
}
async function tagCount() {
  return Number((await client.execute('SELECT COUNT(*) AS n FROM image_tags WHERE image_id=1')).rows[0]?.n)
}

describe('real image tag update route', () => {
  it('removes the last tag when sent an empty list', async () => {
    const response = await update({ name: 'Image', description: '', tags: [] })
    expect(response.status).toBe(200)
    expect(await tagCount()).toBe(0)
  })
  it('keeps tags when the field is omitted', async () => {
    const response = await update({ name: 'Renamed', description: '' })
    expect(response.status).toBe(200)
    expect(await tagCount()).toBe(1)
  })
  it('rejects invalid tag input without removing existing links', async () => {
    const response = await update({ name: 'Image', description: '', tags: null })
    expect(response.status).toBe(400)
    expect(await tagCount()).toBe(1)
  })
  it('rolls back image and links if replacing a tag fails', async () => {
    await client.execute("CREATE TRIGGER reject_test_tag BEFORE INSERT ON image_tags WHEN NEW.tag_id != 1 BEGIN SELECT RAISE(ABORT, 'test rejection'); END")
    const original = (await client.execute('SELECT name FROM images WHERE id=1')).rows[0]?.name
    try {
      const response = await update({ name: 'Must roll back', description: '', tags: ['Day'] })
      expect(response.status).toBe(500)
      expect(await tagCount()).toBe(1)
      expect((await client.execute('SELECT name FROM images WHERE id=1')).rows[0]?.name).toBe(original)
    } finally {
      await client.execute('DROP TRIGGER reject_test_tag')
    }
  })

})
