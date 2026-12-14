<script setup lang="ts">
// Actions on the selected rows: trash, move to a folder (or a new one), restore, delete forever.
// Ported from legacy/src/app/(drive)/drive-bulk-actions.tsx. Fork: the move menu can also send items to a
// shared drive, or between drives; the server decides who may take items out of the tree they are in.
import { confirmDestructive } from '~/utils/confirm-dialog'
import type { DriveItemDto } from '@mailflare/plugin-sdk/host/lib/drive/types'
import type { DriveFolderNode, SharedDriveRef } from '../../types/drive/drive'
import { driveAttachmentAction, driveBulk, errorMessage, flattenDriveFolders } from '../../utils/drive/drive-utils'

const props = defineProps<{ selected: DriveItemDto[], trashView: boolean, driveId?: string | null }>()
const emit = defineEmits<{ done: [] }>()
const { t } = useLanguage()
const toast = useToast()
const folders = ref<DriveFolderNode[] | null>(null)
const name = ref('')
const busy = ref(false)
const moveOpen = ref(false)
// Fork-only: the tree the move menu shows, '' for My Drive or a shared drive's id, and the drives that can take items.
const tree = ref('')
const drives = ref<SharedDriveRef[]>([])
const treeItems = computed(() => [
  { label: t('drive.myDrive'), value: '', icon: 'i-lucide-hard-drive' },
  ...drives.value.filter(drive => drive.role !== 'view').map(drive => ({ label: drive.name, value: drive.id, icon: 'i-lucide-hard-drive' })),
])
const treeName = computed(() => treeItems.value.find(item => item.value === tree.value)?.label ?? t('drive.myDrive'))

const ids = computed(() => props.selected.map(item => item.id))
const rows = computed(() => flattenDriveFolders(folders.value ?? [], new Set(ids.value)))
const driveItems = computed(() => props.selected.filter(item => !item.source))
const attachmentIds = computed(() => props.selected.filter(item => item.source).map(item => item.id))
// Editors can trash what is shared with them; restoring and deleting forever are for the owner. Fork: editors can
// move within a shared drive, so the move menu shows whenever everything can be edited.
const ownsAll = computed(() => driveItems.value.every(item => item.role === 'owner'))
const canTrash = computed(() => driveItems.value.every(item => item.role === 'owner' || item.role === 'edit'))

async function run(task: () => Promise<number>, message: (count: number) => string) {
  busy.value = true
  try {
    const count = await task()
    toast.add({ title: message(count), color: 'success' })
    emit('done')
  } catch (error) {
    toast.add({ title: errorMessage(error, t('drive.actionFailed')), color: 'error' })
  } finally {
    busy.value = false
  }
}

/** Applies a trash action to the Drive items and the email attachments in the selection. */
async function act(action: 'trash' | 'restore' | 'delete') {
  let total = 0
  const driveIds = driveItems.value.map(item => item.id)
  if (driveIds.length) total += await driveBulk({ action, ids: driveIds })
  if (attachmentIds.value.length) total += await driveAttachmentAction(action, attachmentIds.value)
  return total
}

async function loadFolders() {
  folders.value = null
  try {
    const query = tree.value ? `?drive=${encodeURIComponent(tree.value)}` : ''
    folders.value = (await api<{ folders: DriveFolderNode[] }>(`/api/drive/folders${query}`)).folders
  } catch {
    toast.add({ title: t('drive.loadFailed'), color: 'error' })
  }
}

watch(moveOpen, async (open) => {
  if (!open) return
  name.value = ''
  tree.value = props.driveId ?? ''
  void loadFolders()
  try {
    drives.value = (await api<{ drives: SharedDriveRef[] }>('/api/drives')).drives
  } catch { /* only My Drive is offered */ }
})
watch(tree, () => {
  if (moveOpen.value) void loadFolders()
})

