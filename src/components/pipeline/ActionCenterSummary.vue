<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ClipboardList, ChevronRight } from 'lucide-vue-next'
import type { PipelinePerson } from '@/types'
import { useActionQueue, fmtWhen, type ActionGroup } from '@/composables/useActionQueue'

/**
 * The hub's four-line view of the Action Center: one row per queue
 * with a count and the earliest date, linking to the full page at
 * /clinical/action-center. Replaces the old inline panel — the work
 * itself (dismissals, imports, catalog, notifications) lives on pages
 * with URLs now, not in expanding boxes.
 */

const props = defineProps<{
  people: PipelinePerson[]
}>()

const { groups, totalCount, suppressedCount } = useActionQueue(computed(() => props.people))

function groupSeverity(g: ActionGroup): 'due' | 'warn' | 'info' {
  if (g.items.some((i) => i.severity === 'due')) return 'due'
  if (g.items.some((i) => i.severity === 'warn')) return 'warn'
  return 'info'
}

function earliest(g: ActionGroup): string | null {
  const dates = g.items.map((i) => i.when).filter((w): w is string => !!w)
  return dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null
}
</script>

<template>
  <section class="acs">
    <RouterLink to="/clinical/action-center" class="acs__head">
      <ClipboardList :size="17" :stroke-width="2" class="acs__icon" />
      <span class="acs__title">Action Center</span>
      <span class="acs__count" :class="{ 'acs__count--zero': totalCount === 0 }">{{ totalCount }}</span>
      <span class="acs__open">Open <ChevronRight :size="13" :stroke-width="2.2" /></span>
    </RouterLink>
    <p v-if="totalCount === 0" class="acs__empty">Nothing needs your attention — all caught up.</p>
    <template v-else>
      <RouterLink v-for="g in groups" :key="g.key" to="/clinical/action-center" class="acs__row">
        <span class="acs__dot" :class="`acs__dot--${groupSeverity(g)}`"></span>
        <span class="acs__what">{{ g.title }} <em class="acs__hint">— {{ g.hint }}</em></span>
        <span class="acs__when">{{ earliest(g) ? `earliest ${fmtWhen(earliest(g))}` : '' }}</span>
        <span class="acs__n">{{ g.items.length }}</span>
      </RouterLink>
    </template>
    <div v-if="suppressedCount > 0" class="acs__foot">
      {{ suppressedCount }} handled or snoozed — listed on the Action Center
    </div>
  </section>
</template>

<style scoped>
.acs {
  background: var(--color-surface);
  border: 1px solid var(--color-line);
  border-radius: 14px;
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}
.acs__head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 18px;
  color: inherit;
  text-decoration: none;
}
.acs__head:hover .acs__open {
  color: var(--color-brand-700);
}
.acs__icon {
  color: var(--color-accent-700);
}
.acs__title {
  font-family: var(--font-display);
  font-size: 17px;
  color: var(--color-brand-800);
}
.acs__count {
  font-size: 11px;
  font-weight: 700;
  min-width: 22px;
  text-align: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--color-danger-50);
  color: var(--color-danger-500);
}
.acs__count--zero {
  background: var(--color-success-50);
  color: var(--color-success-500);
}
.acs__open {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-brand-600);
}
.acs__empty {
  font-size: 12.5px;
  color: var(--color-success-500);
  padding: 0 18px 14px;
}
.acs__row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 18px;
  border-top: 1px solid var(--color-line-soft);
  font-size: 12.5px;
  color: inherit;
  text-decoration: none;
}
.acs__row:hover {
  background: var(--color-surface-soft);
}
.acs__dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 999px;
}
.acs__dot--due { background: var(--color-danger-500); }
.acs__dot--warn { background: oklch(0.68 0.14 75); }
.acs__dot--info { background: var(--color-success-500); }
.acs__what {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.acs__hint {
  font-style: normal;
  font-weight: 400;
  color: var(--color-muted);
}
.acs__when {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--color-muted);
  font-variant-numeric: tabular-nums;
}
.acs__n {
  flex-shrink: 0;
  min-width: 20px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-ink);
}
.acs__foot {
  padding: 8px 18px;
  border-top: 1px solid var(--color-line-soft);
  background: var(--color-surface-soft);
  font-size: 11px;
  color: var(--color-muted);
}
@media (max-width: 560px) {
  .acs__when { display: none; }
}
</style>
