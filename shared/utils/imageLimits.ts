// Current browser-side validation cap for user-selected image uploads.
export const MAX_IMAGE_UPLOAD_BYTES = 30 * 1024 * 1024

// Preserve the existing 20 MiB AVIF guard; Cloudflare documents 20 MB without defining its byte unit.
export const MAX_CLOUDFLARE_IMAGES_INPUT_BYTES = 20 * 1024 * 1024
