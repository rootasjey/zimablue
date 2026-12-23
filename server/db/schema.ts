import { sql } from 'drizzle-orm'
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

const socialAutopostPlatforms = ['x', 'bluesky', 'instagram', 'threads', 'facebook', 'pinterest'] as const

// Users table
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  email: text('email').notNull().unique(),
  password: text('password').notNull(),
  role: text('role').notNull().default('user'),
  biography: text('biography').default(''),
  job: text('job').default(''),
  language: text('language').default('en'),
  location: text('location').default(''),
  socials: text('socials').default('[]'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  emailIdx: uniqueIndex('idx_users_email').on(table.email),
  nameIdx: uniqueIndex('idx_users_name').on(table.name),
}))

// Images table
export const images = sqliteTable('images', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  i: integer('i').generatedAlwaysAs(sql`id`),
  name: text('name').notNull(),
  description: text('description').default(''),
  pathname: text('pathname').notNull(),
  slug: text('slug').notNull().unique(),
  w: integer('w').notNull().default(6),
  h: integer('h').notNull().default(6),
  x: integer('x').notNull().default(0),
  y: integer('y').notNull().default(0),
  sum: integer('sum').generatedAlwaysAs(sql`x + y`),
  sumAbs: integer('sum_abs').generatedAlwaysAs(sql`ABS(x) + ABS(y)`),
  statsViews: integer('stats_views').notNull().default(0),
  statsDownloads: integer('stats_downloads').notNull().default(0),
  statsLikes: integer('stats_likes').notNull().default(0),
  variants: text('variants').default('[]'),
  userId: integer('user_id').notNull().references(() => users.id),
  aspectGroupId: integer('aspect_group_id'),
  aspectLabel: text('aspect_label').notNull().default(''),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  slugIdx: uniqueIndex('idx_images_slug').on(table.slug),
  aspectGroupIdIdx: index('idx_images_aspect_group_id').on(table.aspectGroupId),
}))

// Tags table (normalized tags system)
export const tags = sqliteTable('tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  slug: text('slug').notNull().unique(),
  description: text('description').default(''),
  color: text('color').default('#3B82F6'),
  usageCount: integer('usage_count').notNull().default(0),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  nameIdx: index('idx_tags_name').on(table.name),
  slugIdx: index('idx_tags_slug').on(table.slug),
  usageCountIdx: index('idx_tags_usage_count').on(table.usageCount),
  createdAtIdx: index('idx_tags_created_at').on(table.createdAt),
}))

// Image Tags junction table
export const imageTags = sqliteTable('image_tags', {
  imageId: integer('image_id').notNull().references(() => images.id, { onDelete: 'cascade' }),
  tagId: integer('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  pk: index('image_tags_pk').on(table.imageId, table.tagId),
  imageIdIdx: index('idx_image_tags_image_id').on(table.imageId),
  tagIdIdx: index('idx_image_tags_tag_id').on(table.tagId),
  createdAtIdx: index('idx_image_tags_created_at').on(table.createdAt),
  tagImageIdx: index('idx_image_tags_tag_image').on(table.tagId, table.imageId),
}))

// Monotonic revision used to detect changes between tagged catalog pages.
export const catalogRevision = sqliteTable('catalog_revision', {
  id: integer('id').primaryKey(),
  revision: integer('revision').notNull().default(0),
})

// Collections table
export const collections = sqliteTable('collections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description').default(''),
  isPublic: integer('is_public', { mode: 'boolean' }).default(true),
  coverImageId: integer('cover_image_id').references(() => images.id, { onDelete: 'set null' }),
  statsViews: integer('stats_views').notNull().default(0),
  statsDownloads: integer('stats_downloads').notNull().default(0),
  statsLikes: integer('stats_likes').notNull().default(0),
  userId: integer('user_id').notNull().references(() => users.id),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  slugIdx: uniqueIndex('idx_collections_slug').on(table.slug),
}))

// Collection Images junction table
export const collectionImages = sqliteTable('collection_images', {
  collectionId: integer('collection_id').notNull().references(() => collections.id, { onDelete: 'cascade' }),
  imageId: integer('image_id').notNull().references(() => images.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  addedAt: integer('added_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  pk: index('collection_images_pk').on(table.collectionId, table.imageId),
  collectionIdIdx: index('idx_collection_images_collection_id').on(table.collectionId),
  imageIdIdx: index('idx_collection_images_image_id').on(table.imageId),
  positionIdx: index('idx_collection_images_position').on(table.collectionId, table.position),
}))

export const socialQueue = sqliteTable('social_queue', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  imageId: integer('image_id').notNull().references(() => images.id, { onDelete: 'cascade' }),
  sourceType: text('source_type').notNull().default('image'),
  sourceId: integer('source_id').notNull(),
  platform: text('platform', { enum: socialAutopostPlatforms }).notNull(),
  status: text('status', { enum: ['queued', 'processing', 'posted', 'failed'] }).notNull().default('queued'),
  scheduledFor: integer('scheduled_for', { mode: 'timestamp' }),
  position: integer('position').notNull().default(0),
  lastError: text('last_error'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  imagePlatformIdx: uniqueIndex('idx_social_queue_image_platform').on(table.imageId, table.platform),
  statusPlatformScheduledIdx: index('idx_social_queue_status_platform_scheduled').on(table.status, table.platform, table.scheduledFor),
  positionIdx: index('idx_social_queue_position').on(table.platform, table.position, table.id),
  sourceIdx: index('idx_social_queue_source').on(table.sourceType, table.sourceId),
}))

