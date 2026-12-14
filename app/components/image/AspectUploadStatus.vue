<template>
  <section
    v-if="operation"
    role="status"
    aria-live="polite"
    class="fixed bottom-24 right-4 z-[60] w-[calc(100vw-2rem)] max-w-sm rounded-xl border border-blue-200 bg-white p-4 shadow-xl dark:border-blue-900 dark:bg-zinc-900 sm:bottom-4"
  >
    <div class="flex items-start gap-3">
      <span
        class="mt-0.5 h-5 w-5 shrink-0"
        :class="statusIcon"
        aria-hidden="true"
      />
      <div class="min-w-0 flex-1">
        <p class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{{ statusTitle }}</p>
        <p class="mt-1 break-words text-sm text-zinc-600 dark:text-zinc-300">{{ operation.message }}</p>
        <p class="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
          {{ operation.fileName }} → {{ operation.parentName }} · {{ operation.aspectLabel }}
        </p>
      </div>
      <button
        v-if="operation.status !== 'uploading'"
        type="button"
        class="shrink-0 rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        aria-label="Fermer le statut de l’envoi"
        @click="store.dismiss"
      >
        <span class="i-ph-x block h-4 w-4" aria-hidden="true" />
      </button>
    </div>
    <div v-if="operation.status === 'uploading'" class="mt-3 h-1.5 overflow-hidden rounded-full bg-blue-100 dark:bg-zinc-700">
      <div class="h-full w-1/3 animate-pulse rounded-full bg-blue-500" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { useAspectUploadStore } from '~/stores/useAspectUploadStore'

const store = useAspectUploadStore()
const operation = computed(() => store.operation)

const statusTitle = computed(() => {
  if (operation.value?.status === 'uploading') return 'Ajout de la variante en cours'
  if (operation.value?.status === 'error') return 'Échec de l’ajout de la variante'
  return operation.value?.avifMissing ? 'Variante liée avec un avertissement' : 'Variante ajoutée'
})

const statusIcon = computed(() => {
  if (operation.value?.status === 'uploading') return 'i-ph-spinner-gap animate-spin text-blue-500'
  if (operation.value?.status === 'error') return 'i-ph-warning-circle text-rose-500'
  return operation.value?.avifMissing ? 'i-ph-warning-circle text-amber-500' : 'i-ph-check-circle text-emerald-500'
})
</script>
