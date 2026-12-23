import { db } from 'hub:db'
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm'
import { catalogRevision, images, imageTags, tags } from '../db/schema'
import { computePagination } from './api-response'
import { keysToSnake } from './case'
import { pickFields } from './pick-fields'

function integerParam(value: unknown, name: string, minimum: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  }
  return parsed
}

/** Read all data for a page in one batch, so its revision and results agree. */
export async function listTaggedImages(query: Record<string, unknown>) {
  const tagId = integerParam(query.tag_id, 'tag_id', 1)
  const limit = integerParam(query.limit, 'limit', 1, 50)
  const offset = integerParam(query.offset, 'offset', 0, 0)
  if (limit > 100) throw createError({ statusCode: 400, statusMessage: 'Invalid limit' })
  const requestedRevision = query.revision === undefined ? undefined : integerParam(query.revision, 'revision', 0)
  if (offset > 0 && requestedRevision === undefined) {
    throw createError({ statusCode: 400, statusMessage: 'Revision required for subsequent pages' })
  }
  const matchingIds = db.select({ id: imageTags.imageId }).from(imageTags).where(eq(imageTags.tagId, tagId))
  const filter = and(isNull(images.aspectGroupId), inArray(images.id, matchingIds))
  const pageIds = db.select({ id: images.id }).from(images).where(filter).orderBy(asc(images.id)).limit(limit).offset(offset)
  const [revisionRows, tagRows, totalRows, imageRows, tagRowsForImages] = await db.batch([
    db.select({ revision: catalogRevision.revision }).from(catalogRevision).where(eq(catalogRevision.id, 1)),
    db.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId)),
    db.select({ total: count() }).from(images).where(filter),
    db.select({
      id: images.id, name: images.name, description: images.description,
      pathname: images.pathname, slug: images.slug, variants: images.variants,
      w: images.w, h: images.h, x: images.x, y: images.y,
      statsViews: images.statsViews, statsDownloads: images.statsDownloads,
      statsLikes: images.statsLikes, createdAt: images.createdAt, updatedAt: images.updatedAt,
      userId: images.userId,
    }).from(images).where(filter).orderBy(asc(images.id)).limit(limit).offset(offset),
    db.select({
      imageId: imageTags.imageId, id: tags.id, name: tags.name, slug: tags.slug,
      description: tags.description, color: tags.color, usageCount: tags.usageCount,
      createdAt: tags.createdAt, updatedAt: tags.updatedAt,
    }).from(imageTags).innerJoin(tags, eq(imageTags.tagId, tags.id))
      .where(inArray(imageTags.imageId, pageIds)).orderBy(asc(tags.name)),
  ])
  const revision = revisionRows[0]?.revision
  if (revision === undefined) throw createError({ statusCode: 500, statusMessage: 'Catalog revision unavailable' })
  if (!tagRows.length) throw createError({ statusCode: 404, statusMessage: 'Tag not found' })
  if (requestedRevision !== undefined && requestedRevision !== revision) {
    throw createError({ statusCode: 409, statusMessage: 'Catalog changed; restart pagination', data: { code: 'CATALOG_CHANGED' } })
  }
  const tagsByImage = new Map<number, Record<string, unknown>[]>()
  for (const { imageId, ...tag } of tagRowsForImages) {
    const group = tagsByImage.get(imageId) ?? []
    group.push(keysToSnake(tag))
    tagsByImage.set(imageId, group)
  }
  const data = imageRows.map(image => keysToSnake({ ...image, tags: tagsByImage.get(image.id) ?? [] }))
  const fields = typeof query.fields === 'string' ? query.fields : undefined
  return { success: true, data: pickFields(data, fields), pagination: computePagination(totalRows[0]?.total ?? 0, limit, offset), revision }
}
