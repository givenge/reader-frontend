<template>
  <nav
    v-if="router.currentRoute.value !== START_LOCATION"
    class="bottom-nav-shell"
    :class="`theme-${appStore.theme}`"
    :data-ios-keyboard-open="iosKeyboardOpen"
    aria-label="主导航"
  >
    <div class="bottom-nav" :class="{ 'is-dragging': dragPosition !== null }">
      <div
        class="nav-track"
        @pointermove="moveDrag"
        @pointerup="endDrag"
        @pointercancel="cancelDrag"
        @lostpointercapture="cancelDrag"
      >
        <div
          class="nav-indicator"
          aria-hidden="true"
          :style="{ transform: `translate3d(${position * 100}%, 0, 0)` }"
        />
        <button
          v-for="(item, index) in items"
          :key="item.path"
          type="button"
          class="nav-item"
          :class="{ active: index === Math.round(position) }"
          :style="{ '--item-zoom': itemZoom(index) }"
          :aria-current="index === activeIndex ? 'page' : undefined"
          :title="item.label"
          @pointerdown="startDrag($event, index)"
          @click="handleClick($event, index)"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path v-for="(path, part) in item.paths" :key="part" :d="path" />
          </svg>
          <span>{{ item.label }}</span>
        </button>
      </div>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { START_LOCATION, useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'

const router = useRouter()
const route = useRoute()
const appStore = useAppStore()

const items = [
  {
    label: '书架',
    path: '/',
    paths: ['M4.5 18V5.5A2.5 2.5 0 0 1 7 3h12.5v18H7a2.5 2.5 0 0 1 0-5h12.5', 'M8.5 7h7', 'M8.5 10.5H14'],
  },
  {
    label: '书海',
    path: '/explore',
    paths: ['M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z', 'm16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z'],
  },
  {
    label: '最近',
    path: '/recent',
    paths: ['M12 7v5l3.5 2', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z'],
  },
  {
    label: 'RSS',
    path: '/rss',
    paths: ['M4 11a9 9 0 0 1 9 9', 'M4 4a16 16 0 0 1 16 16', 'M5 19h.01'],
  },
]

const activeIndex = computed(() => Math.max(0, items.findIndex(item =>
  route.path === item.path || route.path.startsWith(`${item.path}/`),
)))
const pendingTab = shallowRef<{ index: number } | null>(null)
const dragPosition = ref<number | null>(null)
const position = computed(() => dragPosition.value ?? pendingTab.value?.index ?? activeIndex.value)
const iosKeyboardOpen = ref(false)

let gesture: { pointerId: number; index: number; startX: number; startY: number; width: number } | null = null
let suppressClick = false

function itemZoom(index: number) {
  if (dragPosition.value === null) return 1
  const distance = Math.abs(index - dragPosition.value)
  return 1 + 0.18 * Math.max(0, 1 - distance)
}

async function go(index: number) {
  const item = items[index]
  if (!item || (!pendingTab.value && route.path === item.path)) return
  const target = { index }
  pendingTab.value = target
  try {
    await router.push(item.path)
  } finally {
    if (pendingTab.value === target) pendingTab.value = null
  }
}

function startDrag(event: PointerEvent, index: number) {
  if (!event.isPrimary || event.button !== 0 || gesture) return
  const button = event.currentTarget as HTMLButtonElement
  gesture = {
    pointerId: event.pointerId, index,
    startX: event.clientX, startY: event.clientY,
    width: button.getBoundingClientRect().width,
  }
  suppressClick = false
  button.setPointerCapture(event.pointerId)
}

function moveDrag(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return
  const delta = event.clientX - gesture.startX
  if (dragPosition.value === null && (Math.abs(delta) < 4 || Math.abs(delta) <= Math.abs(event.clientY - gesture.startY))) return
  dragPosition.value = Math.max(0, Math.min(items.length - 1, gesture.index + delta / gesture.width))
}

function endDrag(event: PointerEvent) {
  if (!gesture || event.pointerId !== gesture.pointerId) return
  moveDrag(event)
  gesture = null
  if (dragPosition.value === null) return
  const index = Math.round(dragPosition.value)
  dragPosition.value = null
  suppressClick = true
  return go(index)
}

function cancelDrag(event: PointerEvent) {
  if (event.pointerId !== gesture?.pointerId) return
  gesture = null
  dragPosition.value = null
  suppressClick = true
}

function handleClick(event: MouseEvent, index: number) {
  // A captured drag can still dispatch a click to the originally pressed button.
  if (suppressClick && event.detail > 0) return
  return go(index)
}

function syncKeyboardVisibility() {
  iosKeyboardOpen.value = document.documentElement.style.getPropertyValue('--viewport-ios-keyboard-open') === 'true'
}

onMounted(() => {
  syncKeyboardVisibility()
  window.addEventListener('app-viewport-change', syncKeyboardVisibility)
})
onBeforeUnmount(() => window.removeEventListener('app-viewport-change', syncKeyboardVisibility))
</script>

<style scoped>
.bottom-nav-shell[data-ios-keyboard-open="true"] {
  visibility: hidden;
  pointer-events: none;
}

.bottom-nav-shell {
  position: fixed;
  inset-inline: 0;
  margin-inline: auto;
  bottom: calc(18px + var(--safe-area-bottom) + var(--viewport-keyboard-offset-bottom, 0px));
  z-index: calc(var(--z-sticky) + 2);
  width: min(720px, calc(100vw - 24px));
}

.bottom-nav {
  --glass-tint: rgb(255 255 255 / 18%);
  --glass-edge: rgb(32 30 27 / 17%);
  --glass-glint: rgb(255 255 255 / 88%);
  --lens-tint: rgb(72 65 55 / 8%);
  --nav-selected: color-mix(in srgb, var(--color-primary-dark) 85%, var(--color-text));
  --ink-halo: rgb(255 255 255 / 98%);
  position: relative;
  padding: 4px;
  border-radius: 999px;
}

.theme-dark .bottom-nav {
  --glass-tint: rgb(20 20 20 / 20%);
  --glass-edge: rgb(248 245 240 / 18%);
  --glass-glint: rgb(255 253 249 / 55%);
  --lens-tint: rgb(255 252 245 / 9%);
  --nav-selected: var(--color-primary);
  --ink-halo: rgb(14 18 23 / 96%);
}

/* Keep the backdrop on a sibling so the lens can sample the page through the rail. */
.bottom-nav::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
  border: 1px solid var(--glass-edge);
  background: var(--glass-tint);
  box-shadow: inset 0 1px 0 var(--glass-glint), 0 2px 6px rgb(0 12 24 / 8%);
  -webkit-backdrop-filter: blur(1.5px) saturate(110%);
  backdrop-filter: blur(1.5px) saturate(110%);
}

.nav-track {
  position: relative;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  touch-action: pan-y;
  -webkit-user-select: none;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.nav-indicator {
  /* The lens uses the first button's grid cell, including on the very first paint. */
  grid-area: 1 / 1 / 2 / 2;
  position: absolute;
  inset: 0;
  border-radius: 999px;
  pointer-events: none;
  transition: transform 240ms cubic-bezier(0.2, 0.82, 0.25, 1);
}

.nav-indicator::before,
.nav-indicator::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  transition: inset 160ms var(--ease-out), opacity 160ms ease;
}

.nav-indicator::before {
  border: 1px solid var(--glass-edge);
  background: var(--lens-tint);
  box-shadow: inset 0 1px 1px var(--glass-glint), inset 0 -1px 0 var(--glass-edge);
  -webkit-backdrop-filter: blur(4px) saturate(115%);
  backdrop-filter: blur(4px) saturate(115%);
}

.nav-indicator::after {
  padding: 2.5px;
  opacity: 0.28;
  background: conic-gradient(from -35deg,
    var(--glass-glint), transparent 21%, var(--glass-edge) 35%,
    var(--glass-glint) 53%, transparent 74%, var(--glass-glint));
  -webkit-backdrop-filter: blur(3px) saturate(160%);
  backdrop-filter: blur(3px) saturate(160%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
}

.is-dragging .nav-indicator {
  transition: none;
}

.is-dragging .nav-indicator::before,
.is-dragging .nav-indicator::after {
  inset: -9px -8px;
}

.is-dragging .nav-indicator::before {
  background: transparent;
  box-shadow: inset 0 1px 1px var(--glass-glint), 0 3px 8px rgb(0 0 0 / 14%);
  -webkit-backdrop-filter: saturate(135%);
  backdrop-filter: saturate(135%);
}

.is-dragging .nav-indicator::after {
  opacity: 1;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 58px;
  border-radius: 999px;
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: 600;
  text-shadow: 0 0 2px var(--ink-halo), 0 1px 3px var(--ink-halo);
  transition: color 140ms ease;
}

.nav-item svg {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  filter: drop-shadow(0 0 1px var(--ink-halo));
}

.nav-item svg,
.nav-item span {
  transform: scale(var(--item-zoom, 1));
  transition: transform 140ms var(--ease-out);
}

.is-dragging .nav-item :is(svg, span) {
  transition: none;
}

.nav-item.active {
  color: var(--nav-selected);
}

.nav-item.active svg {
  color: var(--color-primary);
  stroke-width: 2.4;
}

.nav-item span {
  -webkit-text-stroke: 2px var(--ink-halo);
  paint-order: stroke fill;
}

.nav-item:focus-visible {
  outline: 2px solid var(--nav-selected);
  outline-offset: -3px;
}

@media (max-width: 640px) {
  .bottom-nav-shell {
    width: calc(100vw - 18px);
    bottom: calc(12px + var(--safe-area-bottom) + var(--viewport-keyboard-offset-bottom, 0px));
  }

  .nav-item {
    min-height: 52px;
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
    line-height: 1.2;
  }

  .nav-item svg {
    width: 24px;
    height: 24px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nav-indicator, .nav-indicator::before, .nav-indicator::after, .nav-item, .nav-item :is(svg, span) { transition: none; }
  .nav-item :is(svg, span) { transform: none; }
}

@media (prefers-reduced-transparency: reduce) {
  .bottom-nav::before, .bottom-nav .nav-indicator::before { background: var(--color-bg-elevated); }
}
</style>
