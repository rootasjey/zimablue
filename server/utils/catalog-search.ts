import { db } from 'hub:db'
import { asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { catalogRevision, images, imageTags, tags } from '../db/schema'
import { computePagination } from './api-response'
import { keysToSnake } from './case'

type Query = Record<string, unknown>
type Kind = 'images' | 'tags'

/** The same folding is applied to the query and catalog; returned text is unchanged. */
export function foldSearch(value: string): string {
  return value.toLowerCase().normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replaceAll('œ', 'oe').replaceAll('æ', 'ae').replaceAll('ø', 'o')
}

function integerParam(value: unknown, name: string, minimum: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  return parsed
}

function params(query: Query) {
  if (query.q !== undefined && typeof query.q !== 'string') throw createError({ statusCode: 400, statusMessage: 'Invalid q' })
  const q = (query.q ?? '').trim()
  if ([...q].length > 100) throw createError({ statusCode: 400, statusMessage: 'Invalid q' })
  const limit = integerParam(query.limit, 'limit', 1, 20)
  const offset = integerParam(query.offset, 'offset', 0, 0)
  const requestedRevision = query.revision === undefined ? undefined : integerParam(query.revision, 'revision', 0)
  if (limit > 100) throw createError({ statusCode: 400, statusMessage: 'Invalid limit' })
  if (offset > 0 && requestedRevision === undefined) throw createError({ statusCode: 400, statusMessage: 'Revision required for subsequent pages' })
  return { q: foldSearch(q), limit, offset, requestedRevision }
}

/** SQLite contains both epoch-second timestamps and UTC timestamp strings. */
function isoTimestamp(value: string | number | null): string | null {
  if (value === null) return null
  let date: Date
  if (typeof value === 'number' || /^-?\d+$/.test(value)) {
    const number = Number(value)
    date = new Date(Math.abs(number) < 100_000_000_000 ? number * 1000 : number)
  } else {
    const utc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value
    date = new Date(utc)
  }
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function checkRevision(actual: number | undefined, requested: number | undefined) {
  if (actual === undefined) throw createError({ statusCode: 500, statusMessage: 'Catalog revision unavailable' })
  if (requested !== undefined && actual !== requested) throw createError({ statusCode: 409, statusMessage: 'Catalog changed; restart pagination', data: { code: 'CATALOG_CHANGED' } })
  return actual
}

/** Snapshot candidate fields with revision, then verify the revision again when
 * reading the page. A changed catalog never yields a mixed page. */
export async function searchCatalog(query: Query, kind: Kind) {
  const { q, limit, offset, requestedRevision } = params(query)
  if (kind === 'tags') {
    const [revisionRows, tagRows] = await db.batch([
      db.select({ revision: catalogRevision.revision }).from(catalogRevision).where(eq(catalogRevision.id, 1)),
      db.select({ id: tags.id, name: tags.name, slug: tags.slug, color: tags.color }).from(tags),
    ])
    const revision = checkRevision(revisionRows[0]?.revision, requestedRevision)
    const matches = q ? tagRows.filter(tag => foldSearch(tag.name).includes(q)) : []
    matches.sort((a, b) => {
      const aName = foldSearch(a.name), bName = foldSearch(b.name)
      return (aName < bName ? -1 : aName > bName ? 1 : 0) || a.id - b.id
    })
    return { success: true, data: matches.slice(offset, offset + limit).map(keysToSnake), pagination: computePagination(matches.length, limit, offset), revision }
  }
  const [revisionRows, imageRows, tagRows, links] = await db.batch([
    db.select({ revision: catalogRevision.revision }).from(catalogRevision).where(eq(catalogRevision.id, 1)),
    db.select({ id: images.id, name: images.name, description: images.description }).from(images).where(isNull(images.aspectGroupId)),
    db.select({ id: tags.id, name: tags.name }).from(tags),
    db.select({ imageId: imageTags.imageId, tagId: imageTags.tagId }).from(imageTags),
  ])
  const revision = checkRevision(revisionRows[0]?.revision, requestedRevision)
  if (!q) return { success: true, data: [], pagination: computePagination(0, limit, offset), revision }
  const matches = tagRows.filter(tag => foldSearch(tag.name).includes(q))

  const matchingTagIds = new Set(matches.map(tag => tag.id))
  const matchingImageIds = new Set(links.filter(link => matchingTagIds.has(link.tagId)).map(link => link.imageId))
  const ranked = imageRows.flatMap(image => {
    const rank = foldSearch(image.name ?? '').includes(q) ? 0
      : foldSearch(image.description ?? '').includes(q) ? 1
      : matchingImageIds.has(image.id) ? 2 : -1
    return rank < 0 ? [] : [{ id: image.id, rank }]
  }).sort((a, b) => a.rank - b.rank || a.id - b.id)
  const page = ranked.slice(offset, offset + limit).map(item => item.id)
  if (!page.length) return { success: true, data: [], pagination: computePagination(ranked.length, limit, offset), revision }
  const [newRevisionRows, fullRows, fullTags] = await db.batch([
    db.select({ revision: catalogRevision.revision }).from(catalogRevision).where(eq(catalogRevision.id, 1)),
    db.select({
      id: images.id, name: images.name, description: images.description,
      pathname: images.pathname, slug: images.slug, variants: images.variants,
      w: images.w, h: images.h, x: images.x, y: images.y,
      statsViews: images.statsViews, statsDownloads: images.statsDownloads,
      statsLikes: images.statsLikes, createdAt: sql<string | number | null>`${images.createdAt}`,
      updatedAt: sql<string | number | null>`${images.updatedAt}`, userId: images.userId,
    }).from(images).where(inArray(images.id, page)),
    db.select({ imageId: imageTags.imageId, id: tags.id, name: tags.name, slug: tags.slug,
      description: tags.description, color: tags.color, usageCount: tags.usageCount,
      createdAt: sql<string | number | null>`${tags.createdAt}`,
      updatedAt: sql<string | number | null>`${tags.updatedAt}`,
    }).from(imageTags).innerJoin(tags, eq(imageTags.tagId, tags.id))
      .where(inArray(imageTags.imageId, page)).orderBy(asc(tags.name)),
  ])
  checkRevision(newRevisionRows[0]?.revision, revision)
  const tagsByImage = new Map<number, Record<string, unknown>[]>()
  for (const { imageId, ...tag } of fullTags) {
    const group = tagsByImage.get(imageId) ?? []
    group.push(keysToSnake({ ...tag, createdAt: isoTimestamp(tag.createdAt), updatedAt: isoTimestamp(tag.updatedAt) }))
    tagsByImage.set(imageId, group)
  }
  const imagesById = new Map(fullRows.map(image => [image.id, keysToSnake({ ...image,
    createdAt: isoTimestamp(image.createdAt), updatedAt: isoTimestamp(image.updatedAt), tags: tagsByImage.get(image.id) ?? [] })]))
  return { success: true, data: page.map(id => imagesById.get(id)), pagination: computePagination(ranked.length, limit, offset), revision }
}
