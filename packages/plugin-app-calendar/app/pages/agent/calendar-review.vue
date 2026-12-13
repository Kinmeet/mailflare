<script setup lang="ts">
// Confirms a calendar change the assistant proposed (delete or update events).
// Ported from legacy/src/app/(dashboard)/agent/calendar-review/page.tsx.
definePageMeta({ layout: 'dashboard' })

type Preview = {
  action: 'create' | 'delete' | 'update'
  events: { id: string, title: string, repeats: boolean, startsAt: string }[]
  changes: Record<string, unknown>[] | null
}

const { t } = useLanguage()
useHead({ title: () => t('agent.calendarReview.title') })
const route = useRoute()
const router = useRouter()
const token = computed(() => typeof route.query.token === 'string' ? route.query.token : '')
const done = ref(false)
const busy = ref(false)

const { data: preview, error: loadError } = useApi<Preview>(() => `/api/agent/calendar-confirmation?token=${encodeURIComponent(token.value)}`)
const confirmError = ref<string | null>(null)
const error = computed(() => confirmError.value ?? (loadError.value ? apiErrorMessage(loadError.value, t('agent.calendarReview.loadFailed')) : null))

async function confirm() {
  busy.value = true
  try {
    await api('/api/agent/calendar-confirmation', { method: 'POST', body: { token: token.value } })
    done.value = true
  } catch (cause) {
    confirmError.value = cause instanceof Error && cause.message ? cause.message : t('agent.calendarReview.failed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UDashboardPanel id="agent-calendar-review">
    <template #header>
      <AppNavbar :title="t('agent.calendarReview.title')">
        <template #right>
          <UButton color="neutral" variant="ghost" icon="i-lucide-arrow-left" to="/calendar" :label="t('account.calendar')" />
        </template>
      </AppNavbar>
    </template>
    <template #body>
      <div class="mx-auto w-full max-w-3xl">
        <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" role="alert" />
        <p v-if="!error && !preview">{{ t('agent.calendarReview.loading') }}</p>
        <p v-if="done">{{ t('agent.calendarReview.done') }}</p>
        <template v-if="preview && !done">
          <p>{{ preview.action === 'delete' ? t('agent.calendarReview.deleteIntro') : t('agent.calendarReview.updateIntro') }}</p>
          <ul class="mt-2 list-disc pl-6">
            <li v-for="event in preview.events" :key="event.id">
              {{ event.title }} · {{ new Date(event.startsAt).toLocaleString() }}{{ event.repeats ? ` · ${t('agent.calendarReview.repeats')}` : '' }}
            </li>
          </ul>
          <pre v-if="preview.changes" class="mt-4 overflow-x-auto rounded bg-muted p-3 text-xs">{{ JSON.stringify(preview.changes, null, 2) }}</pre>
          <div class="mt-6 flex gap-2">
            <UButton
              :color="preview.action === 'delete' ? 'error' : 'primary'"
              :loading="busy"
              :label="preview.action === 'delete' ? t('agent.calendarReview.confirmDelete') : t('agent.calendarReview.confirmUpdate')"
              @click="confirm()"
            />
            <UButton color="neutral" variant="outline" :label="t('agent.calendarReview.cancel')" @click="router.back()" />
          </div>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
