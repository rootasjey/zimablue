import { db } from 'hub:db'
import { and, eq, ne } from 'drizzle-orm'
import { images } from '../../../../../db/schema'

export default eventHandler(async (event) => {
  const session = await requireUserSession(event)
  if (!isAdminSession(session)) {
    throw createError({ statusCode: 403, message: 'Forbidden' })
  }

  const { id } = getRouterParams(event)
  const currentPrimaryId = Number(id)
  if (!currentPrimaryId) throw createError({ statusCode: 400, message: 'Invalid primary image ID' })

  const body = await readBody(event)
  const { newPrimaryId } = body
  if (!newPrimaryId) throw createError({ statusCode: 400, message: 'newPrimaryId is required' })

  if (newPrimaryId === currentPrimaryId) {
    throw createError({ statusCode: 400, message: 'Cannot promote an image to be its own primary' })
  }

  // Verify the current primary exists
  const currentPrimary = await db.select().from(images).where(eq(images.id, currentPrimaryId)).get()
  if (!currentPrimary) throw createError({ statusCode: 404, message: 'Current primary image not found' })

  // Verify the new primary exists and is a variant of the current primary
  const newPrimary = await db.select().from(images).where(eq(images.id, newPrimaryId)).get()
  if (!newPrimary) throw createError({ statusCode: 404, message: 'New primary image not found' })
  if (newPrimary.aspectGroupId !== currentPrimaryId) {
    throw createError({ statusCode: 400, message: 'The new primary must be a variant of the current primary' })
  }

  // Promote the group atomically so a catalog read cannot see no primary image.
  await db.batch([
    db.update(images)
      .set({ aspectGroupId: newPrimaryId, ...(!currentPrimary.aspectLabel ? { aspectLabel: 'Portrait' } : {}) })
      .where(eq(images.id, currentPrimaryId)),
    db.update(images)
      .set({ aspectGroupId: null })
      .where(eq(images.id, newPrimaryId)),
    db.update(images)
      .set({ aspectGroupId: newPrimaryId })
      .where(and(eq(images.aspectGroupId, currentPrimaryId), ne(images.id, newPrimaryId))),
  ])

  return { success: true }
})
