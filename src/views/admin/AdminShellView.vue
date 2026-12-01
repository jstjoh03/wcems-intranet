<script setup lang="ts">
import { computed, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { ArrowUpRight, LayoutDashboard } from 'lucide-vue-next'
import { ADMIN_GROUPS } from '@/constants/adminRegistry'

/**
 * The Admin Console shell (/admin): one left rail holding every setup
 * and management surface, grouped, with the Manage views rendering as
 * child routes inside. Replaces seventeen flat "Manage…" drawer links
 * (redesign step 2, mockup approved 2026-12-01). Entries that live
 * outside the shell (clinical, instructor mini-site, chromeless tools)
 * are still listed — the console is the index of every admin surface —
 * and carry a small ↗.
 */

const route = useRoute()

const RECENT_KEY = 'wcems-admin-recent'

/* Track recently used admin surfaces for the overview page. */
watch(
  () => route.path,
  (path) => {
    if (path === '/admin') return
    const entry = ADMIN_GROUPS.flatMap((g) => g.entries).find((e) => e.to === path)
    if (!entry) return
    try {
      const prev = (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).filter(
        (p) => p !== path,
      )
      localStorage.setItem(RECENT_KEY, JSON.stringify([path, ...prev].slice(0, 5)))
    } catch {
      /* storage blocked — recents are a convenience only */
    }
  },
  { immediate: true },
)

const isOn = (to: string | undefined) =>
  !!to && (route.path === to || (to !== '/admin' && route.path.startsWith(`${to}/`)))

const groups = computed(() => ADMIN_GROUPS)
</script>

<template>
  <div class="ash">
    <!-- Rail (desktop) -->
    <nav class="ash__rail" aria-label="Admin sections">
      <RouterLink to="/admin" class="ash__entry ash__entry--home" :class="{ 'ash__entry--on': route.path === '/admin' }">
        <LayoutDashboard :size="13" :stroke-width="2" /> Overview
      </RouterLink>
      <template v-for="g in groups" :key="g.key">
        <div class="ash__h">{{ g.title }}</div>
        <template v-for="e in g.entries" :key="e.label">
          <a v-if="e.url" :href="e.url" target="_blank" rel="noopener" class="ash__entry">
            {{ e.label }} <ArrowUpRight :size="11" :stroke-width="2" class="ash__ext" />
          </a>
          <RouterLink v-else :to="e.to!" class="ash__entry" :class="{ 'ash__entry--on': isOn(e.to) }">
            {{ e.label }} <ArrowUpRight v-if="e.external" :size="11" :stroke-width="2" class="ash__ext" />
          </RouterLink>
        </template>
      </template>
    </nav>

    <!-- Mobile strip -->
    <nav class="ash__strip" aria-label="Admin sections">
      <RouterLink to="/admin" class="ash__chip" :class="{ 'ash__chip--on': route.path === '/admin' }">Overview</RouterLink>
      <template v-for="g in groups" :key="g.key">
        <template v-for="e in g.entries" :key="e.label">
          <a v-if="e.url" :href="e.url" target="_blank" rel="noopener" class="ash__chip">{{ e.label }}</a>
          <RouterLink v-else :to="e.to!" class="ash__chip" :class="{ 'ash__chip--on': isOn(e.to) }">{{ e.label }}</RouterLink>
        </template>
      </template>
    </nav>

    <main class="ash__content">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.ash {
  display: flex;
  align-items: flex-start;
  min-height: calc(100vh - 120px);
}
.ash__rail {
  position: sticky;
  top: 64px;
  flex: 0 0 218px;
  max-height: calc(100vh - 80px);
  overflow-y: auto;
  padding: 10px 0 28px;
  border-right: 1px solid var(--color-line);
  background: var(--color-surface);
}
.ash__h {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-brand-600);
  padding: 16px 16px 6px;
}
/* The gold rule under each heading — with the list this long the
   groups blend together without it (Justin, 2026-12-01). */
.ash__h::after {
  content: '';
  display: block;
  width: 22px;
  height: 2px;
  background: var(--color-accent-500);
  margin-top: 4px;
}
.ash__entry {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--color-ink-soft);
  padding: 5px 16px;
  border-left: 2px solid transparent;
  text-decoration: none;
}
.ash__entry:hover {
  background: var(--color-surface-soft);
  color: var(--color-ink);
}
.ash__entry--home {
  margin-top: 4px;
  font-weight: 600;
}
.ash__entry--on {
  color: var(--color-brand-600);
  font-weight: 600;
  border-left-color: var(--color-brand-600);
  background: var(--color-brand-50);
}
.ash__ext {
  color: var(--color-muted-soft);
}
.ash__content {
  flex: 1;
  min-width: 0;
  padding: 0 0 40px;
}
.ash__strip {
  display: none;
}
@media (max-width: 900px) {
  .ash {
    display: block;
  }
  .ash__rail {
    display: none;
  }
  .ash__strip {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding: 10px 14px;
    border-bottom: 1px solid var(--color-line);
    background: var(--color-surface);
    -webkit-overflow-scrolling: touch;
  }
  .ash__chip {
    flex-shrink: 0;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--color-ink-soft);
    border: 1px solid var(--color-line);
    border-radius: 8px;
    padding: 4px 10px;
    text-decoration: none;
    white-space: nowrap;
    background: var(--color-surface);
  }
  .ash__chip--on {
    background: var(--color-brand-600);
    border-color: var(--color-brand-600);
    color: var(--color-surface);
  }
}
</style>
