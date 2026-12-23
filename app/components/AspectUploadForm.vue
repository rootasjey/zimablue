<template>
  <div class="space-y-5">
    <div v-if="parentImage" class="flex items-center gap-3 p-3 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800">
      <NuxtImg
        :src="getThumbSrc(parentImage)"
        provider="hubblob"
        :alt="parentImage.name"
        class="w-12 h-12 rounded-lg object-cover flex-shrink-0 bg-stone-100 dark:bg-zinc-800"
        @error="handleImgError"
      />
      <div class="min-w-0">
        <p class="text-sm font-medium text-zinc-900 dark:text-zinc-100 break-words">Lier à : {{ parentImage.name }}</p>
        <p class="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">Le nouveau fichier sera ajouté comme variante</p>
      </div>
    </div>

    <div class="space-y-1">
      <label class="text-xs font-medium text-stone-500 dark:text-zinc-400">Label de la variante</label>
      <select
        :value="aspectLabel"
        class="w-full px-3 h-9 rounded-lg text-sm bg-stone-100 dark:bg-zinc-800 border border-stone-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:ring-2 focus:ring-indigo-500/40 transition"
        @change="$emit('update:aspectLabel', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="label in ASPECT_LABELS" :key="label" :value="label">{{ label }}</option>
      </select>
    </div>

    <div class="space-y-1">
      <label class="text-xs font-medium text-stone-500 dark:text-zinc-400">Fichier image</label>
      <div
        role="button"
        tabindex="0"
        aria-label="Choisir ou déposer un fichier image"
        class="relative border-2 border-dashed border-stone-300 dark:border-zinc-600 rounded-lg p-6 sm:p-8 text-center cursor-pointer hover:border-indigo-400 dark:hover:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
        :class="{
          'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20': isDragging,
          'opacity-50': selectedFile && !isDragging,
        }"
        @click="triggerFilePick"
        @keydown.enter.prevent="triggerFilePick"
        @keydown.space.prevent="triggerFilePick"
        @dragenter.prevent="$emit('drag-change', true)"
        @dragover.prevent="$emit('drag-change', true)"
        @dragleave.prevent="onDragLeave"
        @drop.prevent="onFileDropped"
      >
        <input
          ref="fileInputRef"
          type="file"
          accept="image/*"
          class="hidden"
          @change="onFileSelected"
        />
        <div v-if="!selectedFile" class="flex flex-col items-center justify-center">
          <span class="i-ph-upload-simple text-3xl text-stone-400 dark:text-zinc-500" />
          <p class="text-sm text-stone-500 dark:text-zinc-400">Cliquez pour choisir ou déposez un fichier</p>
          <p class="text-xs text-stone-400 dark:text-zinc-500 mt-1">JPEG, PNG, BMP, TIFF, GIF · max 30 MiB</p>
          <p class="text-xs text-stone-400 dark:text-zinc-500">AVIF conversion: Cloudflare limit 20 MB; GIFs are excluded</p>
          <p class="text-xs text-stone-400 dark:text-zinc-500">Larger uploads keep standard variants without AVIF</p>
        </div>
        <div v-else class="flex items-center justify-center gap-3">
          <span class="i-ph-check-circle text-2xl text-green-500" />
          <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate max-w-60">{{ selectedFile.name }}</span>
        </div>
      </div>
    </div>

    <div v-if="uploadError" role="alert" class="p-3 rounded-lg bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 text-sm text-rose-600 dark:text-rose-400">
      {{ uploadError }}
    </div>

    <p v-if="isUploading" class="text-sm text-blue-700 dark:text-blue-300" role="status">
      Un autre ajout de variante est en cours. Vous pourrez en lancer un nouveau lorsqu’il sera terminé.
    </p>

    <div class="flex justify-end gap-2 pt-2">
      <button
        class="px-4 h-9 rounded-lg text-sm font-medium bg-stone-100 dark:bg-zinc-800 text-stone-700 dark:text-zinc-300 hover:bg-stone-200 dark:hover:bg-zinc-700 transition-colors"
        @click="$emit('close')"
      >
        Annuler
      </button>
      <button
        class="px-4 h-9 rounded-lg text-sm font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors disabled:opacity-50 flex items-center gap-1.5"
        :disabled="!selectedFile || isUploading"
        @click="$emit('upload')"
      >
        <span v-if="isUploading" class="i-ph-spinner-gap animate-spin" />
        {{ isUploading ? 'Upload...' : 'Upload & Link' }}
      </button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { Image, VariantType } from '~~/shared/types/image'

const ASPECT_LABELS = ['Portrait', 'Paysage', 'Carré'] as const

interface Props {
  parentImage: Image | null
  aspectLabel: string
  selectedFile: File | null
  isUploading: boolean
  uploadError: string
  isDragging: boolean
}

defineProps<Props>()
const emit = defineEmits<{
  (event: 'update:aspectLabel', value: string): void
  (event: 'select-file', file: File): void
  (event: 'drag-change', value: boolean): void
  (event: 'close'): void
  (event: 'upload'): void
}>()

const fileInputRef = ref<HTMLInputElement>()

function triggerFilePick() {
  fileInputRef.value?.click()
}

function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) emitFile(file)
  input.value = ''
}

function onFileDropped(event: DragEvent) {
  emit('drag-change', false)
  const file = event.dataTransfer?.files[0]
  if (file) emitFile(file)
}

function onDragLeave(event: DragEvent) {
  const relatedTarget = event.relatedTarget
  const currentTarget = event.currentTarget
  if (!(relatedTarget instanceof Node) || !(currentTarget instanceof Element) || !currentTarget.contains(relatedTarget)) {
    emit('drag-change', false)
  }
}

function emitFile(file: File) {
  emit('select-file', file)
}

const parseVariants = (variants: string | VariantType[] | null | undefined): VariantType[] => {
  try {
    if (!variants) return []
    if (Array.isArray(variants)) return variants
    const parsed = JSON.parse(variants) as VariantType[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const getThumbSrc = (row: { variants?: string | VariantType[]; pathname?: string } | null) => {
  if (!row) return ''
  const list = parseVariants(row.variants)
  const found = list.find(v => v.size === 'xxs' || v.size === 'xs' || v.size === 'sm')
  const path = found?.pathname || row.pathname || ''
  return path.startsWith('/') ? path : `/${path}`
}

const handleImgError = (payload: string | Event) => {
  const evt = payload as Event
  const img = evt?.target as HTMLImageElement | undefined
  if (img) img.style.display = 'none'
}
</script>
