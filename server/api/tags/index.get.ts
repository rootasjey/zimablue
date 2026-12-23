import { db } from 'hub:db'
import { asc, desc, count, like, or, sql } from 'drizzle-orm'
import { tags } from '../../db/schema'
import { computePagination } from '../../utils/api-response'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const searchTerm = String(query.query || '')
  const limitValue = Number(query.limit)
  const offsetValue = Number(query.offset)
  const limit = Number.isFinite(limitValue) && limitValue > 0 ? Math.max(1, Math.min(Math.floor(limitValue), 100)) : 50
  const offset = Number.isFinite(offsetValue) && offsetValue > 0 ? Math.floor(offsetValue) : 0
  const sortBy = String(query.sort_by || 'usage_count')
  const sortOrder = String(query.sort_order || 'desc')
  const sortColumn = sortBy === 'name' ? tags.name
    : sortBy === 'created_at' ? tags.createdAt
    : tags.usageCount
  const sort = sortOrder === 'asc' ? asc(sortColumn) : desc(sortColumn)
  const pattern = `%${searchTerm}%`
  const filter = searchTerm.trim() ? or(like(tags.name, pattern), like(tags.description, pattern)) : undefined

  const countResult = await db.select({ total: count() }).from(tags).where(filter).get()
  const total = countResult?.total ?? 0
  // SQL expressions preserve the existing raw timestamp representation.
  const result = await db.select({
    id: tags.id, name: tags.name, slug: tags.slug, description: tags.description,
    color: tags.color, usage_count: tags.usageCount,
    created_at: sql<string | number>`${tags.createdAt}`,
    updated_at: sql<string | number>`${tags.updatedAt}`,
  }).from(tags).where(filter).orderBy(sort, asc(tags.name)).limit(limit).offset(offset).all()

  return { success: true, data: result, pagination: computePagination(total, limit, offset) }
})
