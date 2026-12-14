<script setup lang="ts">
// Unfinished uploads count against the owner's storage, including those someone with edit access started
// in a shared folder, so the owner can see and cancel them.
// Ported from legacy/src/app/(drive)/drive-pending-uploads.tsx.
import { useEventListener } from '@vueuse/core'
import type { DrivePendingUpload } from '@mailflare/plugin-sdk/host/lib/drive/types'
import { formatDriveSize } from '@mailflare/plugin-sdk/host/lib/drive/utils'
import { authFetch } from '~/utils/auth-client'
import { DRIVE_STORAGE_EVENT } from '../../utils/drive/drive-utils'

const emit = defineEmits<{ changed: [] }>()
const { t } = useLanguage()
const uploads = ref<DrivePendingUpload[]>([])
const cancelling = ref<string | null>(null)

function load() {
  void authFetch('/api/drive/upload')
    .then(async response => response.ok ? ((await response.json()) as { uploads: DrivePendingUpload[] }).uploads : [])
    .then((next) => { uploads.value = next })
    .catch(() => undefined)
}
onMounted(load)
useEventListener(window, DRIVE_STORAGE_EVENT, load)

async function cancel(id: string) {
  cancelling.value = id
  try {
    await authFetch(`/api/drive/upload/${encodeURIComponent(id)}`, { method: 'DELETE' })
    load()
    emit('changed')
  } finally {
    cancelling.value = null
  }
}
</script>

<template>
  <section v-if="uploads.length" class="shrink-0 px-5 py-3" aria-labelledby="drive-pending-uploads">
    <h2 id="drive-pending-uploads" class="text-sm font-medium text-muted">
      {{ t('drive.pendingUploads') }}
    </h2>
    <ul class="divide-y divide-default">
      <li v-for="upload in uploads" :key="upload.id" class="flex items-center gap-3 py-2">
        <span class="min-w-0 flex-1 truncate text-sm">{{ upload.folder ? `${upload.folder} / ${upload.name}` : upload.name }}</span>
        <span class="shrink-0 text-xs text-muted">{{ formatDriveSize(upload.size) }} · {{ new Date(upload.createdAt).toLocaleString() }}</span>
        <UButton size="sm" color="neutral" variant="outline" :loading="cancelling === upload.id" :disabled="cancelling === upload.id" :label="t('common.cancel')" @click="cancel(upload.id)" />
      </li>
    </ul>
  </section>
</template>
