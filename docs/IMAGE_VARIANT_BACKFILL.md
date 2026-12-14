# Image variant backfill

The admin API supports resumable AVIF variant regeneration from a durable D1 snapshot. All routes require an admin session.

1. Create a snapshot with `POST /api/admin/images/backfill`. The response includes the immutable `jobId`, snapshot timestamp, image count, and highest image ID. Every image row is included, including aspect group members. GIF entries expect standard variants only; other supported source formats also expect AVIF `xs`, `sm`, `md`, and `lg` variants.
2. Process the next batch with `POST /api/admin/images/batch/{jobId}`. Each request handles up to 20 IDs and returns an outcome for every attempted image. Call again while `hasMore` is true.
3. Read the full manifest and summary with `GET /api/admin/images/{jobId}`. It lists expected variants, attempts, per-image status, errors, status counts, and image IDs added since the snapshot. A job with terminal failures has status `completed_with_errors`; only a job with no failed entries is `completed`.
4. Retry failures by posting `{ "retryFailed": true }` to `/api/admin/images/batch/{jobId}`. Retrying is explicit; successful entries are not regenerated again.

The job lock prevents concurrent batches and renews every minute while a variant is being generated. Each attempt writes derivatives to a unique staging path; the regeneration route validates all source and manifest expectations before a D1 update publishes those paths, and that update requires both the unchanged source row and current lease token. Loss of the lease aborts the request, and any late staging writes cannot overwrite published variants. Interrupted attempts may leave unreferenced staging blobs in R2. If a Worker invocation is interrupted, the lock expires after 15 minutes and any item left in `processing` is returned to the retry queue. Deleted images, images without an original source variant, missing source blobs, regeneration errors, and missing expected variants remain visible as failed manifest entries. Expected formats are derived from each snapshot row's original variant path.

The legacy `POST /api/admin/images/regenerate` endpoint is not suitable for this workflow because it processes the current image list as one non-resumable operation.
