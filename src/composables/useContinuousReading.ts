import { nextTick, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import type { useReaderStore } from '../stores/reader'
import {
  CONTINUOUS_PRUNE_IDLE_MS,
  createDebouncedTask,
  getSafePruneBeforeIndex,
} from '../utils/readerScroll'

type ReaderStore = ReturnType<typeof useReaderStore>

export interface ContinuousChapterItem {
  index: number
  title: string
  content: string
  html: string
}

export function useContinuousReading(
  store: ReaderStore,
  renderChapterHtml: (rawText: string) => string,
  isContinuousMode: ComputedRef<boolean>,
  hideReadChaptersMode: ComputedRef<boolean>,
  scrollContainerRef: Ref<HTMLElement | undefined>,
) {
  const continuousChapters = ref<ContinuousChapterItem[]>([])
  const continuousLoadingNext = ref(false)
  const continuousLoadingPrev = ref(false)
  const suppressContinuousSync = ref(false)
  let chapterListVersion = 0
  let continuousStateSyncTimer: number | null = null

  function shouldHideChapter(index: number, keepIndex?: number) {
    if (!hideReadChaptersMode.value) return false
    if (typeof keepIndex === 'number' && index === keepIndex) return false
    return store.isChapterRead(index)
  }

  function findNextVisibleIndex(startIndex: number, keepIndex?: number) {
    for (let index = startIndex; index < store.chapters.length; index += 1) {
      if (!shouldHideChapter(index, keepIndex)) {
        return index
      }
    }
    return -1
  }

  function pruneReadChapters(targetIndex = store.currentIndex) {
    debouncedPruneReadChapters.cancel()
    if (!hideReadChaptersMode.value) return
    continuousChapters.value = continuousChapters.value.filter((chapter) => chapter.index >= targetIndex)
  }

  const debouncedPruneReadChapters = createDebouncedTask(async () => {
    if (!hideReadChaptersMode.value) return
    const container = scrollContainerRef.value
    if (!container) return

    const activeSection = container.querySelector(`.continuous-chapter[data-chapter-index="${store.currentIndex}"]`) as HTMLElement | null
    const activeTopBeforePrune = activeSection?.getBoundingClientRect().top
    const viewportTop = container.getBoundingClientRect().top
    const sections = getContinuousSections().map((section) => ({
      index: Number(section.dataset.chapterIndex),
      bottom: section.getBoundingClientRect().bottom,
    }))
    if (!sections.length) return
    const safeIndex = getSafePruneBeforeIndex(sections, store.currentIndex, viewportTop)
    pruneReadChapters(safeIndex)
    await nextTick()

    if (activeSection && activeTopBeforePrune !== undefined) {
      const activeTopAfterPrune = container.querySelector(`.continuous-chapter[data-chapter-index="${store.currentIndex}"]`)?.getBoundingClientRect().top
      if (typeof activeTopAfterPrune === 'number') {
        container.scrollTop += activeTopAfterPrune - activeTopBeforePrune
      }
    }
  }, CONTINUOUS_PRUNE_IDLE_MS)

  function schedulePruneReadChapters() {
    if (hideReadChaptersMode.value) {
      debouncedPruneReadChapters.schedule()
    }
  }

  async function buildContinuousChapter(index: number, loadedContent?: string) {
    const chapter = store.chapters[index]
    if (!chapter) return null
    const chapterContent = loadedContent ?? await store.fetchChapterContent(index)
    if (chapterContent == null) return null
    return {
      index,
      title: chapter.title,
      content: chapterContent,
      html: renderChapterHtml(chapterContent),
    } satisfies ContinuousChapterItem
  }

  function syncContinuousChapterHtml() {
    continuousChapters.value = continuousChapters.value.map((chapter) => ({
      ...chapter,
      html: renderChapterHtml(chapter.content),
    }))
  }

  function getContinuousChapter(index: number) {
    return continuousChapters.value.find((chapter) => chapter.index === index) || null
  }

  function setContinuousActiveChapter(index: number, chapterContent: string, progress: number) {
    suppressContinuousSync.value = true
    store.setActiveChapterState(index, chapterContent, progress)
    store.markChapterAsRead(index)
    // A pending resume restore owns the position until the DOM has actually been
    // scrolled to it; saving now would overwrite the saved position with the chapter top.
    if (!store.positionRestorePending) {
      void store.persistProgress(index)
    }
    if (continuousStateSyncTimer) {
      clearTimeout(continuousStateSyncTimer)
    }
    continuousStateSyncTimer = window.setTimeout(() => {
      suppressContinuousSync.value = false
    }, 0)
  }

  async function initializeContinuousChapters(
    targetIndex = store.currentIndex,
    smooth = false,
    progress?: number,
  ) {
    if (!isContinuousMode.value || !store.chapters[targetIndex]) return

    const version = ++chapterListVersion
    const activeContent = targetIndex === store.currentIndex ? store.content : undefined
    const current = await buildContinuousChapter(targetIndex, activeContent)
    if (!current || version !== chapterListVersion) return

    continuousChapters.value = [current]
    continuousLoadingNext.value = false
    continuousLoadingPrev.value = false
    if (progress !== undefined || targetIndex !== store.currentIndex) {
      setContinuousActiveChapter(targetIndex, current.content, progress ?? 0)
      await nextTick()
      if (version !== chapterListVersion) return
      scrollToContinuousChapter(targetIndex, smooth && store.chapterLoadIntent !== 'start')
      if (store.chapterLoadIntent === 'start') store.completeChapterLoadIntent('start')
    }

    // The active chapter is already in the store. Prefetching its neighbour must
    // never scroll it back to the top or write progress during restoration.
    void loadContinuousNext().catch(() => undefined)
  }

  async function syncContinuousToStoreState() {
    if (!isContinuousMode.value || suppressContinuousSync.value || store.loading || !store.chapters[store.currentIndex]) return

    schedulePruneReadChapters()
    const current = getContinuousChapter(store.currentIndex)
    if (current) {
      if (current.content !== store.content) {
        current.content = store.content
        current.html = renderChapterHtml(store.content)
      }
      return
    }

    await initializeContinuousChapters(store.currentIndex, false)
  }

  async function loadContinuousNext() {
    if (continuousLoadingNext.value || !continuousChapters.value.length) return
    const last = continuousChapters.value[continuousChapters.value.length - 1]
    const nextIndex = hideReadChaptersMode.value ? findNextVisibleIndex(last.index + 1, store.currentIndex) : last.index + 1
    if (nextIndex < 0 || nextIndex >= store.chapters.length) return

    const version = chapterListVersion
    continuousLoadingNext.value = true
    try {
      const next = await buildContinuousChapter(nextIndex)
      if (version === chapterListVersion && next && !getContinuousChapter(next.index)) {
        continuousChapters.value = [...continuousChapters.value, next]
      }
    } finally {
      if (version === chapterListVersion) continuousLoadingNext.value = false
    }
  }

  async function loadContinuousPrev() {
    if (hideReadChaptersMode.value) return
    if (continuousLoadingPrev.value || !continuousChapters.value.length) return
    const first = continuousChapters.value[0]
    const prevIndex = first.index - 1
    if (prevIndex < 0) return

    const container = scrollContainerRef.value
    const previousHeight = container?.scrollHeight || 0
    const previousTop = container?.scrollTop || 0

    const version = chapterListVersion
    continuousLoadingPrev.value = true
    try {
      const prev = await buildContinuousChapter(prevIndex)
      if (version === chapterListVersion && prev && !getContinuousChapter(prev.index)) {
        continuousChapters.value = [prev, ...continuousChapters.value]
        await nextTick()
        if (container) {
          const heightDiff = container.scrollHeight - previousHeight
          container.scrollTop = previousTop + heightDiff
        }
      }
    } finally {
      if (version === chapterListVersion) continuousLoadingPrev.value = false
    }
  }

  async function ensureContinuousChapterLoaded(index: number) {
    if (getContinuousChapter(index)) return
    if (!continuousChapters.value.length) {
      await initializeContinuousChapters(index, false)
      return
    }

    while (continuousChapters.value[0] && index < continuousChapters.value[0].index) {
      await loadContinuousPrev()
    }

    while (
      continuousChapters.value[continuousChapters.value.length - 1]
      && index > continuousChapters.value[continuousChapters.value.length - 1].index
    ) {
      await loadContinuousNext()
    }
  }

  function getContinuousSections() {
    const container = scrollContainerRef.value
    if (!container) return [] as HTMLElement[]
    return Array.from(container.querySelectorAll('.continuous-chapter')) as HTMLElement[]
  }

  function scrollToContinuousChapter(index: number, smooth = true) {
    const container = scrollContainerRef.value
    if (!container) return
    const section = container.querySelector(`.continuous-chapter[data-chapter-index="${index}"]`) as HTMLElement | null
    if (!section) return
    container.scrollTo({
      top: Math.max(0, section.offsetTop),
      behavior: smooth ? 'smooth' : 'auto',
    })
  }

  function clearContinuousChapters() {
    chapterListVersion++
    debouncedPruneReadChapters.cancel()
    continuousChapters.value = []
  }

  function disposeContinuousReading() {
    chapterListVersion++
    debouncedPruneReadChapters.cancel()
    if (continuousStateSyncTimer) {
      clearTimeout(continuousStateSyncTimer)
      continuousStateSyncTimer = null
    }
  }

  return {
    continuousChapters,
    continuousLoadingNext,
    continuousLoadingPrev,
    suppressContinuousSync,
    syncContinuousChapterHtml,
    getContinuousChapter,
    setContinuousActiveChapter,
    initializeContinuousChapters,
    syncContinuousToStoreState,
    loadContinuousNext,
    loadContinuousPrev,
    ensureContinuousChapterLoaded,
    getContinuousSections,
    scrollToContinuousChapter,
    pruneReadChapters,
    schedulePruneReadChapters,
    clearContinuousChapters,
    disposeContinuousReading,
  }
}
