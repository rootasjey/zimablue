// Current browser-side validation cap for user-selected image uploads.
export const MAX_IMAGE_UPLOAD_BYTES = 30 * 1024 * 1024

// Cloudflare documents a 20 MB input cap; use decimal bytes for a conservative guard.
export const MAX_CLOUDFLARE_IMAGES_INPUT_BYTES = 20_000_000
