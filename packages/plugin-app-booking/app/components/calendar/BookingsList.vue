<script setup lang="ts">
// Who booked and when, for the signed-in host. Works with or without Calendar.
// Ported from upstream's packages/plugin-app-booking/src/pages/booking/bookings-list.tsx.
import { confirmDestructive } from '~/utils/confirm-dialog'
import { getUserTimeZone } from '#lib/time/utils'

type Booking = {
  id: string
  eventName: string
  startsAt: string
  endsAt: string
  guestName: string
  guestEmail: string
  otherGuests: string[]
  notes: string
  status: 'confirmed' | 'cancelled'
}

const { t } = useLanguage()
const toast = useToast()
const busyId = ref<string | null>(null)

const { data, status, refresh } = useAsyncData('booking-bookings', () => api<{ bookings: Booking[] }>('/api/booking/bookings'))
const bookings = computed(() => data.value?.bookings ?? [])
watch(status, (value) => {
  if (value === 'error') toast.add({ title: t('booking.bookingsLoadFailed'), color: 'error' })
})

const format = computed(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: getUserTimeZone() }))
const isUpcoming = (booking: Booking) => new Date(booking.endsAt) > new Date()

async function cancel(booking: Booking) {
  if (!(await confirmDestructive(t('booking.cancelBookingConfirm', { name: booking.guestName })))) return
  busyId.value = booking.id
  try {
    await api(`/api/booking/bookings?id=${encodeURIComponent(booking.id)}`, { method: 'DELETE' })
    await refresh()
  } catch {
    toast.add({ title: t('booking.cancelBookingFailed'), color: 'error' })
  } finally {
    busyId.value = null
  }
}
</script>

<template>
  <section :aria-label="t('booking.bookings')" class="mx-auto w-full max-w-5xl space-y-3 pt-8 pb-24">
    <div>
      <h2 class="text-base font-semibold text-highlighted">
        {{ t('booking.bookings') }}
      </h2>
      <p class="text-sm text-muted">
        {{ t('booking.bookingsHint') }}
      </p>
    </div>
    <USkeleton v-if="status === 'pending' && !data" class="h-16 w-full" />
    <UEmpty v-else-if="bookings.length === 0" variant="outline" icon="i-lucide-calendar-check" :description="t('booking.bookingsNone')" />
    <UCard v-else :ui="{ body: 'p-0 sm:p-0' }">
      <ul class="divide-y divide-default">
        <li v-for="booking in bookings" :key="booking.id" class="flex flex-wrap items-center gap-3 px-4 py-3">
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-highlighted">
              {{ booking.guestName }} <span class="font-normal text-muted">({{ booking.guestEmail }})</span>
            </p>
            <p class="text-sm text-muted">
              {{ booking.eventName }} · {{ format.format(new Date(booking.startsAt)) }}
            </p>
            <p v-if="booking.otherGuests.length" class="text-xs text-muted">
              {{ t('booking.bookingsOtherGuests', { guests: booking.otherGuests.join(', ') }) }}
            </p>
            <p v-if="booking.notes" class="line-clamp-2 text-xs whitespace-pre-wrap text-muted">
              {{ booking.notes }}
            </p>
          </div>
          <UBadge v-if="booking.status === 'cancelled'" color="neutral" variant="subtle" :label="t('booking.bookingCancelled')" />
          <UButton
            v-else-if="isUpcoming(booking)"
            color="neutral"
            variant="outline"
            size="sm"
            :loading="busyId === booking.id"
            :label="t('booking.cancelBooking')"
            @click="cancel(booking)"
          />
        </li>
      </ul>
    </UCard>
  </section>
</template>
