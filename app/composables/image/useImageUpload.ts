import { useUploadProgress } from './useUploadProgress'
import { MAX_IMAGE_UPLOAD_BYTES } from '~~/shared/utils/imageLimits'

export const useImageUpload = () => {
  const { loggedIn } = useUserSession()
  const { toast } = useToast()
  const { showErrorToast } = useErrorToast()
  const gridStore = useGridStore()
  const uploadProgressTracker = useUploadProgress()

  // Reactive state
  const isDragging = ref(false)
  const isUploading = computed(() => uploadProgressTracker.isUploading.value)
  const uploadProgress = computed(() => uploadProgressTracker.currentSession.value?.overallProgress || 0)
  const currentUploadSession = computed(() => uploadProgressTracker.currentSession.value)
  
  // Internal drag counter to handle nested drag events
  let dragCounter = 0

  // File input refs (shared across app via useState)
  const fileInput = useState<HTMLInputElement | undefined>('upload-file-input', () => undefined)
  const replacementFileInput = useState<HTMLInputElement | undefined>('upload-replacement-file-input', () => undefined)

  const validateFile = (file: File): boolean => {
    if (!file.type.startsWith('image/')) {
      toast({
        title: 'Invalid File Type',
        description: 'Please select only image files.',
        toast: 'soft-warning',
        showProgress: true,
      })
      return false
    }

    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      toast({
        title: 'File Too Large',
        description: 'Select files up to 30 MiB. AVIF has a 20 MB Cloudflare limit; GIFs are excluded. Larger uploads keep standard variants.',
        toast: 'soft-warning',
        showProgress: true,
      })
      return false
    }

    return true
  }

  const checkAuth = (): boolean => {
    if (!loggedIn.value) {
      toast({
        showProgress: true,
        title: 'Login Required',
        description: 'You must be logged in to upload images.',
        toast: 'soft-warning',
      })
      return false
    }

    const { user } = useUserSession()
    if (user.value?.role !== 'admin') {
      toast({
        showProgress: true,
        title: 'Admin Access Required',
        description: 'Only administrators can upload images.',
        toast: 'soft-warning',
      })
      return false
    }

    return true
  }

  // Read files from a DataTransfer, recursively extracting files from directories
  const readFilesFromDataTransfer = async (dataTransfer: DataTransfer): Promise<File[]> => {
    const files: File[] = []

    if (dataTransfer.items?.length) {
      const entries = Array.from(dataTransfer.items)
        .map(item => item.webkitGetAsEntry?.())
        .filter(Boolean) as FileSystemEntry[]

      for (const entry of entries) {
        const extracted = await readEntry(entry)
        files.push(...extracted)
      }
    }

    // Fallback: if items API didn't yield files, use dataTransfer.files directly
    if (files.length === 0 && dataTransfer.files.length > 0) {
      files.push(...Array.from(dataTransfer.files))
    }

    return files
  }

  async function readEntry(entry: FileSystemEntry): Promise<File[]> {
    if (entry.isFile) {
      const file = await fileFromEntry(entry as FileSystemFileEntry)
      return file ? [file] : []
    }
    if (entry.isDirectory) {
      return readDirectory(entry as FileSystemDirectoryEntry)
    }
    return []
  }

  function fileFromEntry(entry: FileSystemFileEntry): Promise<File | null> {
    return new Promise(resolve => {
      entry.file(file => resolve(file), () => resolve(null))
    })
  }

  async function readDirectory(entry: FileSystemDirectoryEntry): Promise<File[]> {
    const reader = entry.createReader()
    const allFiles: File[] = []
    let entries: FileSystemEntry[] = []

    do {
      entries = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject)
      })
      for (const child of entries) {
        const childFiles = await readEntry(child)
        allFiles.push(...childFiles)
      }
    } while (entries.length > 0)

    return allFiles
  }

  // Drag and drop handlers
  const handleDragEnter = (e: DragEvent) => {
    e.preventDefault()
    if (!e.dataTransfer?.types.includes('Files')) return
    dragCounter++
    isDragging.value = true
  }

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault()
  }

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault()
    dragCounter--
    if (dragCounter === 0) {
      isDragging.value = false
    }
  }

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault()
    isDragging.value = false
    dragCounter = 0

    if (!e.dataTransfer) return

    if (!checkAuth()) return

    const allFiles = await readFilesFromDataTransfer(e.dataTransfer)

    const files = allFiles.filter(file => 
      file.type.startsWith('image/') && validateFile(file)
    )

    if (files.length === 0) {
      toast({
        title: 'No Valid Files',
        description: 'No valid image files were found.',
        toast: 'soft-warning',
        showProgress: true,
      })
      return
    }

    await uploadFiles(files)
  }

  // File input handlers
  const triggerFileUpload = () => {
    if (!checkAuth()) return
    fileInput.value?.click()
  }

  const handleFileSelect = async (event: Event) => {
    if (!checkAuth()) return

    const input = event.target as HTMLInputElement
    if (!input.files?.length) return

    const files = Array.from(input.files).filter(validateFile)
    
    if (files.length === 0) return

    await uploadFiles(files)
    input.value = '' // Reset input
  }

  const handleReplaceFileSelect = async (event: Event) => {
    const input = event.target as HTMLInputElement
    if (!input.files?.length) return

    const file = input.files[0]
    const imageToReplace = gridStore.selectedImage

    if (!imageToReplace) {
      toast({
        title: 'No Image Selected',
        description: 'Please select an image to replace.',
        toast: 'soft-warning',
        showProgress: true,
      })
      return
    }

    if (!file || !validateFile(file)) return

    await replaceImage(file, imageToReplace.id)
    input.value = '' // Reset input
  }

  // Core upload logic
  const uploadFiles = async (files: File[]) => {
    if (!checkAuth()) return

    // Start upload session
    const sessionId = uploadProgressTracker.startUploadSession(files)

    try {
      // Create mapping between grid store file IDs and progress tracker file IDs
      const fileIdMapping = new Map<string, string>()

      const uploadResults = await gridStore.uploadImages(
        files,
        // onProgress callback
        (gridFileId: string, progress: number) => {
          // Map grid store file ID to progress tracker file ID
          let progressFileId = fileIdMapping.get(gridFileId)
          if (!progressFileId) {
            // Extract file index from grid file ID and map to progress tracker format
            const parts = gridFileId.split('_')
            const fileIndex = parts[1] ? parseInt(parts[1]) : 0
            progressFileId = `${sessionId}_file_${fileIndex}`
            fileIdMapping.set(gridFileId, progressFileId)
          }
          uploadProgressTracker.updateFileProgress(progressFileId, progress, 'uploading')
        },
        // onFileComplete callback
        (gridFileId: string, result: any) => {
          const progressFileId = fileIdMapping.get(gridFileId)
          if (progressFileId) {
            uploadProgressTracker.completeFile(progressFileId, result)
          }
        },
        // onFileError callback
        (gridFileId: string, error: string) => {
          const progressFileId = fileIdMapping.get(gridFileId)
          if (progressFileId) {
            uploadProgressTracker.failFile(progressFileId, error)
          }
        }
      )

      // Handle results
      const successful = uploadResults
        .filter((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled')
        .map(result => result.value)
        .filter(value => value.success)

      const missingAvifCount = successful.filter(value => value.response?.avifStatus === 'missing').length
      if (missingAvifCount > 0) {
        toast({
          title: 'Images enregistrées sans AVIF',
          description: `${missingAvifCount} image(s) enregistrée(s), mais la version AVIF n’a pas été générée.`,
          toast: 'soft-warning',
          duration: 6000,
        })
      }

      const failed = uploadResults
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(result => result.reason)

      // Add failed uploads from successful promises but failed uploads
      const failedFromSuccess = uploadResults
        .filter((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled')
        .map(result => result.value)
        .filter(value => !value.success)

      const totalFailed = failed.length + failedFromSuccess.length

      if (totalFailed > 0) {
        console.error(failedFromSuccess)
        toast({
          title: 'Upload Results',
          description: `${successful.length} uploaded, ${totalFailed} failed`,
          duration: 5000,
          showProgress: true,
          toast: 'soft-warning'
        })
      }

      // Clear session after a delay to show completion
      setTimeout(() => {
        uploadProgressTracker.clearSession()
      }, 2000)

      return { successful, failed: totalFailed }
    } catch (error) {
      console.error('Upload error:', error)
      showErrorToast(error, 'Upload Failed', 'An unexpected error occurred during upload.')

      // Clear session on error
      uploadProgressTracker.clearSession()
      throw error
    }
  }

  // Replace image
  const replaceImage = async (file: File, imageId: number) => {
    if (!checkAuth()) return

    // Start a single-file upload session for replacement
    const sessionId = uploadProgressTracker.startUploadSession([file])

    try {
      const response = await gridStore.replaceImage(file, imageId)
      uploadProgressTracker.completeFile(`${sessionId}_file_0`, { imageId })

      if (response?.avifStatus === 'missing') {
        toast({
          title: 'Image remplacée sans AVIF',
          description: 'Image enregistrée, mais la version AVIF n’a pas été générée.',
          toast: 'soft-warning',
          duration: 6000,
        })
      }

      // Clear session after a delay
      setTimeout(() => {
        uploadProgressTracker.clearSession()
      }, 1000)
    } catch (error) {
      console.error('Replace error:', error)
      uploadProgressTracker.failFile(`${sessionId}_file_0`, 'Failed to replace image')

      showErrorToast(error, 'Replace Failed', 'Failed to replace image')

      // Clear session on error
      uploadProgressTracker.clearSession()
      throw error
    }
  }

  // Cleanup function for drag events
  const resetDragState = () => {
    isDragging.value = false
    dragCounter = 0
  }

  return {
    // State
    isDragging: readonly(isDragging),
    isUploading,
    uploadProgress,
    currentUploadSession,

    // Refs
    fileInput,
    replacementFileInput,

    // Methods
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    readFilesFromDataTransfer,
    triggerFileUpload,
    handleFileSelect,
    handleReplaceFileSelect,
    uploadFiles,
    replaceImage,
    resetDragState,

    // Utilities
    validateFile,
    checkAuth,

    // Upload progress utilities
    clearUploadSession: uploadProgressTracker.clearSession,
    getUploadingFiles: uploadProgressTracker.getUploadingFiles,
    getCompletedFiles: uploadProgressTracker.getCompletedFiles,
    getFailedFiles: uploadProgressTracker.getFailedFiles,
  }
}
