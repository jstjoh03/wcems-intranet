<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { Printer } from 'lucide-vue-next'
import { TRANSITIONS, GATE_SECTIONS, type GateDef } from '@/constants/pipelineGates'
import type { PipelineTransition } from '@/types'

/**
 * Printable paper credentialing checklist (Justin, 2026-12-02: "add a
 * link to print the paper checklist at the top"). Rendered straight
 * from the gate definitions so paper and portal can never drift —
 * the printed sheet IS pipelineGates.ts.
 */

const route = useRoute()
const transition = computed<PipelineTransition | null>(() => {
  const t = String(route.params.transition ?? '')
  return t in TRANSITIONS ? (t as PipelineTransition) : null
})
const def = computed(() => (transition.value ? TRANSITIONS[transition.value] : null))

const sections = computed(() => {
  if (!def.value) return []
  return GATE_SECTIONS.map((s) => ({
    key: s.key,
    label: s.label,
    gates: def.value!.gates.filter((g: GateDef) => (g.section ?? 'verify') === s.key),
  })).filter((s) => s.gates.length > 0)
})

const signatures = computed(() => {
  if (!def.value?.petitionChain?.length) return []
  return def.value.petitionChain.map((slot) => slot.label)
})

function print() {
  window.print()
}
</script>

<template>
  <div class="ccp">
    <div v-if="!def" class="ccp__missing">Unknown checklist — check the link.</div>
    <template v-else>
      <button type="button" class="ccp__printbtn" @click="print"><Printer :size="14" /> Print</button>

      <header class="ccp__head">
        <img src="/wcems-patch.png" alt="" class="ccp__patch" />
        <div>
          <h1 class="ccp__org">Waller County EMS</h1>
          <p class="ccp__title">Credentialing Checklist — {{ def.label }}</p>
        </div>
      </header>
      <div class="ccp__rule"></div>

      <div class="ccp__who">
        <span class="ccp__who-field">Trainee: <span class="ccp__line"></span></span>
        <span class="ccp__who-field">Date: <span class="ccp__line ccp__line--short"></span></span>
      </div>

      <section v-for="s in sections" :key="s.key" class="ccp__sec">
        <h2 class="ccp__sec-title">{{ s.label }}</h2>
        <div v-for="g in s.gates" :key="g.key" class="ccp__item">
          <span class="ccp__box"></span>
          <span class="ccp__item-text">
            <span class="ccp__item-label">{{ g.label }}<template v-if="g.accelOnly"> (accelerated path only)</template></span>
            <span v-if="g.hint" class="ccp__item-hint">{{ g.hint }}</span>
          </span>
        </div>
        <!-- Signatures belong with section A, as on the printed originals -->
        <div v-if="s.key === 'verify' && signatures.length" class="ccp__sigs">
          <p class="ccp__sigs-title">Advancement recommendations — two required, different recommenders (FTO at or above the trainee's credential, field supervisor, or clinical department)</p>
          <div v-for="role in signatures" :key="role" class="ccp__sig">
            <span class="ccp__sig-role">{{ role }}</span>
            <span class="ccp__line ccp__line--sig"></span>
            <span class="ccp__sig-date">Date <span class="ccp__line ccp__line--short"></span></span>
          </div>
        </div>
      </section>

      <footer class="ccp__foot">
        File the completed sheet in the trainee's clinical file. The portal's trainee card tracks
        the same list — this sheet and the working list stay identical by design.
      </footer>
    </template>
  </div>
</template>

<style scoped>
.ccp {
  max-width: 760px;
  margin: 0 auto;
  padding: 28px 24px 60px;
  color: #1a1d23;
  background: #fff;
  font-size: 13px;
}
.ccp__missing { padding: 60px 0; text-align: center; color: var(--color-muted); }

.ccp__printbtn {
  display: inline-flex; align-items: center; gap: 6px; float: right;
  font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer;
  border: 1px solid #d8dade; border-radius: 6px; background: #fff; padding: 7px 14px;
}
.ccp__printbtn:hover { border-color: #182644; }

.ccp__head { display: flex; align-items: center; gap: 14px; }
.ccp__patch { height: 52px; width: auto; }
.ccp__org { font-family: Georgia, 'Times New Roman', serif; font-size: 21px; color: #182644; margin: 0; }
.ccp__title { margin: 2px 0 0; font-size: 13px; color: #555a63; }
.ccp__rule { height: 2.5px; background: #c9a648; margin: 12px 0 18px; }

.ccp__who { display: flex; gap: 32px; flex-wrap: wrap; margin-bottom: 6px; font-size: 13px; }
.ccp__who-field { display: inline-flex; align-items: baseline; gap: 8px; }
.ccp__line { display: inline-block; width: 240px; border-bottom: 1px solid #1a1d23; height: 14px; }
.ccp__line--short { width: 110px; }
.ccp__line--sig { flex: 1; min-width: 160px; }

.ccp__sec { margin-top: 20px; break-inside: avoid; }
.ccp__sec-title {
  font-size: 11px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
  color: #182644; border-bottom: 2px solid #182644; padding-bottom: 4px; margin: 0 0 8px;
}
.ccp__item { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; break-inside: avoid; }
.ccp__box {
  flex-shrink: 0; width: 14px; height: 14px; margin-top: 1px;
  border: 1.5px solid #1a1d23; border-radius: 3px;
}
.ccp__item-text { display: flex; flex-direction: column; gap: 1px; }
.ccp__item-label { font-weight: 600; line-height: 1.35; }
.ccp__item-hint { font-size: 11px; color: #555a63; line-height: 1.4; }

.ccp__sigs { margin-top: 14px; padding-top: 8px; border-top: 1px dashed #c6c9cf; break-inside: avoid; }
.ccp__sigs-title { font-size: 11.5px; font-weight: 700; color: #182644; margin: 0 0 8px; }
.ccp__sig { display: flex; align-items: baseline; gap: 12px; padding: 7px 0; }
.ccp__sig-role {
  flex-shrink: 0; width: 150px; font-size: 10.5px; font-weight: 700;
  letter-spacing: 0.05em; text-transform: uppercase; color: #555a63;
}
.ccp__sig-date { display: inline-flex; align-items: baseline; gap: 6px; font-size: 11px; color: #555a63; }

.ccp__foot { margin-top: 26px; font-size: 11px; color: #555a63; border-top: 1px solid #d8dade; padding-top: 10px; }

@media print {
  .ccp { padding: 0; max-width: none; font-size: 12px; }
  .ccp__printbtn { display: none; }
}
</style>
