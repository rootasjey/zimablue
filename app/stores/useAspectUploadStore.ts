import type { Image } from '~~/shared/types/image'
import { useGridStore } from '~/stores/useGridStore'

export type AspectUploadStatus = 'uploading' | 'completed' | 'error'

export interface AspectUploadOperation {
  status: AspectUploadStatus
  fileName: string
  parentName: string
  aspectLabel: string
  message: string
  avifMissing: boolean
}

export const useAspectUploadStore = defineStore('aspect-upload', () => {
  const operation = ref<AspectUploadOperation | null>(null)
  const isUploading = computed(() => operation.value?.status === 'uploading')

  const uploadAndLink = async (file: File, parent: Image, aspectLabel: string) => {
    if (isUploading.value) return false

    operation.value = {
      status: 'uploading',
      fileName: file.name,
      parentName: parent.name,
      aspectLabel,
      message: 'Envoi et liaison en cours…',
      avifMissing: false,
    }

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('fileName', file.name)
      formData.append('type', file.type)
      formData.append('x', '0')
      formData.append('y', '0')
      formData.append('w', '4')
      formData.append('h', '6')
      formData.append('aspectGroupId', parent.id.toString())
      formData.append('aspectLabel', aspectLabel)

      const response = await $fetch<{ success?: boolean; avifStatus?: string }>('/api/images/upload', {
        method: 'POST',
        body: formData,
      })

      if (!response?.success) {
        throw new Error("L'upload ou la liaison a échoué.")
      }

      const gridStore = useGridStore()
      await gridStore.fetchGrid({ preserveOnError: true })
      const selectedImage = gridStore.selectedImage
      if (selectedImage?.id === parent.id) {
        try {
          const refreshedImage = await $fetch<Image>(`/api/images/slug/${parent.slug}`)
          if (gridStore.selectedImage === selectedImage) {
            selectedImage.aspect_variants = refreshedImage.aspect_variants
          }
        } catch (refreshError) {
          console.error('Failed to refresh the linked illustration:', refreshError)
        }
      }

      const avifMissing = response.avifStatus === 'missing'
      operation.value = {
        status: 'completed',
        fileName: file.name,
        parentName: parent.name,
        aspectLabel,
        message: avifMissing
          ? 'Variante liée. La version AVIF n’a pas été générée.'
          : 'Variante envoyée et liée avec succès.',
        avifMissing,
      }
      return true
    } catch (error) {
      console.error('Aspect variant upload failed:', error)
      operation.value = {
        status: 'error',
        fileName: file.name,
        parentName: parent.name,
        aspectLabel,
        message: error instanceof Error && error.message
          ? error.message
          : "Échec de l'envoi ou de la liaison de la variante.",
        avifMissing: false,
      }
      return false
    }
  }

  const dismiss = () => {
    if (!isUploading.value) operation.value = null
  }

  return { operation, isUploading, uploadAndLink, dismiss }
})
