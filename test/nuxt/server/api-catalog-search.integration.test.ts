import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { createApp, createError, defineEventHandler, getQuery, toWebHandler } from 'h3'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('hub:db', () => ({ get db() { return state.db } }))
const client = createClient({ url: 'file::memory:' })
let imagesRequest: ReturnType<typeof toWebHandler>
let tagsRequest: ReturnType<typeof toWebHandler>

type Page = { data: { id: number, name: string, tags?: { id: number }[] }[], pagination: { total: number, limit: number, offset: number, hasMore: boolean }, revision: number }
const image = async (q: string) => imagesRequest(new Request(`http://localhost/api/search/images?${q}`))
const tag = async (q: string) => tagsRequest(new Request(`http://localhost/api/search/tags?${q}`))

beforeAll(async () => {
  state.db = drizzle(client)
  for (const [name, value] of Object.entries({ defineEventHandler, getQuery, createError })) vi.stubGlobal(name, value)
  for (const file of ['0000_schema.sql', '0003_add_aspect_groups.sql', '0007_add_catalog_revision.sql']) {
    await client.executeMultiple(readFileSync(`server/db/migrations/${file}`, 'utf8'))
  }
  await client.execute("INSERT INTO users (id,name,email,password) VALUES (1,'Admin','a@example.test','unused')")
  await client.execute("INSERT INTO tags (id,name,slug) VALUES (1,'Nuit','nuit'),(2,'Œuvre','oeuvre'),(3,'Æther','aether'),(4,'Øresund','oresund')")
  await client.execute("INSERT INTO images (id,name,description,pathname,slug,user_id,created_at,updated_at,aspect_group_id) VALUES (1,'NUIT calme','nuit','one','one',1,1700000000,1700000000,NULL),(2,'Lune','nuit profonde','two','two',1,1700000000,1700000000,NULL),(3,'Étoile','bleu','three','three',1,1700000000,1700000000,NULL),(4,'Nuit secondaire','','four','four',1,1700000000,1700000000,1),(5,'100% réel','underscore_','five','five',1,1700000000,1700000000,NULL)")
  await client.execute('INSERT INTO image_tags (image_id,tag_id) VALUES (1,1),(2,1),(3,1),(4,1),(3,2)')
  imagesRequest = toWebHandler(createApp().use('/api/search/images', (await import('../../../server/api/search/images.get')).default))
  tagsRequest = toWebHandler(createApp().use('/api/search/tags', (await import('../../../server/api/search/tags.get')).default))
})
afterAll(() => client.close())

describe('catalog search API', () => {
  it('finds and ranks names, descriptions and related tags without duplicates or aspect variants', async () => {
    const response = await image('q=nUiT&limit=2')
    expect(response.status).toBe(200)
    const first = await response.json() as Page
    expect(first.data.map(item => item.id)).toEqual([1, 2])
    expect(first.pagination).toMatchObject({ total: 3, hasMore: true })
    expect(first.data[0]?.tags?.map(t => t.id)).toContain(1)
    expect(first.data[0]).toMatchObject({ created_at: '2023-11-14T22:13:20.000Z', updated_at: '2023-11-14T22:13:20.000Z' })
    expect(first.data[0]?.tags?.[0]).toMatchObject({ created_at: expect.any(String), updated_at: expect.any(String) })
    const second = await (await image(`q=nuit&limit=2&offset=2&revision=${first.revision}`)).json() as Page
    expect(second.data.map(item => item.id)).toEqual([3])
    expect(second.pagination.hasMore).toBe(false)
  })
  it('folds accents and ligatures, treats wildcard characters literally, and accepts empty queries', async () => {
    expect(((await (await image('q=etoile')).json()) as Page).data.map(i => i.id)).toEqual([3])
    for (const [query, id] of [['oeuvre', 2], ['aether', 3], ['oresund', 4]] as const) {
      expect(((await (await tag(`q=${query}`)).json()) as Page).data.map(t => t.id)).toContain(id)
    }
    expect(((await (await image('q=%25')).json()) as Page).data.map(i => i.id)).toEqual([5])
    expect(((await (await image('q=_')).json()) as Page).data.map(i => i.id)).toEqual([5])
    expect(((await (await image('q=%20')).json()) as Page).pagination.total).toBe(0)
  })
  it('requires a revision for later pages and rejects stale revisions after content changes', async () => {
    const first = await (await image('q=nuit&limit=1')).json() as Page
    expect((await image('q=nuit&limit=1&offset=1')).status).toBe(400)
    await client.execute('UPDATE images SET stats_views=stats_views+1 WHERE id=1')
    expect((await image(`q=nuit&limit=1&offset=1&revision=${first.revision}`)).status).toBe(200)
    await client.execute("UPDATE tags SET name='Nocturne' WHERE id=1")
    const stale = await image(`q=nuit&limit=1&offset=1&revision=${first.revision}`)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ data: { code: 'CATALOG_CHANGED' } })
    expect((await tag(`q=nuit&offset=1&revision=${first.revision}`)).status).toBe(409)
  })
  it('rejects a page if the catalog changes between candidate and detail reads', async () => {
    const original = state.db as ReturnType<typeof drizzle>
    let batches = 0
    state.db = new Proxy(original, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target)
        if (property === 'batch' && typeof value === 'function') {
          return async (...args: unknown[]) => {
            batches++
            if (batches === 2) await client.execute("UPDATE images SET name='Updated during search' WHERE id=3")
            return Reflect.apply(value, target, args)
          }
        }
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    try {
      expect((await image('q=etoile')).status).toBe(409)
    } finally { state.db = original }
  })

  it('paginates tags with a stable revision', async () => {
    await client.execute("INSERT INTO tags (id,name,slug) VALUES (10,'Ocean','ocean'),(11,'Océane','oceane')")
    const first = await (await tag('q=ocea&limit=1')).json() as Page
    expect(first.pagination).toMatchObject({ total: 2, hasMore: true })
    const second = await (await tag(`q=ocea&limit=1&offset=1&revision=${first.revision}`)).json() as Page
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id)
    expect(second.pagination.hasMore).toBe(false)
  })

  it('validates paging and query length', async () => {
    expect((await tag('q=x&limit=101')).status).toBe(400)
    expect((await image('q=x&offset=-1')).status).toBe(400)
    expect((await image(`q=${'x'.repeat(101)}`)).status).toBe(400)
  })
})
