import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { CONTINUOUS_PRUNE_IDLE_MS } from '../utils/readerScroll'
import { useContinuousReading } from './useContinuousReading'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function createContinuousReader(progress: number, hideReadChapters = false) {
  const setActiveChapterState = vi.fn()
  const persistProgress = vi.fn()
  const store = {
    chapters: [{ title: '第一章', url: 'chapter-0' }],
    currentIndex: 0,
    chapterScrollProgress: progress,
    content: '章节正文',
    fetchChapterContent: vi.fn().mockResolvedValue('章节正文'),
    setActiveChapterState,
    markChapterAsRead: vi.fn(),
    persistProgress,
    isChapterRead: vi.fn().mockReturnValue(false),
  }
  setActiveChapterState.mockImplementation((_index, _content, nextProgress) => {
    store.chapterScrollProgress = nextProgress
  })
  const container = {
    querySelector: vi.fn().mockReturnValue({ offsetTop: 0 }),
    scrollTo: vi.fn(),
  } as unknown as HTMLElement
  vi.stubGlobal('window', {
    setTimeout: (callback: () => void) => {
      callback()
      return 1
    },
  })

  const reader = useContinuousReading(
    store as never,
    (content) => content,
    computed(() => true),
    computed(() => hideReadChapters),
    ref(container),
  )

  return { reader, store, setActiveChapterState, persistProgress, container }
}

describe('useContinuousReading progress initialization', () => {
  it('renders the loaded chapter without fetching again, scrolling to the top or overwriting progress', async () => {
    const { reader, store, container } = createContinuousReader(0.4321)
    await reader.syncContinuousToStoreState()

    expect(reader.continuousChapters.value[0].content).toBe('章节正文')
    expect(store.fetchChapterContent).not.toHaveBeenCalled()
    expect(store.setActiveChapterState).not.toHaveBeenCalled()
    expect(store.persistProgress).not.toHaveBeenCalled()
    expect(container.scrollTo).not.toHaveBeenCalled()
    expect(store.chapterScrollProgress).toBe(0.4321)
  })

  it('ignores a slow neighbour from a chapter list that has been replaced', async () => {
    const { reader, store } = createContinuousReader(0.625)
    store.chapters.push({ title: '第二章', url: 'chapter-1' })
    let finishPrefetch!: (content: string) => void
    store.fetchChapterContent.mockImplementationOnce(() => new Promise(resolve => { finishPrefetch = resolve }))

    await reader.syncContinuousToStoreState()
    expect(reader.continuousLoadingNext.value).toBe(true)
    reader.clearContinuousChapters()
    store.chapters = [{ title: '另一本书', url: 'new-0' }]
    store.content = '另一本书的正文'
    await reader.syncContinuousToStoreState()
    finishPrefetch('旧书的第二章')
    await Promise.resolve()
    await Promise.resolve()

    expect(reader.continuousChapters.value.map(chapter => chapter.content)).toEqual(['另一本书的正文'])
    expect(store.persistProgress).not.toHaveBeenCalled()
  })

  it('starts at zero when an explicit chapter switch requests chapter start', async () => {
    const { reader, store, setActiveChapterState } = createContinuousReader(0.4321)

    await reader.initializeContinuousChapters(0, false, 0)

    expect(setActiveChapterState).toHaveBeenCalledWith(0, '章节正文', 0)
    expect(store.chapterScrollProgress).toBe(0)
  })

  it('delays read chapter pruning until scroll idle', () => {
    vi.useFakeTimers()
    const { reader } = createContinuousReader(0, true)
    reader.continuousChapters.value = [
      { index: 0, title: '旧章', content: '', html: '' },
      { index: 1, title: '当前章', content: '', html: '' },
    ]
    reader.schedulePruneReadChapters()

    expect(reader.continuousChapters.value.map(({ index }) => index)).toEqual([0, 1])
    vi.advanceTimersByTime(CONTINUOUS_PRUNE_IDLE_MS - 1)
    expect(reader.continuousChapters.value.map(({ index }) => index)).toEqual([0, 1])
  })
})