export const socialPosts = sqliteTable('social_posts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  imageId: integer('image_id').notNull().references(() => images.id, { onDelete: 'cascade' }),
  queueId: integer('queue_id').references(() => socialQueue.id, { onDelete: 'set null' }),
  sourceType: text('source_type').notNull().default('image'),
  sourceId: integer('source_id').notNull(),
  platform: text('platform', { enum: socialAutopostPlatforms }).notNull(),
  status: text('status', { enum: ['success', 'failed'] }).notNull(),
  postText: text('post_text'),
  postUrl: text('post_url'),
  externalPostId: text('external_post_id'),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  errorMessage: text('error_message'),
  postedAt: integer('posted_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  platformPostedAtIdx: index('idx_social_posts_platform_posted_at').on(table.platform, table.postedAt),
  queueIdx: index('idx_social_posts_queue_id').on(table.queueId),
  sourceIdx: index('idx_social_posts_source').on(table.sourceType, table.sourceId),
}))

// Messages table
export const messages = sqliteTable('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  senderEmail: text('sender_email').notNull(),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  read: integer('read', { mode: 'boolean' }).default(false),
  readAt: integer('read_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  readIdx: index('idx_messages_read').on(table.read),
  readCreatedAtIdx: index('idx_messages_read_created_at').on(table.read, table.createdAt),
}))

// Todos table
export const todos = sqliteTable('todos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  description: text('description').default(''),
  dueDate: integer('due_date', { mode: 'timestamp' }).notNull(),
  status: text('status', { enum: ['pending', 'in_progress', 'completed'] }).notNull().default('pending'),
  priority: text('priority', { enum: ['low', 'medium', 'high'] }).notNull().default('medium'),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  userIdIdx: index('idx_todos_user_id').on(table.userId),
  dueDateIdx: index('idx_todos_due_date').on(table.dueDate),
  statusIdx: index('idx_todos_status').on(table.status),
  priorityIdx: index('idx_todos_priority').on(table.priority),
  createdAtIdx: index('idx_todos_created_at').on(table.createdAt),
}))

// API tokens for external app authentication (mobile/desktop)
export const apiTokens = sqliteTable('api_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  lastUsedAt: integer('last_used_at', { mode: 'timestamp' }),
  expiresAt: integer('expires_at', { mode: 'timestamp' }),
  revoked: integer('revoked', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  tokenHashIdx: uniqueIndex('idx_api_tokens_token_hash').on(table.tokenHash),
  userIdIdx: index('idx_api_tokens_user_id').on(table.userId),
}))

export const passwordResetTokens = sqliteTable('password_reset_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  usedAt: integer('used_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`CURRENT_TIMESTAMP`),
}, (table) => ({
  tokenHashIdx: uniqueIndex('idx_password_reset_tokens_hash').on(table.tokenHash),
  userIdIdx: index('idx_password_reset_tokens_user_id').on(table.userId),
  expiresAtIdx: index('idx_password_reset_tokens_expires_at').on(table.expiresAt),
}))

export const imageVariantBackfillJobs = sqliteTable('image_variant_backfill_jobs', {
  id: text('id').primaryKey(),
  snapshotAt: integer('snapshot_at', { mode: 'timestamp' }).notNull(),
  maxImageId: integer('max_image_id').notNull().default(0),
  totalImages: integer('total_images').notNull(),
  status: text('status', { enum: ['snapshotting', 'pending', 'in_progress', 'completed', 'completed_with_errors'] }).notNull().default('snapshotting'),
  lockToken: text('lock_token'),
  lockedUntil: integer('locked_until', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
})

export const imageVariantBackfillItems = sqliteTable('image_variant_backfill_items', {
  jobId: text('job_id').notNull().references(() => imageVariantBackfillJobs.id, { onDelete: 'cascade' }),
  imageId: integer('image_id').notNull(),
  expectedVariants: text('expected_variants').notNull(),
  status: text('status', { enum: ['pending', 'processing', 'completed', 'failed'] }).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
}, (table) => ({
  pk: uniqueIndex('idx_image_variant_backfill_job_image').on(table.jobId, table.imageId),
  statusIdx: index('idx_image_variant_backfill_job_status').on(table.jobId, table.status, table.imageId),
}))

// Export schema for Drizzle
export const schema = {
  users,
  images,
  tags,
  imageTags,
  catalogRevision,
  collections,
  collectionImages,
  socialQueue,
  socialPosts,
  messages,
  todos,
  apiTokens,
  passwordResetTokens,
  imageVariantBackfillJobs,
  imageVariantBackfillItems,
}