function move(parentId: string | null) {
  moveOpen.value = false
  const driveId = !parentId && tree.value ? tree.value : undefined
  return run(() => driveBulk({ action: 'move', ids: ids.value, parentId, ...(driveId ? { driveId } : {}) }), count => t('drive.bulkMoved', { count }))
}

async function createAndMove() {
  const folderName = name.value.trim()
  if (!folderName) return
  busy.value = true
  try {
    const data = await api<{ item?: { id: string } }>('/api/drive/items', { method: 'POST', body: { name: folderName, ...(tree.value ? { driveId: tree.value } : {}) } })
    if (!data?.item) throw new Error()
    busy.value = false
    await move(data.item.id)
  } catch (error) {
    busy.value = false
    toast.add({ title: errorMessage(error, t('drive.actionFailed')), color: 'error' })
  }
}

async function deleteForever() {
  if (await confirmDestructive(t('drive.confirmBulkDelete', { count: props.selected.length }))) void run(() => act('delete'), count => t('drive.bulkDeleted', { count }))
}
</script>

<template>
  <div class="flex flex-wrap items-center justify-end gap-1 text-sm">
    <template v-if="!trashView && canTrash">
      <UButton color="neutral" variant="ghost" class="rounded-full" icon="i-lucide-trash-2" :disabled="busy" :label="t('drive.moveToTrash')" @click="run(() => act('trash'), count => t('drive.bulkTrashed', { count }))" />
      <UPopover v-if="!attachmentIds.length && (ownsAll || driveId)" v-model:open="moveOpen" :content="{ align: 'end' }">
        <UButton color="neutral" variant="ghost" class="rounded-full" icon="i-lucide-folder-input" :disabled="busy" :label="t('drive.moveToFolder')" />
        <template #content>
          <div class="w-72 p-1.5">
            <div v-if="treeItems.length > 1" class="border-b border-default p-1.5 pb-2" @keydown.stop>
              <USelect v-model="tree" :items="treeItems" size="sm" :aria-label="t('sharedDrives.moveTo')" />
            </div>
            <form class="flex items-center gap-1 border-b border-default p-1.5 pb-2" @submit.prevent="createAndMove" @keydown.stop>
              <UIcon name="i-lucide-folder-plus" class="size-4 shrink-0 text-muted" />
              <UInput v-model="name" size="sm" class="min-w-0 flex-1" :maxlength="255" :placeholder="t('drive.newFolderPlaceholder')" :aria-label="t('drive.newFolderPlaceholder')" />
              <UButton type="submit" size="sm" :disabled="busy || !name.trim()" :title="t('drive.createAndMove')" :label="t('drive.create')" />
            </form>
            <div class="max-h-64 overflow-y-auto pt-1">
              <UButton color="neutral" variant="ghost" block icon="i-lucide-hard-drive" :label="treeName" class="justify-start" @click="move(null)" />
              <UButton
                v-for="folder in rows"
                :key="folder.id"
                color="neutral"
                variant="ghost"
                block
                icon="i-lucide-folder"
                :label="folder.name"
                :disabled="folder.disabled"
                :style="{ paddingLeft: `${10 + folder.depth * 14}px` }"
                class="justify-start"
                :ui="{ leadingIcon: 'text-amber-500' }"
                @click="move(folder.id)"
              />
              <p v-if="folders && !rows.length" class="px-2.5 py-2 text-xs text-muted">{{ t('drive.noFolders') }}</p>
            </div>
          </div>
        </template>
      </UPopover>
    </template>
    <template v-if="ownsAll && trashView">
      <UButton color="neutral" variant="ghost" class="rounded-full" icon="i-lucide-rotate-ccw" :disabled="busy" :label="t('drive.restore')" @click="run(() => act('restore'), count => t('drive.bulkRestored', { count }))" />
      <UButton color="error" variant="ghost" class="rounded-full" icon="i-lucide-x" :disabled="busy" :label="t('drive.deleteForever')" @click="deleteForever" />
    </template>
  </div>
</template>
