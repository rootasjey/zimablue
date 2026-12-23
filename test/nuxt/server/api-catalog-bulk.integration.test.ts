import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { createApp, createError, createRouter, eventHandler, readBody, toWebHandler } from 'h3'

const state = vi.hoisted(() => ({
  db: null as unknown,
  payload: {} as unknown,
  deleteBlob: async (_path: string) => {},
}))
vi.mock('hub:db', () => ({ get db() { return state.db } }))
vi.mock('hub:blob', () => ({ blob: { del: (path: string) => state.deleteBlob(path) } }))
const client = createClient({ url: 'file::memory:' })
let request: ReturnType<typeof toWebHandler>

beforeAll(async () => {
  state.db = drizzle(client)
  for (const [name, value] of Object.entries({ eventHandler, readBody, createError })) vi.stubGlobal(name, value)
  vi.stubGlobal('requireUserSession', async () => ({ user: { role: 'admin', id: 1 } }))
  vi.stubGlobal('readMultipartFormData', async () => [{ name: 'file', data: Buffer.from(JSON.stringify(state.payload)) }])
  await client.execute('PRAGMA foreign_keys = ON')
  for (const file of ['0000_schema.sql', '0003_add_aspect_groups.sql', '0007_add_catalog_revision.sql']) {
    await client.executeMultiple(readFileSync(`server/db/migrations/${file}`, 'utf8'))
  }
  await client.execute("INSERT INTO users (id,name,email,password) VALUES (1,'Admin','a@example.test','unused')")
  const importHandler = (await import('../../../server/api/admin/import.post')).default
  const deleteHandler = (await import('../../../server/api/images/bulk-delete.post')).default
  const router = createRouter().post('/api/admin/import', importHandler).post('/api/images/bulk-delete', deleteHandler)
  request = toWebHandler(createApp().use(router))
})
beforeEach(async () => {
  await client.execute('DELETE FROM image_tags')
  await client.execute('DELETE FROM images')
  await client.execute('DELETE FROM tags')
  state.deleteBlob = async () => {}
})
afterAll(() => client.close())

const importRequest = () => request(new Request('http://localhost/api/admin/import', { method: 'POST' }))
const deleteRequest = () => request(new Request('http://localhost/api/images/bulk-delete', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ imageIds: [1, 2] }),
}))
async function count(table: 'tags' | 'images' | 'image_tags') {
  return Number((await client.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0]?.n)
}

describe('catalog bulk operations', () => {
  it('rolls back all import rows if a later association fails', async () => {
    state.payload = {
      tags: [{ id: 1, name: 'Night', slug: 'night' }],
      images: [{ id: 1, name: 'One', pathname: 'one', slug: 'one', user_id: 1 }],
      image_tags: [{ image_id: 999, tag_id: 1 }],
    }
    expect((await importRequest()).status).toBe(500)
    expect(await count('tags')).toBe(0)
    expect(await count('images')).toBe(0)
    expect(await count('image_tags')).toBe(0)
  })
  it('imports tags, images, and associations together', async () => {
    state.payload = {
      tags: [{ id: 1, name: 'Night', slug: 'night' }],
      images: [{ id: 1, name: 'One', pathname: 'one', slug: 'one', user_id: 1 }],
      image_tags: [{ image_id: 1, tag_id: 1 }],
    }
    const response = await importRequest()
    expect(response.status).toBe(200)
    expect(await count('tags')).toBe(1)
    expect(await count('images')).toBe(1)
    expect(await count('image_tags')).toBe(1)
  })
  it('rolls back the entire bulk deletion on database failure', async () => {
    await client.execute("INSERT INTO images (id,name,pathname,slug,user_id) VALUES (1,'One','one','one',1),(2,'Two','two','two',1)")
    await client.execute("CREATE TRIGGER reject_test_delete BEFORE DELETE ON images WHEN OLD.id=2 BEGIN SELECT RAISE(ABORT, 'test rejection'); END")
    const deletedBlob = vi.fn()
    state.deleteBlob = deletedBlob
    try {
      expect((await deleteRequest()).status).toBe(500)
      expect(await count('images')).toBe(2)
      expect(deletedBlob).not.toHaveBeenCalled()
    } finally {
      await client.execute('DROP TRIGGER reject_test_delete')
    }
  })
  it('commits all deletions before starting blob cleanup', async () => {
    const variants = JSON.stringify([{ pathname: 'images/one/lg.jpg' }])
    await client.execute({ sql: "INSERT INTO images (id,name,pathname,slug,user_id,variants) VALUES (1,'One','one','one',1,?),(2,'Two','two','two',1,?)", args: [variants, variants] })
    let release!: () => void
    let started!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const entered = new Promise<void>(resolve => { started = resolve })
    state.deleteBlob = async () => { started(); await blocked }
    const pending = deleteRequest()
    try {
      await entered
      expect(await count('images')).toBe(0)
    } finally {
      release()
    }
    expect((await pending).status).toBe(200)
  })
  it('continues blob cleanup when stored variants are not a list or contain invalid entries', async () => {
    await client.execute({ sql: "INSERT INTO images (id,name,pathname,slug,user_id,variants) VALUES (1,'One','one','one',1,?),(2,'Two','two','two',1,?)", args: ['null', JSON.stringify([null, {}, { pathname: 'images/two/lg.jpg' }])] })
    const deletedBlob = vi.fn(async (_path: string) => {})
    state.deleteBlob = deletedBlob
    expect((await deleteRequest()).status).toBe(200)
    expect(await count('images')).toBe(0)
    expect(deletedBlob).toHaveBeenCalledTimes(1)
    expect(deletedBlob).toHaveBeenCalledWith('images/two/lg.jpg')
  })

})
