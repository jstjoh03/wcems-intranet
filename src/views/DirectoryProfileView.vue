<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { ArrowLeft } from 'lucide-vue-next'
import DirectoryProfileCard from '@/components/directory/DirectoryProfileCard.vue'
import { useEmployeeDirectory } from '@/composables/useEmployeeDirectory'
import { dutyStatusFor } from '@/lib/dutyStatus'

/**
 * /directory/:id — one person's profile as its own page. On phones the
 * directory list routes here (full-screen card); on desktop the same
 * card renders beside the list, and this page serves deep links.
 */

const route = useRoute()
const router = useRouter()
const { entries, loading, ready } = useEmployeeDirectory()

const entry = computed(() => entries.value.find((e) => e.id === route.params.id) ?? null)
const onDutyNow = computed(() => entries.value.filter((e) => dutyStatusFor(e.shift).onDuty))
</script>

<template>
  <div class="dpp">
    <RouterLink to="/directory" class="dpp__back">
      <ArrowLeft :size="14" :stroke-width="2" /> Directory
    </RouterLink>

    <div v-if="!ready && loading" class="dpp__empty">Loading…</div>
    <div v-else-if="!entry" class="dpp__empty">
      This person isn't in the directory — they may have opted out or left the agency.
    </div>
    <DirectoryProfileCard
      v-else
      :entry="entry"
      :on-duty-now="onDutyNow"
      @pick="(p) => router.push(`/directory/${p.id}`)"
    />
  </div>
</template>

<style scoped>
.dpp {
  max-width: 480px;
  margin: 0 auto;
  padding: 18px 16px 80px;
}
.dpp__back {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-brand-600);
  margin-bottom: 12px;
  text-decoration: none;
}
.dpp__back:hover {
  color: var(--color-brand-700);
}
.dpp__empty {
  padding: 40px 18px;
  text-align: center;
  font-size: 13px;
  color: var(--color-muted);
  border: 1px dashed var(--color-line);
  border-radius: 12px;
}
</style>
