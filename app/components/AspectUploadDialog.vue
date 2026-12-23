<template>
  <NDialog
    v-if="isViewportReady && isDesktop"
    :open="isOpen"
    @update:open="emit('update:isOpen', $event)"
    :show-close="false"
    :_dialog="{ class: 'w-[calc(100vw-1rem)] sm:max-w-lg' }"
  >
    <template #content>
      <div class="p-3">
        <div class="flex items-center justify-between mb-5">
          <h2 class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Upload as Aspect Variant</h2>
          <button
            aria-label="Fermer"
            class="w-8 h-8 flex items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-zinc-700 transition-colors"
            @click="emit('update:isOpen', false)"
          >
            <span class="i-ph-x text-lg" />
          </button>
        </div>
        <AspectUploadForm
          :parent-image="parentImage"
          :aspect-label="aspectLabel"
          :selected-file="selectedFile"
          :is-uploading="isUploading"
          :upload-error="uploadError"
          :is-dragging="isDragging"
          @update:aspect-label="aspectLabel = $event"
          @select-file="acceptFile"
          @drag-change="isDragging = $event"
          @close="emit('update:isOpen', false)"
          @upload="uploadAndLink"
        />
      </div>
    </template>
  </NDialog>

  <NDrawer
    v-else-if="isViewportReady"
    :open="isOpen"
    @update:open="emit('update:isOpen', $event)"
  >
    <NDrawerContent class="w-full max-w-[100vw] bottom-0 max-h-[90dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)] animate-in slide-in-from-bottom-2">
      <NDrawerHeader class="flex-row items-center justify-between pb-0">
        <div class="min-w-0">
          <NDrawerTitle>Upload as Aspect Variant</NDrawerTitle>
          <NDrawerDescription class="sr-only">
            Choisissez un fichier image et son label pour le lier à {{ parentImage?.name }}.
          </NDrawerDescription>
        </div>
        <button
          aria-label="Fermer"
          class="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-zinc-700 transition-colors"
          @click="emit('update:isOpen', false)"
        >
          <span class="i-ph-x text-lg" />
        </button>
      </NDrawerHeader>
      <AspectUploadForm
        class="p-4 pt-3"
        :parent-image="parentImage"
        :aspect-label="aspectLabel"
        :selected-file="selectedFile"
        :is-uploading="isUploading"
        :upload-error="uploadError"
        :is-dragging="isDragging"
        @update:aspect-label="aspectLabel = $event"
        @select-file="acceptFile"
        @drag-change="isDragging = $event"
        @close="emit('update:isOpen', false)"
        @upload="uploadAndLink"
      />
      <NDrawerFooter />
    </NDrawerContent>
  </NDrawer>
</template>

<script lang="ts" setup>
import type { Image } from '~~/shared/types/image'
import { useAspectUploadStore } from '~/stores/useAspectUploadStore'
import { MAX_IMAGE_UPLOAD_BYTES } from '~~/shared/utils/imageLimits'

interface Props {
  isOpen: boolean
  parentImage: Image | null
}

interface Emits {
  (e: 'update:isOpen', value: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const aspectUploadStore = useAspectUploadStore()
const isUploading = computed(() => aspectUploadStore.isUploading)

const aspectLabel = ref('Paysage')
const selectedFile = ref<File | null>(null)
const uploadError = ref('')
const isDragging = ref(false)
const isViewportReady = ref(false)
const isDesktop = ref(false)
let desktopMediaQuery: MediaQueryList | undefined

function updateViewport() {
  isDesktop.value = desktopMediaQuery?.matches ?? false
}

onMounted(() => {
  desktopMediaQuery = window.matchMedia('(min-width: 640px)')
  updateViewport()
  desktopMediaQuery.addEventListener('change', updateViewport)
  isViewportReady.value = true
})

onBeforeUnmount(() => desktopMediaQuery?.removeEventListener('change', updateViewport))

function acceptFile(file: File) {
  uploadError.value = ''
  if (!file.type.startsWith('image/')) {
    uploadError.value = 'Le fichier doit être une image.'
    return
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    uploadError.value = 'Le fichier doit faire 30 MiB ou moins.'
    return
  }
  selectedFile.value = file
}

function uploadAndLink() {
  const file = selectedFile.value
  const parent = props.parentImage
  if (!file || !parent || aspectUploadStore.isUploading) return

  uploadError.value = ''
  void aspectUploadStore.uploadAndLink(file, parent, aspectLabel.value)
  selectedFile.value = null
  emit('update:isOpen', false)
}

</script>
