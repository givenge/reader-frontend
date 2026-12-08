import { defineStore } from 'pinia'
import { ref, computed, reactive, watch } from 'vue'
import { useAppStore } from './app'
import { useBookshelfStore } from './bookshelf'
import { useReadingStatsStore } from './readingStats'
import { useAiBookStore } from './aiBook'
import {
  getChapterList,
  getBookContent,
  getShelfBook,
  saveBookProgress,
  setBookSource as apiSetBookSource,
} from '../api/bookshelf'
import {
  getBookmarks,
  saveBookmark,
  deleteBookmark as apiDeleteBookmark,
  deleteBookmarks as apiDeleteBookmarks,
} from '../api/bookmark'
import { getReplaceRules } from '../api/replaceRule'
import type { Book, BookChapter, Bookmark, ReplaceRule } from '../types'
import { getBrowserCachedChapter, setBrowserCachedChapter } from '../utils/browserCache'
import { getCachedChapterList } from '../utils/browserTocCache'
import { isLocalBook } from '../utils/localBook'
import { saveRecentReadBook } from '../utils/recentBooks'
import { createId } from '../utils/readingStats'
import {
  DEFAULT_OPENAI_BASE_URL,
  requestOpenAISpeechAudio,
} from '../utils/openaiSpeech'

const READER_SESSION_KEY = 'reader-last-session'
const READER_SESSION_PROGRESS_KEY = 'reader-last-session-progress'
const READER_READ_HISTORY_PREFIX = 'reader-read-history:'
const SERVER_PROGRESS_SCALE = 10000

interface PersistedReaderSession {
  snapshotId?: string
  book: Book
  chapters: BookChapter[]
  currentIndex: number
  chapterScrollProgress: number
  updatedAt: number
}

interface PersistedReaderProgress {
  snapshotId: string
  currentIndex: number
  chapterUrl: string
  chapterScrollProgress: number
  durChapterTime?: number
  updatedAt: number
}

/* ─── Reading config type ─── */
export interface ReadConfig {
  fontSize: number
  fontWeight: number
  fontFamily: string
  lineHeight: number
  paragraphSpacing: number
  firstLineIndent: boolean
  fontColor: string
  pageWidth: number
  pageMode: 'auto' | 'mobile'
  readMethod: '上下滑动' | '左右翻页' | '上下滚动' | '上下滚动2'
  animateDuration: number
  autoPageMode: 'pixel' | 'paragraph'
  scrollPixel: number
  pageSpeed: number
  clickAction: 'next' | 'auto' | 'none'
  selectAction: 'popup' | 'ignore'
  chineseMode: 'simplified' | 'traditional'
  specialMode: 'normal' | 'simple'
  enablePreload: boolean
}

const defaultConfig: ReadConfig = {
  fontSize: 18,
  fontWeight: 400,
  fontFamily: 'system',
  lineHeight: 1.8,
  paragraphSpacing: 0.2,
  firstLineIndent: true,
  fontColor: '',
  pageWidth: 800,
  pageMode: 'auto',
  readMethod: '上下滑动',
  animateDuration: 300,
  autoPageMode: 'pixel',
  scrollPixel: 1,
  pageSpeed: 1000,
  clickAction: 'auto',
  selectAction: 'ignore',
  chineseMode: 'simplified',
  specialMode: 'normal',
  enablePreload: false,
}

function loadConfig(): ReadConfig {
  try {
    const saved = localStorage.getItem('readConfig')
    if (saved) return { ...defaultConfig, ...JSON.parse(saved) }
  } catch { /* ignore */ }
  return { ...defaultConfig }
}

/* ─── Theme presets ─── */
export interface ThemePreset {
  name: string
  body: string
  content: string
  fontColor: string
  popup: string
}

export const themePresets: ThemePreset[] = [
  { name: '默认', body: '#f5ede4', content: '#fff9f0', fontColor: '#333', popup: '#fff' },
  { name: '纯白', body: '#ffffff', content: '#ffffff', fontColor: '#333', popup: '#fff' },
  { name: '琥珀', body: '#f5e6ce', content: '#faf0e4', fontColor: '#5b4636', popup: '#faf0e4' },
  { name: '薄荷', body: '#e0f0e8', content: '#eaf5ef', fontColor: '#2d4a3e', popup: '#eaf5ef' },
  { name: '天蓝', body: '#dce8f0', content: '#e8f0f6', fontColor: '#2c3e50', popup: '#e8f0f6' },
  { name: '粉白', body: '#f5e4e8', content: '#faf0f3', fontColor: '#4a2d36', popup: '#faf0f3' },
  { name: '浅灰', body: '#eaeaea', content: '#f5f5f5', fontColor: '#333', popup: '#f5f5f5' },
  { name: '暗灰', body: '#808080', content: '#999', fontColor: '#eee', popup: '#888' },
  { name: '暗夜', body: '#141414', content: '#16213e', fontColor: '#c8c8c8', popup: '#141414' },
]

/* ─── Font presets ─── */
export const fontPresets = [
  { label: '系统', value: 'system', family: '' },
  { label: '黑体', value: 'heiti', family: '"SimHei", "STHeiti", "Heiti SC", sans-serif' },
  { label: '楷体', value: 'kaiti', family: '"KaiTi", "STKaiti", "BiauKai", serif' },
  { label: '宋体', value: 'songti', family: '"SimSun", "STSong", "Songti SC", serif' },
  { label: '仿宋', value: 'fangsong', family: '"FangSong", "STFangsong", serif' },
]

interface TTSOptions {
  onStart?: () => void
  onEnd?: () => void
  onError?: (event?: SpeechSynthesisErrorEvent | Error) => void
}

interface PreloadedOpenAIAudio {
  key: string
  blob: Blob
}

const OPENAI_AUDIO_PRELOAD_LIMIT = 8

export type SpeechProvider = 'system' | 'openai'
export type OpenAISpeechSource = 'browser' | 'server'
export type OpenAISpeechFormat = 'mp3' | 'wav' | 'opus' | 'flac' | 'pcm'
export type OpenAISpeechRequestMode = 'chunked' | 'merged'

interface SpeechConfig {
  provider: SpeechProvider
  voiceName: string
  speechRate: number
  speechPitch: number
  stopAfterMinutes: number
  openaiSource: OpenAISpeechSource
  openaiBaseUrl: string
  openaiApiKey: string
  openaiModel: string
  openaiVoice: string
  openaiFormat: OpenAISpeechFormat
  openaiRequestMode: OpenAISpeechRequestMode
}

const defaultSpeechConfig: SpeechConfig = {
  provider: 'system',
  voiceName: '',
  speechRate: 1,
  speechPitch: 1,
  stopAfterMinutes: 0,
  openaiSource: 'browser',
  openaiBaseUrl: DEFAULT_OPENAI_BASE_URL,
  openaiApiKey: '',
  openaiModel: 'qwen-tts',
  openaiVoice: 'vivian',
  openaiFormat: 'mp3',
  openaiRequestMode: 'chunked',
}

function loadSpeechConfig(): SpeechConfig {
  try {
    const saved = localStorage.getItem('reader-speechConfig')
    if (saved) return { ...defaultSpeechConfig, ...JSON.parse(saved) }
  } catch { /* ignore */ }
  return { ...defaultSpeechConfig }
}

function isSafariSpeechFallbackMode() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const vendor = navigator.vendor || ''
  const isAppleEngine = /Apple/i.test(vendor) || /iPhone|iPad|iPod/i.test(ua)
  return isAppleEngine && /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|EdgiOS|Firefox|FxiOS|OPR|OPT|SamsungBrowser|Android/i.test(ua)
}

export const useReaderStore = defineStore('reader', () => {
  type ReaderPanel = 'catalog' | 'settings' | 'bookshelf' | 'source' | 'bookmark' | 'rule' | 'cache' | null
  const appStore = useAppStore()
  const shelfStore = useBookshelfStore()
  const aiBookStore = useAiBookStore()
  const readingStatsStore = useReadingStatsStore()
  const book = ref<Book | null>(null)
  const chapters = ref<BookChapter[]>([])
  const currentIndex = ref(0)
  const content = ref('')
  const loading = ref(false)
  const chaptersLoading = ref(false)
  const bookmarks = ref<Bookmark[]>([])
  const replaceRules = ref<ReplaceRule[]>([])
  const preloadedContent = ref<Map<number, string>>(new Map()) // index -> content
  const isAutoScrolling = ref(false)
  const chapterScrollProgress = ref(0)
  const readChapterKeys = ref<Set<string>>(new Set())
  const progressDirty = ref(false)
  const lastServerProgressKey = ref('')
  const chapterLoadIntent = ref<'resume' | 'start' | null>(null)
  const positionRestorePending = ref(false)
  let loadBookRequestId = 0
  let loadChapterRequestId = 0
  let sessionSnapshotId: string | undefined

  const currentChapter = computed(() => chapters.value[currentIndex.value] || null)
  const hasNext = computed(() => currentIndex.value < chapters.value.length - 1)
  const hasPrev = computed(() => currentIndex.value > 0)

  const readingProgress = computed(() => {
    if (chapters.value.length === 0) return '0%'
    const progress = ((currentIndex.value + chapterScrollProgress.value) / chapters.value.length) * 100
    const normalized = Math.max(0, Math.min(100, progress))
    return `${normalized < 10 ? normalized.toFixed(1) : Math.round(normalized)}%`
  })

  /* ─── Reading config ─── */
  const config = reactive<ReadConfig>(loadConfig())

  function saveConfig() {
    localStorage.setItem('readConfig', JSON.stringify(config))
  }

  function updateConfig<K extends keyof ReadConfig>(key: K, value: ReadConfig[K]) {
    config[key] = value
    if (key === 'enablePreload' && !value) {
      preloadedContent.value.clear()
    }
    saveConfig()
  }

  function resetConfig() {
    Object.assign(config, defaultConfig)
    saveConfig()
  }

  const chineseConverter = ref<((text: string) => string) | null>(null)
  let chineseLoading: Promise<void> | null = null

  async function ensureChineseConverterLoaded() {
    if (chineseConverter.value || chineseLoading) return chineseLoading || Promise.resolve()
    chineseLoading = import('../utils/chinese.js')
      .then((module) => {
        chineseConverter.value = module.traditionalized
      })
      .catch(() => {
        chineseConverter.value = null
      })
      .finally(() => {
        chineseLoading = null
      })
    return chineseLoading
  }

  /* ─── Theme ─── */
  const themeIndex = ref(parseInt(localStorage.getItem('reader-themeIndex') || '0'))
  const isNight = computed({
    get: () => appStore.theme === 'dark',
    set: (value: boolean) => {
      appStore.setTheme(value ? 'dark' : 'light')
      localStorage.setItem('reader-isNight', String(value))
    },
  })

  const currentTheme = computed(() => {
    if (isNight.value) return themePresets[themePresets.length - 1]
    return themePresets[themeIndex.value] || themePresets[0]
  })

  function setThemeIndex(idx: number) {
    themeIndex.value = idx
    isNight.value = false
    localStorage.setItem('reader-themeIndex', String(idx))
    localStorage.setItem('reader-isNight', 'false')
  }

  function toggleNight() {
    isNight.value = !isNight.value
  }

  /* ─── Chinese Conversion (OpenCC) ─── */
  /* ─── Content Filtering (Replace Rules) ─── */
  function applyReplaceRules(text: string) {
    if (!text) return ''
    let result = text
    const currentBook = book.value

    function matchRuleScope(rule: ReplaceRule) {
      const scope = (rule.scope || '').trim()
      if (!scope || scope === '*') return true
      if (!currentBook) return false

      if (scope.startsWith('source:')) {
        return scope.slice('source:'.length) === currentBook.origin
      }

      if (scope.startsWith('book:')) {
        return scope.slice('book:'.length) === currentBook.bookUrl
      }

      const scopeParts = scope.split(';')
      if (scopeParts[0] !== '*' && scopeParts[0] !== currentBook.name) {
        return false
      }
      return scopeParts.length === 1 || scopeParts[1] === currentBook.bookUrl
    }

    // Sort by order and apply enabled rules
    const enabledRules = [...replaceRules.value]
      .filter(r => r.isEnabled && matchRuleScope(r))
      .sort((a, b) => a.order - b.order)

    for (const rule of enabledRules) {
      try {
        if (rule.isRegex) {
          const re = new RegExp(rule.pattern, 'gm')
          result = result.replace(re, rule.replacement)
        } else {
          result = result.replaceAll(rule.pattern, rule.replacement)
        }
      } catch (e) {
        console.error(`Failed to apply rule: ${rule.name}`, e)
      }
    }
    return result
  }

  function convertContent(text: string) {
    if (!text || !chineseConverter.value) return text
    return chineseConverter.value(text)
  }

  function processContentForDisplay(text: string) {
    return convertContent(applyReplaceRules(text))
  }

  const displayContent = computed(() => {
    return processContentForDisplay(content.value)
  })

  watch(
    () => config.chineseMode,
    (mode) => {
      if (mode === 'traditional') {
        void ensureChineseConverterLoaded()
      }
    },
    { immediate: true },
  )

  function saveReaderSession() {
    sessionSnapshotId = undefined
    if (!book.value || !chapters.value.length) return
    const snapshotId = createId()
    const payload: PersistedReaderSession = {
      snapshotId,
      book: book.value,
      chapters: chapters.value,
      currentIndex: currentIndex.value,
      chapterScrollProgress: chapterScrollProgress.value,
      updatedAt: Date.now(),
    }
    try {
      localStorage.setItem(READER_SESSION_KEY, JSON.stringify(payload))
      sessionSnapshotId = snapshotId
    } catch { /* Keep the previous offline snapshot if storage is unavailable. */ }
  }

  function saveReaderSessionProgress() {
    const chapter = currentChapter.value
    if (!sessionSnapshotId || !book.value || !chapter) return
    const payload: PersistedReaderProgress = {
      snapshotId: sessionSnapshotId,
      currentIndex: currentIndex.value,
      chapterUrl: chapter.url,
      chapterScrollProgress: chapterScrollProgress.value,
      durChapterTime: book.value.durChapterTime,
      updatedAt: Date.now(),
    }
    try {
      localStorage.setItem(READER_SESSION_PROGRESS_KEY, JSON.stringify(payload))
    } catch { /* Reading and server progress can continue without local storage. */ }
  }

  function encodeServerProgress(progress = chapterScrollProgress.value) {
    return Math.max(
      0,
      Math.min(SERVER_PROGRESS_SCALE, Math.round(Math.max(0, Math.min(1, progress)) * SERVER_PROGRESS_SCALE)),
    )
  }

  function decodeServerProgress(position?: number | null) {
    if (typeof position !== 'number' || Number.isNaN(position)) return 0
    const normalized = position > 1 ? position / SERVER_PROGRESS_SCALE : position
    return Math.max(0, Math.min(1, normalized))
  }

  function currentServerProgressPayload(index = currentIndex.value, progress = chapterScrollProgress.value) {
    if (!book.value) return null
    return {
      bookUrl: book.value.bookUrl,
      index,
      position: encodeServerProgress(progress),
    }
  }

  function markProgressDirty() {
    progressDirty.value = true
  }

  function syncLocalBookProgress(progress = chapterScrollProgress.value) {
    if (!book.value) return
    const encodedProgress = encodeServerProgress(progress)
    book.value.durChapterPos = encodedProgress
    const shelfBook = shelfStore.books.find((item) => item.bookUrl === book.value?.bookUrl)
    if (shelfBook) {
      shelfBook.durChapterPos = encodedProgress
    }
  }

  function syncShelfBook(currentBook: Book) {
    const shelfBook = shelfStore.books.find((item) => item.bookUrl === currentBook.bookUrl)
    if (!shelfBook) return

    const cachedChapterCount = currentBook.cachedChapterCount ?? shelfBook.cachedChapterCount
    const browserCachedChapterCount = currentBook.browserCachedChapterCount ?? shelfBook.browserCachedChapterCount
    Object.assign(shelfBook, currentBook)
    if (cachedChapterCount !== undefined) shelfBook.cachedChapterCount = cachedChapterCount
    if (browserCachedChapterCount !== undefined) shelfBook.browserCachedChapterCount = browserCachedChapterCount
  }

  function syncPersistedProgress(bookUrl: string, index: number, position: number) {
    const currentBook = book.value
    if (
      !currentBook
      || currentBook.bookUrl !== bookUrl
      || currentIndex.value !== index
      || encodeServerProgress(chapterScrollProgress.value) !== position
    ) return false

    const updatedAt = Date.now()
    currentBook.durChapterIndex = index
    currentBook.durChapterPos = position
    currentBook.durChapterTitle = chapters.value[index]?.title || currentBook.durChapterTitle
    currentBook.durChapterTime = updatedAt
    syncShelfBook(currentBook)
    return true
  }

  function getPersistedReaderSession(): PersistedReaderSession | null {
    let session: PersistedReaderSession | null = null
    try {
      const raw = localStorage.getItem(READER_SESSION_KEY)
      if (!raw) return null
      session = JSON.parse(raw) as PersistedReaderSession | null
      if (!session?.snapshotId) return session

      const rawProgress = localStorage.getItem(READER_SESSION_PROGRESS_KEY)
      if (!rawProgress) return session
      const progress = JSON.parse(rawProgress) as PersistedReaderProgress | null
      if (!progress || progress.snapshotId !== session.snapshotId || !Number.isInteger(progress.currentIndex)) return session
      const chapter = session.chapters[progress.currentIndex]
      const ratio = progress.chapterScrollProgress
      if (!chapter || chapter.url !== progress.chapterUrl || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) return session

      return {
        ...session,
        currentIndex: progress.currentIndex,
        chapterScrollProgress: ratio,
        updatedAt: progress.updatedAt,
        book: {
          ...session.book,
          durChapterIndex: progress.currentIndex,
          durChapterPos: ratio,
          durChapterTime: progress.durChapterTime,
          durChapterTitle: chapter.title || session.book.durChapterTitle,
        },
      }
    } catch {
      return session
    }
  }

  async function restorePersistedSession() {
    if (loading.value || chaptersLoading.value) return false
    const session = getPersistedReaderSession()
    if (!session?.book || !session.chapters?.length) return false

    const requestId = ++loadBookRequestId
    const chapterRequestId = ++loadChapterRequestId
    loading.value = true
    book.value = session.book
    chapters.value = session.chapters
    sessionSnapshotId = session.snapshotId
    loadReadChapterHistory(session.book)

    const nextIndex = Math.max(0, Math.min(session.currentIndex || 0, session.chapters.length - 1))
    currentIndex.value = nextIndex
    try {
      const chapterContent = await fetchChapterContent(nextIndex)
      if (chapterContent == null || requestId !== loadBookRequestId || chapterRequestId !== loadChapterRequestId) return false
      chapterLoadIntent.value = 'resume'
      positionRestorePending.value = true
      const progress = nextIndex === session.book.durChapterIndex
        ? decodeServerProgress(session.book.durChapterPos ?? session.chapterScrollProgress)
        : session.chapterScrollProgress || 0
      setActiveChapterState(nextIndex, chapterContent, progress)
      markChapterAsRead(nextIndex)
      return true
    } catch {
      return false
    } finally {
      if (requestId === loadBookRequestId && chapterRequestId === loadChapterRequestId) loading.value = false
    }
  }

  function getReadHistoryStorageKey(currentBook?: Book | null) {
    if (!currentBook?.bookUrl) return ''
    return `${READER_READ_HISTORY_PREFIX}${currentBook.bookUrl}`
  }

  function buildReadChapterKey(index: number, chapter?: BookChapter | null, currentBook?: Book | null) {
    if (!currentBook?.bookUrl) return ''
    const sourceKey = currentBook.origin || 'default'
    if (chapter?.url) {
      return `${currentBook.bookUrl}::${sourceKey}::${chapter.url}`
    }
    return `${currentBook.bookUrl}::${sourceKey}::index:${index}`
  }

  function loadReadChapterHistory(currentBook?: Book | null) {
    const storageKey = getReadHistoryStorageKey(currentBook)
    if (!storageKey) {
      readChapterKeys.value = new Set()
      return
    }
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) {
        readChapterKeys.value = new Set()
        return
      }
      const parsed = JSON.parse(raw)
      readChapterKeys.value = new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [])
    } catch {
      readChapterKeys.value = new Set()
    }
  }

  function persistReadChapterHistory(currentBook?: Book | null) {
    const storageKey = getReadHistoryStorageKey(currentBook)
    if (!storageKey) return
    localStorage.setItem(storageKey, JSON.stringify(Array.from(readChapterKeys.value)))
  }

  function markChapterAsRead(index: number) {
    const key = buildReadChapterKey(index, chapters.value[index], book.value)
    if (!key || readChapterKeys.value.has(key)) return
    const next = new Set(readChapterKeys.value)
    next.add(key)
    readChapterKeys.value = next
    persistReadChapterHistory(book.value)
  }

  function isChapterRead(index: number) {
    return readChapterKeys.value.has(buildReadChapterKey(index, chapters.value[index], book.value))
  }

  /* ─── Auto reading ─── */
  const autoReading = ref(false)
  const autoReadingTimer = ref<number | null>(null)

  function toggleAutoReading() {
    isAutoScrolling.value = !isAutoScrolling.value
    autoReading.value = isAutoScrolling.value
  }

  function stopAutoReading() {
    isAutoScrolling.value = false
    autoReading.value = false
    if (autoReadingTimer.value) {
      clearInterval(autoReadingTimer.value)
      autoReadingTimer.value = null
    }
  }

  /* ─── TTS (Text To Speech) ─── */
  const isSpeaking = ref(false)
  const isSpeechLoading = ref(false)
  const isPaused = ref(false)
  const systemTtsNativeEventsReliable = ref(false)
  const voiceList = ref<SpeechSynthesisVoice[]>([])
  const speechConfig = reactive<SpeechConfig>(loadSpeechConfig())
  const openAISpeechConfigured = computed(() => {
    if (speechConfig.openaiSource === 'server') return true
    return !!speechConfig.openaiBaseUrl.trim()
  })
  const speechProviderLabel = computed(() => speechConfig.provider === 'openai' ? 'OpenAI Speech' : '系统语音')
  const speechStopAt = ref(0)
  let speechStopTimer: number | null = null
  let synth: SpeechSynthesis | null = typeof window !== 'undefined' ? window.speechSynthesis : null
  let currentUtterance: SpeechSynthesisUtterance | null = null
  let currentOpenAIAudio: HTMLAudioElement | null = null
  let currentOpenAIAudioUrl = ''
  let currentOpenAIAbortController: AbortController | null = null
  const preloadedOpenAIAudio = ref<PreloadedOpenAIAudio[]>([])
  let preloadGeneration = 0
  const inFlightPreloadKeys = new Set<string>()
  const inFlightOpenAIAudioRequests = new Map<string, Promise<Blob>>()
  let currentTTSSessionId = 0

  function logTTS(message: string, payload?: unknown) {
    void message
    void payload
  }

  function captureTTSCaller() {
    try {
      const stack = new Error().stack || ''
      return stack
        .split('\n')
        .slice(2, 5)
        .map((line) => line.trim())
        .join(' | ')
    } catch {
      return ''
    }
  }

  function beginTTSSession() {
    currentTTSSessionId += 1
    logTTS('begin session', { sessionId: currentTTSSessionId })
    return currentTTSSessionId
  }

  function isCurrentTTSSession(sessionId: number) {
    return sessionId === currentTTSSessionId
  }

  function saveSpeechConfig() {
    localStorage.setItem('reader-speechConfig', JSON.stringify(speechConfig))
  }

  function fetchVoices() {
    if (!synth) return
    voiceList.value = synth.getVoices().slice().sort((a, b) => {
      const aZh = a.lang.startsWith('zh-')
      const bZh = b.lang.startsWith('zh-')
      if (aZh && !bZh) return -1
      if (!aZh && bZh) return 1
      return a.lang.localeCompare(b.lang)
    })
    if (!speechConfig.voiceName && voiceList.value.length > 0) {
      const zhVoice = voiceList.value.find((v) => v.lang.startsWith('zh-'))
      speechConfig.voiceName = (zhVoice || voiceList.value[0]).name
      saveSpeechConfig()
    }
  }

  function setVoiceName(name: string) {
    speechConfig.voiceName = name
    saveSpeechConfig()
  }

  function setSpeechProvider(provider: SpeechProvider) {
    speechConfig.provider = provider
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechBaseUrl(url: string) {
    speechConfig.openaiBaseUrl = url.trim()
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechSource(source: OpenAISpeechSource) {
    speechConfig.openaiSource = source
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechApiKey(apiKey: string) {
    speechConfig.openaiApiKey = apiKey.trim()
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechModel(model: string) {
    speechConfig.openaiModel = model
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechVoice(voice: string) {
    speechConfig.openaiVoice = voice
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechFormat(format: OpenAISpeechFormat) {
    speechConfig.openaiFormat = format
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setOpenAISpeechRequestMode(mode: OpenAISpeechRequestMode) {
    speechConfig.openaiRequestMode = mode
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setSpeechRate(rate: number) {
    speechConfig.speechRate = rate
    clearPreloadedOpenAIAudio()
    saveSpeechConfig()
  }

  function setSpeechPitch(pitch: number) {
    speechConfig.speechPitch = pitch
    saveSpeechConfig()
  }

  function buildOpenAIAudioCacheKey(rawText: string) {
    return [
      speechConfig.openaiSource,
      speechConfig.openaiBaseUrl.trim(),
      speechConfig.openaiApiKey.trim(),
      speechConfig.openaiModel,
      speechConfig.openaiVoice,
      speechConfig.openaiFormat,
      speechConfig.speechRate.toFixed(1),
      rawText,
    ].join('::')
  }

  async function fetchOpenAIAudioBlob(rawText: string, signal?: AbortSignal) {
    return requestOpenAISpeechAudio({
      source: speechConfig.openaiSource,
      baseUrl: speechConfig.openaiBaseUrl,
      apiKey: speechConfig.openaiApiKey || undefined,
      input: rawText.slice(0, 4096),
      model: speechConfig.openaiModel,
      voice: speechConfig.openaiVoice,
      format: speechConfig.openaiFormat,
      speed: speechConfig.speechRate,
      signal,
    })
  }

  function getOrStartOpenAIAudioRequest(rawText: string, signal?: AbortSignal) {
    const key = buildOpenAIAudioCacheKey(rawText)
    const existing = inFlightOpenAIAudioRequests.get(key)
    if (existing) {
      return { key, promise: existing }
    }

    const promise = fetchOpenAIAudioBlob(rawText, signal).finally(() => {
      if (inFlightOpenAIAudioRequests.get(key) === promise) {
        inFlightOpenAIAudioRequests.delete(key)
      }
    })
    inFlightOpenAIAudioRequests.set(key, promise)
    return { key, promise }
  }

  function clearPreloadedOpenAIAudio() {
    preloadGeneration += 1
    inFlightPreloadKeys.clear()
    inFlightOpenAIAudioRequests.clear()
    preloadedOpenAIAudio.value = []
  }

  async function preloadOpenAITTS(rawText?: string | string[] | null) {
    if (speechConfig.provider !== 'openai' || !openAISpeechConfigured.value) return
    const texts = Array.isArray(rawText) ? rawText : [rawText || '']
    const normalizedTexts = texts.map((item) => item.trim()).filter(Boolean)
    if (!normalizedTexts.length) return
    const pendingTexts = normalizedTexts.filter((item) => {
      const key = buildOpenAIAudioCacheKey(item)
      return !preloadedOpenAIAudio.value.some((entry) => entry.key === key) && !inFlightPreloadKeys.has(key)
    })
    if (!pendingTexts.length) return

    const generation = preloadGeneration
    for (const text of pendingTexts.slice(0, OPENAI_AUDIO_PRELOAD_LIMIT)) {
      const key = buildOpenAIAudioCacheKey(text)
      inFlightPreloadKeys.add(key)
      const { promise } = getOrStartOpenAIAudioRequest(text)
      void promise
        .then((blob) => {
          if (generation !== preloadGeneration) return
          const nextQueue = preloadedOpenAIAudio.value.filter((entry) => entry.key !== key)
          nextQueue.push({ key, blob })
          preloadedOpenAIAudio.value = nextQueue
        })
        .catch(() => undefined)
        .finally(() => {
          inFlightPreloadKeys.delete(key)
        })
    }
  }

  function stopOpenAIAudioPlayback() {
    if (currentOpenAIAbortController) {
      currentOpenAIAbortController.abort()
      currentOpenAIAbortController = null
    }
    if (currentOpenAIAudio) {
      currentOpenAIAudio.onplay = null
      currentOpenAIAudio.onpause = null
      currentOpenAIAudio.onended = null
      currentOpenAIAudio.onerror = null
      currentOpenAIAudio.pause()
      currentOpenAIAudio.src = ''
      currentOpenAIAudio = null
    }
    if (currentOpenAIAudioUrl) {
      URL.revokeObjectURL(currentOpenAIAudioUrl)
      currentOpenAIAudioUrl = ''
    }
  }

  function clearSpeechStopTimer(resetConfig = true) {
    if (speechStopTimer) {
      clearTimeout(speechStopTimer)
      speechStopTimer = null
    }
    speechStopAt.value = 0
    if (resetConfig) {
      speechConfig.stopAfterMinutes = 0
      saveSpeechConfig()
    }
  }

  function setSpeechStopTimer(minutes: number) {
    clearSpeechStopTimer(false)
    const normalized = Math.max(0, Math.min(180, Math.round(minutes)))
    speechConfig.stopAfterMinutes = normalized
    saveSpeechConfig()
    if (!normalized) {
      speechStopAt.value = 0
      return
    }
    speechStopAt.value = Date.now() + normalized * 60 * 1000
    speechStopTimer = window.setTimeout(() => {
      stopTTS()
      clearSpeechStopTimer(false)
      speechConfig.stopAfterMinutes = 0
      saveSpeechConfig()
      appStore.showToast('朗读已按定时设置停止', 'success')
    }, normalized * 60 * 1000)
  }

  function startSystemTTS(rawText: string, options: TTSOptions, sessionId: number) {
    if (!synth) return
    isSpeechLoading.value = false
    if (!voiceList.value.length) {
      fetchVoices()
    }

    const utterance = new SpeechSynthesisUtterance(rawText)
    currentUtterance = utterance
    const safariSpeechFallback = isSafariSpeechFallbackMode() && !systemTtsNativeEventsReliable.value

    const selectedVoice = voiceList.value.find((voice) => voice.name === speechConfig.voiceName)
    utterance.lang = selectedVoice?.lang || 'zh-CN'
    utterance.voice = selectedVoice || null
    utterance.rate = speechConfig.speechRate
    utterance.pitch = speechConfig.speechPitch
    logTTS('system speak queued', {
      sessionId,
      voice: utterance.voice?.name || utterance.lang,
      rate: utterance.rate,
      pitch: utterance.pitch,
      text: rawText.slice(0, 80),
    })

    let completed = false
    let finishWatchdog: number | null = null
    const startedAt = Date.now()
    let lastProgressAt = startedAt
    let sawStart = false
    let sawBoundary = false
    let pausedStartedAt: number | null = null
    let pausedAccumulatedMs = 0

    const clearFinishWatchdog = () => {
      if (finishWatchdog) {
        clearTimeout(finishWatchdog)
        finishWatchdog = null
      }
    }

    const effectiveElapsed = () => {
      const now = Date.now()
      const currentPaused = pausedStartedAt ? now - pausedStartedAt : 0
      return now - startedAt - pausedAccumulatedMs - currentPaused
    }

    const finalizePlayback = (kind: 'end' | 'error' | 'interrupted', event?: SpeechSynthesisErrorEvent) => {
      if (completed) return
      completed = true
      clearFinishWatchdog()
      if (currentUtterance === utterance) {
        currentUtterance = null
      }
      if (!isCurrentTTSSession(sessionId)) return
      isSpeaking.value = false
      isPaused.value = false
      logTTS('system finalize', {
        sessionId,
        kind,
        error: event?.error,
        speaking: synth?.speaking,
        pending: synth?.pending,
      })
      if (kind === 'end') {
        options.onEnd?.()
        return
      }
      if (kind === 'error') {
        options.onError?.(event)
      }
    }

    const forceFinalizeEnd = (reason: string) => {
      logTTS('system watchdog force end', {
        sessionId,
        reason,
        speaking: synth?.speaking,
        pending: synth?.pending,
        elapsed: effectiveElapsed(),
        text: rawText.slice(0, 40),
      })
      finalizePlayback('end')
      window.setTimeout(() => {
        if (!isCurrentTTSSession(sessionId)) return
        try {
          synth?.cancel()
        } catch {
          // ignore platform-specific cancel errors
        }
      }, 0)
    }

    const scheduleFinishWatchdog = () => {
      clearFinishWatchdog()
      const estimatedMs = safariSpeechFallback
        ? Math.max(2400, Math.ceil((rawText.length / Math.max(0.6, speechConfig.speechRate)) * 235))
        : Math.max(2800, Math.ceil((rawText.length / Math.max(0.6, speechConfig.speechRate)) * 280))
      const noStartTimeoutMs = safariSpeechFallback
        ? estimatedMs + Math.max(400, Math.ceil(rawText.length * 22))
        : 0
      const hardTimeoutMs = safariSpeechFallback
        ? estimatedMs + Math.max(1800, Math.ceil(rawText.length * 80))
        : Math.min(120000, estimatedMs + Math.max(4000, Math.ceil(rawText.length * 120)))
      logTTS('system watchdog scheduled', {
        sessionId,
        estimatedMs,
        noStartTimeoutMs,
        hardTimeoutMs,
        safariSpeechFallback,
        text: rawText.slice(0, 40),
      })
      const checkFinish = () => {
        if (completed || !isCurrentTTSSession(sessionId) || currentUtterance !== utterance) return
        if (synth?.paused || isPaused.value) {
          if (pausedStartedAt == null) {
            pausedStartedAt = Date.now()
          }
          lastProgressAt = Date.now()
          finishWatchdog = window.setTimeout(checkFinish, 600)
          return
        }
        if (pausedStartedAt != null) {
          pausedAccumulatedMs += Date.now() - pausedStartedAt
          pausedStartedAt = null
        }
        const elapsed = effectiveElapsed()
        const idleMs = Date.now() - lastProgressAt
        if (!synth?.speaking && !synth?.pending) {
          logTTS('system watchdog finalize end', { sessionId })
          finalizePlayback('end')
          return
        }
        if (sawBoundary && idleMs > 1800 && elapsed > Math.max(2200, estimatedMs * 0.75)) {
          forceFinalizeEnd('boundary-idle')
          return
        }
        if (safariSpeechFallback && !sawStart && elapsed > noStartTimeoutMs) {
          forceFinalizeEnd('no-start-timeout')
          return
        }
        if (elapsed > hardTimeoutMs) {
          forceFinalizeEnd('hard-timeout')
          return
        }
        finishWatchdog = window.setTimeout(checkFinish, 600)
      }
      finishWatchdog = window.setTimeout(checkFinish, safariSpeechFallback ? Math.min(estimatedMs, 1200) : estimatedMs)
    }

    utterance.onstart = () => {
      if (!isCurrentTTSSession(sessionId) || currentUtterance !== utterance) return
      isSpeaking.value = true
      isPaused.value = false
      sawStart = true
      systemTtsNativeEventsReliable.value = true
      lastProgressAt = Date.now()
      logTTS('system onstart', { sessionId, text: rawText.slice(0, 40) })
      options.onStart?.()
    }
    utterance.onboundary = () => {
      if (!isCurrentTTSSession(sessionId) || currentUtterance !== utterance) return
      sawBoundary = true
      lastProgressAt = Date.now()
    }
    utterance.onend = () => {
      logTTS('system onend', { sessionId, text: rawText.slice(0, 40) })
      finalizePlayback('end')
    }
    utterance.onerror = (event) => {
      const interrupted = event.error === 'interrupted' || event.error === 'canceled'
      logTTS('system onerror', { sessionId, error: event.error, interrupted, text: rawText.slice(0, 40) })
      finalizePlayback(interrupted ? 'interrupted' : 'error', event)
    }

    synth.speak(utterance)
    logTTS('system speak invoked', {
      sessionId,
      speaking: synth.speaking,
      pending: synth.pending,
      text: rawText.slice(0, 40),
    })
    scheduleFinishWatchdog()
  }

  async function startOpenAITTS(rawText: string, options: TTSOptions, sessionId: number) {
    if (!openAISpeechConfigured.value) {
      const error = new Error('请先配置 OpenAI Speech')
      appStore.showToast(error.message, 'warning')
      options.onError?.(error)
      return
    }
    if (speechConfig.openaiSource === 'server') {
      const serverConfig = await aiBookStore.loadServerModelConfig()
      if (!serverConfig?.canUseServerModel) {
        const error = new Error('当前账号没有使用后端模型配置的权限')
        appStore.showToast(error.message, 'warning')
        options.onError?.(error)
        return
      }
      if (!serverConfig.config.speech.enabled) {
        const error = new Error('后端 OpenAI Speech 未启用')
        appStore.showToast(error.message, 'warning')
        options.onError?.(error)
        return
      }
      if (!isCurrentTTSSession(sessionId)) return
    }

    isSpeechLoading.value = true
    logTTS('openai speak queued', {
      sessionId,
      model: speechConfig.openaiModel,
      voice: speechConfig.openaiVoice,
      text: rawText.slice(0, 80),
    })
    const playBlob = (blob: Blob, controller: AbortController) => {
      if (controller.signal.aborted) return
      if (!isCurrentTTSSession(sessionId)) return
      isSpeechLoading.value = false
      currentOpenAIAudioUrl = URL.createObjectURL(blob)
      const audio = new Audio(currentOpenAIAudioUrl)
      currentOpenAIAudio = audio
      currentOpenAIAbortController = null

      audio.onplay = () => {
        if (!isCurrentTTSSession(sessionId) || currentOpenAIAudio !== audio) return
        isSpeaking.value = true
        isPaused.value = false
        logTTS('openai onplay', { sessionId, text: rawText.slice(0, 40) })
        options.onStart?.()
      }

      audio.onpause = () => {
        if (!isCurrentTTSSession(sessionId) || currentOpenAIAudio !== audio) return
        if (!audio.ended) {
          isPaused.value = true
          isSpeaking.value = false
        }
      }

      audio.onended = () => {
        if (currentOpenAIAudio === audio) {
          currentOpenAIAudio = null
        }
        if (!isCurrentTTSSession(sessionId)) return
        isSpeaking.value = false
        isPaused.value = false
        logTTS('openai onended', { sessionId, text: rawText.slice(0, 40) })
        if (currentOpenAIAudioUrl) {
          URL.revokeObjectURL(currentOpenAIAudioUrl)
          currentOpenAIAudioUrl = ''
        }
        options.onEnd?.()
      }

      audio.onerror = () => {
        if (currentOpenAIAudio === audio) {
          currentOpenAIAudio = null
        }
        if (!isCurrentTTSSession(sessionId)) return
        isSpeaking.value = false
        isPaused.value = false
        const error = new Error('OpenAI Speech 音频播放失败')
        logTTS('openai onerror', { sessionId, text: rawText.slice(0, 40) })
        options.onError?.(error)
      }

      return audio.play().catch((error: Error) => {
        if (!isCurrentTTSSession(sessionId)) return
        isSpeechLoading.value = false
        isSpeaking.value = false
        isPaused.value = false
        currentOpenAIAudio = null
        logTTS('openai play catch', { sessionId, message: error.message, text: rawText.slice(0, 40) })
        options.onError?.(error)
      })
    }

    const controller = new AbortController()
    currentOpenAIAbortController = controller

    const key = buildOpenAIAudioCacheKey(rawText)
    const cached = preloadedOpenAIAudio.value.find((entry) => entry.key === key)
    if (cached) {
      void Promise.resolve(playBlob(cached.blob, controller))
      return
    }

    const inFlight = inFlightOpenAIAudioRequests.get(key)
    if (inFlight) {
      void inFlight.then((blob) => {
        return playBlob(blob, controller)
      }).catch((error: Error) => {
        if (controller.signal.aborted || !isCurrentTTSSession(sessionId)) return
        isSpeechLoading.value = false
        isSpeaking.value = false
        isPaused.value = false
        currentOpenAIAbortController = null
        currentOpenAIAudio = null
        logTTS('openai inflight catch', { sessionId, message: error.message, text: rawText.slice(0, 40) })
        options.onError?.(error)
      })
      return
    }

    const started = getOrStartOpenAIAudioRequest(rawText, controller.signal)
    void started.promise.then((blob) => {
      return playBlob(blob, controller)
    }).catch((error: Error) => {
      if (controller.signal.aborted || !isCurrentTTSSession(sessionId)) return
      isSpeechLoading.value = false
      isSpeaking.value = false
      isPaused.value = false
      currentOpenAIAbortController = null
      currentOpenAIAudio = null
      logTTS('openai request catch', { sessionId, message: error.message, text: rawText.slice(0, 40) })
      appStore.showToast(error.message || 'OpenAI Speech 请求失败', 'error')
      options.onError?.(error)
    })
  }

  function startTTS(text?: string, options: TTSOptions = {}, interruptCurrent = true) {
    const hasActiveSystemSpeech = !!synth && (synth.speaking || synth.pending || !!currentUtterance)
    const hasActiveOpenAISpeech = !!currentOpenAIAudio || !!currentOpenAIAbortController

    if (interruptCurrent && (hasActiveSystemSpeech || hasActiveOpenAISpeech || isSpeaking.value || isSpeechLoading.value)) {
      stopTTS(false)
    }

    const rawText = (text || content.value.replace(/<[^>]+>/g, '')).trim()
    if (!rawText) return

    const sessionId = beginTTSSession()
    logTTS('startTTS', {
      sessionId,
      provider: speechConfig.provider,
      interruptCurrent,
      text: rawText.slice(0, 80),
    })

    if (
      !interruptCurrent &&
      speechConfig.provider === 'system' &&
      synth &&
      !synth.speaking &&
      isSafariSpeechFallbackMode() &&
      !systemTtsNativeEventsReliable.value
    ) {
      try {
        logTTS('startTTS cleanup idle system synth', { sessionId })
        synth.cancel()
      } catch {
        // ignore platform-specific cancel errors
      }
    }

    if (speechConfig.provider === 'openai') {
      void startOpenAITTS(rawText, options, sessionId)
      return
    }

    startSystemTTS(rawText, options, sessionId)
  }

  function pauseTTS() {
    if (speechConfig.provider === 'openai') {
      if (!currentOpenAIAudio) return
      if (currentOpenAIAudio.paused) {
        void currentOpenAIAudio.play()
        isPaused.value = false
        isSpeaking.value = true
      } else {
        currentOpenAIAudio.pause()
        isPaused.value = true
        isSpeaking.value = false
      }
      return
    }

    if (!synth) return
    if (synth.speaking && !synth.paused) {
      synth.pause()
      isPaused.value = true
    } else if (synth.paused) {
      synth.resume()
      isPaused.value = false
    }
  }

  function stopTTS(resetCallbacks = true) {
    const sessionId = beginTTSSession()
    logTTS('stopTTS', {
      sessionId,
      resetCallbacks,
      provider: speechConfig.provider,
      caller: captureTTSCaller(),
    })
    if (synth) {
      synth.cancel()
      currentUtterance = null
    }
    stopOpenAIAudioPlayback()
    isSpeechLoading.value = false
    isSpeaking.value = false
    isPaused.value = false
    if (resetCallbacks) {
      clearSpeechStopTimer()
    }
  }

  /* ─── Book / chapter ops ─── */
  async function loadBook(b: Book): Promise<Book | null> {
    const requestId = ++loadBookRequestId
    chapterLoadIntent.value = null
    positionRestorePending.value = false
    loading.value = true
    chaptersLoading.value = true

    let hydratedBook = b
    if (!isLocalBook(b)) {
      try {
        const freshBook = await getShelfBook(b.bookUrl)
        if (freshBook) {
          const preservedBookFields = { ...b }
          Object.assign(preservedBookFields, freshBook)
          if (b.cachedChapterCount !== undefined) preservedBookFields.cachedChapterCount = b.cachedChapterCount
          if (b.browserCachedChapterCount !== undefined) preservedBookFields.browserCachedChapterCount = b.browserCachedChapterCount
          hydratedBook = preservedBookFields
        }
      } catch {
        // Keep the caller's book as a fallback when the shelf request fails.
      }
    }

    if (requestId !== loadBookRequestId) return null

    book.value = hydratedBook
    syncShelfBook(hydratedBook)
    sessionSnapshotId = undefined
    chapters.value = []
    content.value = ''
    readingStatsStore.markBookOpened(hydratedBook.bookUrl)
    currentIndex.value = hydratedBook.durChapterIndex || 0
    chapterScrollProgress.value = decodeServerProgress(hydratedBook.durChapterPos)
    preloadedContent.value.clear()
    loadReadChapterHistory(hydratedBook)
    progressDirty.value = false
    lastServerProgressKey.value = ''

    try {
      const nextChapters = isLocalBook(hydratedBook)
        ? await getChapterList({
            bookUrl: hydratedBook.bookUrl,
            bookSourceUrl: hydratedBook.origin,
          })
        : await getCachedChapterList(hydratedBook)
      if (requestId !== loadBookRequestId) return null
      chapters.value = nextChapters
      saveReaderSession()
      return hydratedBook
    } catch (error) {
      if (requestId === loadBookRequestId) {
        loading.value = false
        book.value = null
        chapters.value = []
      }
      throw error
    } finally {
      if (requestId === loadBookRequestId) {
        loading.value = false
        chaptersLoading.value = false
      }
    }
  }

  function setActiveChapterState(index: number, chapterContent: string, progress = 0) {
    const openedAt = Date.now()
    currentIndex.value = index
    content.value = chapterContent
    chapterScrollProgress.value = Math.max(0, Math.min(1, progress))
    if (book.value) {
      book.value.durChapterIndex = index
      book.value.durChapterTitle = chapters.value[index]?.title || book.value.durChapterTitle
      // Opening a chapter updates recents without making an old server ratio newer than local progress.
      if (!positionRestorePending.value || chapterLoadIntent.value !== 'resume') book.value.durChapterTime = openedAt
      const shelfBook = shelfStore.books.find((item) => item.bookUrl === book.value?.bookUrl)
      if (shelfBook) {
        shelfBook.durChapterIndex = book.value.durChapterIndex
        shelfBook.durChapterTitle = book.value.durChapterTitle
        shelfBook.durChapterTime = book.value.durChapterTime
      }
    }
    syncLocalBookProgress(chapterScrollProgress.value)
    if (book.value) {
      saveRecentReadBook({ ...book.value, durChapterTime: openedAt })
    }
    localStorage.setItem('reader-currentIndex', String(index))
    if (sessionSnapshotId) saveReaderSessionProgress()
    else saveReaderSession()
    markProgressDirty()
  }

  function beginChapterLoadIntent(intent: 'start') {
    chapterLoadIntent.value = intent
    positionRestorePending.value = true
  }

  /**
   * Releases the position-restore gate. Pass the intent the load was started with
   * so a stale call cannot release a newer load; omit it to release unconditionally
   * on paths that never started a load (no storage key / unparsable saved position),
   * which would otherwise leave the gate closed and block every later progress save.
   * Starting a chapter from the top persists through the normal dirty-progress flow
   * (or the continuous reader after scrolling), so this never forces a write.
   */
  function completeChapterLoadIntent(intent?: 'resume' | 'start') {
    if (intent && chapterLoadIntent.value !== intent) return
    chapterLoadIntent.value = null
    positionRestorePending.value = false
  }

  async function persistProgress(index = currentIndex.value, progress = chapterScrollProgress.value) {
    if (positionRestorePending.value || chapterLoadIntent.value === 'start') return
    const payload = currentServerProgressPayload(index, progress)
    if (!payload) return
    await saveBookProgress(payload).then(() => {
      const syncedActiveProgress = syncPersistedProgress(payload.bookUrl, payload.index, payload.position)
      if (syncedActiveProgress) {
        progressDirty.value = false
        lastServerProgressKey.value = `${payload.bookUrl}::${payload.index}::${payload.position}`
      }
    }).catch(() => undefined)
  }

  async function flushProgressToServer(force = false) {
    if (positionRestorePending.value || chapterLoadIntent.value === 'start') return
    const payload = currentServerProgressPayload()
    if (!payload) return
    const nextKey = `${payload.bookUrl}::${payload.index}::${payload.position}`
    if (!force && !progressDirty.value && lastServerProgressKey.value === nextKey) return
    await persistProgress(payload.index, chapterScrollProgress.value)
  }

  function flushProgressToServerKeepalive(force = false) {
    if (positionRestorePending.value || chapterLoadIntent.value === 'start') return
    const payload = currentServerProgressPayload()
    if (!payload || typeof fetch === 'undefined') return
    const nextKey = `${payload.bookUrl}::${payload.index}::${payload.position}`
    if (!force && !progressDirty.value && lastServerProgressKey.value === nextKey) return

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    const token = localStorage.getItem('accessToken')
    if (token) {
      headers.Authorization = token
    }

    void fetch('/reader3/saveBookProgress', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined)
    progressDirty.value = false
    lastServerProgressKey.value = nextKey
  }

  async function fetchChapterContent(index: number, forceRefresh = false) {
    const currentBook = book.value
    if (!currentBook || !chapters.value[index]) return null

    if (!forceRefresh && preloadedContent.value.has(index)) {
      return preloadedContent.value.get(index) || null
    }

    const chapter = chapters.value[index]

    const isLocal = isLocalBook(currentBook)
    const useBrowserCache = !isLocal
    const browserCached = useBrowserCache
      ? await getBrowserCachedChapter(currentBook.bookUrl, chapter.url).catch(() => null)
      : null

    if (!forceRefresh && browserCached) {
      return browserCached
    }

    if (!appStore.isOnline && !isLocal) {
      if (browserCached) {
        return browserCached
      }
      throw new Error('当前处于离线状态，且该章节未缓存到浏览器')
    }

    let chapterContent = ''
    try {
      chapterContent = await getBookContent({
        chapterUrl: chapter.url,
        bookSourceUrl: currentBook.origin,
        refresh: forceRefresh ? 1 : 0,
      })
    } catch (error) {
      if (browserCached) {
        appStore.showToast('网络请求失败，已切换到本地缓存章节', 'warning')
        return browserCached
      }
      throw error
    }

    if (useBrowserCache) {
      await setBrowserCachedChapter({
        bookUrl: currentBook.bookUrl,
        chapterUrl: chapter.url,
        chapterTitle: chapter.title,
        content: chapterContent,
      }).catch(() => undefined)
    }

    return chapterContent
  }

  async function loadChapter(
    index: number,
    forceRefresh = false,
    options: { intent?: 'resume' | 'start' } = {},
  ) {
    if (!book.value || !chapters.value[index]) return

    const targetBookUrl = book.value.bookUrl
    const targetLoadRequestId = loadBookRequestId
    const requestId = ++loadChapterRequestId
    loading.value = true
    try {
      const chapterContent = await fetchChapterContent(index, forceRefresh)
      if (
        chapterContent == null
        || book.value?.bookUrl !== targetBookUrl
        || loadBookRequestId !== targetLoadRequestId
        || requestId !== loadChapterRequestId
      ) return

      const previousSavedIndex = book.value.durChapterIndex ?? 0
      const previousSavedProgress = decodeServerProgress(book.value.durChapterPos)
      const intent = options.intent ?? 'resume'
      const shouldResume = intent === 'resume' && index === previousSavedIndex
      const initialProgress = shouldResume ? previousSavedProgress : 0

      chapterLoadIntent.value = intent
      positionRestorePending.value = shouldResume || intent === 'start'
      setActiveChapterState(index, chapterContent, initialProgress)
      markChapterAsRead(index)
      readingStatsStore.markChapterRead(book.value.bookUrl, index, chapters.value.length)

      if (!shouldResume && intent !== 'start') {
        positionRestorePending.value = false
        await persistProgress(index, 0)
      } else if (!shouldResume && !options.intent) {
        positionRestorePending.value = false
      }

      if (config.enablePreload) {
        setTimeout(() => preloadAroundChapter(index), forceRefresh ? 1500 : 1000)
      }
    } finally {
      if (requestId === loadChapterRequestId && loadBookRequestId === targetLoadRequestId) loading.value = false
    }
  }

  async function preloadAroundChapter(index: number) {
    if (!book.value || !config.enablePreload) return
    const targets = [index + 1, index + 2, index - 1]
      .filter((target, pos, list) => target >= 0 && target < chapters.value.length && list.indexOf(target) === pos)
    for (const target of targets) {
      await preloadNextChapter(target)
    }
  }

  async function preloadNextChapter(index: number) {
    if (!book.value || !config.enablePreload || index >= chapters.value.length || preloadedContent.value.has(index)) return
    
    // Keep max 3 preloaded chapters
    if (preloadedContent.value.size > 3) {
      const firstKey = preloadedContent.value.keys().next().value
      if (firstKey !== undefined) preloadedContent.value.delete(firstKey)
    }

    const requestId = loadBookRequestId
    try {
      const res = await fetchChapterContent(index)
      if (!res || requestId !== loadBookRequestId) return
      preloadedContent.value.set(index, res)
    } catch { /* ignore */ }
  }

  function normalizeChapterTitle(title?: string) {
    return (title || '')
      .replace(/\s+/g, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .toLowerCase()
  }

  function resolveChapterIndexByTitle(list: BookChapter[], targetTitle?: string, fallbackIndex = 0) {
    if (!list.length) return 0
    const normalizedTarget = normalizeChapterTitle(targetTitle)
    if (!normalizedTarget) {
      return Math.max(0, Math.min(list.length - 1, fallbackIndex))
    }

    const exactIndex = list.findIndex((chapter) => normalizeChapterTitle(chapter.title) === normalizedTarget)
    if (exactIndex >= 0) return exactIndex

    const partialIndex = list.findIndex((chapter) => {
      const title = normalizeChapterTitle(chapter.title)
      return title.includes(normalizedTarget) || normalizedTarget.includes(title)
    })
    if (partialIndex >= 0) return partialIndex

    return Math.max(0, Math.min(list.length - 1, fallbackIndex))
  }

  /* ─── Switch Source ─── */
  async function switchSource(newUrl: string, sourceUrl: string) {
    if (!book.value) return
    const activeBookUrl = book.value.bookUrl
    const activeLoadRequestId = loadBookRequestId
    const previousChapterTitle = currentChapter.value?.title || book.value.durChapterTitle
    const previousIndex = currentIndex.value
    const previousProgress = chapterScrollProgress.value
    loading.value = true
    try {
      const updatedBook = await apiSetBookSource({
        bookUrl: activeBookUrl,
        newUrl,
        bookSourceUrl: sourceUrl,
      })
      if (
        !updatedBook
        || book.value?.bookUrl !== activeBookUrl
        || loadBookRequestId !== activeLoadRequestId
      ) return null

      const loadedBook = await loadBook(updatedBook)
      if (!loadedBook || book.value?.bookUrl !== activeBookUrl) return null
      const targetIndex = resolveChapterIndexByTitle(
        chapters.value,
        previousChapterTitle,
        typeof updatedBook.durChapterIndex === 'number' ? updatedBook.durChapterIndex : previousIndex,
      )
      await loadChapter(targetIndex)
      setChapterScrollProgress(previousProgress)
      await shelfStore.fetchBooks().catch(() => undefined)
      return updatedBook
    } finally {
      loading.value = false
    }
  }

  async function refreshContent() {
    if (!book.value || !chapters.value[currentIndex.value]) return
    loading.value = true
    try {
      const chapterContent = await fetchChapterContent(currentIndex.value, true)
      if (chapterContent == null) return
      setActiveChapterState(currentIndex.value, chapterContent, chapterScrollProgress.value)
      void preloadAroundChapter(currentIndex.value)
    } finally {
      loading.value = false
    }
  }

  async function refreshChapters() {
    if (!book.value) return
    const targetBookUrl = book.value.bookUrl
    const targetLoadRequestId = loadBookRequestId
    chaptersLoading.value = true
    try {
      preloadedContent.value.clear()
      const refreshedChapters = isLocalBook(book.value)
        ? await getChapterList({
            bookUrl: targetBookUrl,
            bookSourceUrl: book.value.origin,
            refresh: 1,
          })
        : await getCachedChapterList(book.value, { refresh: true })
      if (book.value?.bookUrl !== targetBookUrl || loadBookRequestId !== targetLoadRequestId) return
      sessionSnapshotId = undefined
      chapters.value = refreshedChapters
      const targetIndex = Math.max(0, Math.min(chapters.value.length - 1, currentIndex.value))
      if (chapters.value[targetIndex]) {
        await loadChapter(targetIndex, true)
      }
    } finally {
      if (book.value?.bookUrl === targetBookUrl && loadBookRequestId === targetLoadRequestId) {
        chaptersLoading.value = false
      }
    }
  }

  function setChapterScrollProgress(value: number) {
    if (positionRestorePending.value) return
    chapterScrollProgress.value = Math.max(0, Math.min(1, value))
    syncLocalBookProgress(chapterScrollProgress.value)
    saveReaderSessionProgress()
    markProgressDirty()
  }

  async function nextChapter() {
    if (hasNext.value) {
      const completedBook = book.value ? { ...book.value } : null
      const completedChapter = currentChapter.value ? { ...currentChapter.value } : null
      const completedContent = content.value
      await loadChapter(currentIndex.value + 1)
      if (completedBook && completedChapter && completedContent) {
        void aiBookStore.autoUpdateCompletedChapter({
          book: completedBook,
          chapter: completedChapter,
          chapterContent: completedContent,
          chapters: chapters.value,
        })
      }
    }
  }

  async function prevChapter() {
    if (hasPrev.value) {
      await loadChapter(currentIndex.value - 1)
    }
  }

  /* ─── Replace Rules ─── */
  async function fetchReplaceRules() {
    try {
      replaceRules.value = await getReplaceRules()
    } catch { /* ignore */ }
  }

  /* ─── Bookmarks ─── */
  async function fetchBookmarks() {
    try {
      const all = await getBookmarks()
      // Filter for current book
      if (book.value) {
        bookmarks.value = all.filter(b => b.bookName === book.value?.name && b.bookAuthor === book.value?.author)
      } else {
        bookmarks.value = all
      }
    } catch { /* ignore */ }
  }

  async function addBookmark(pos: number = 0, snippet: string = '') {
    if (!book.value || !currentChapter.value) return
    const b: Bookmark = {
      bookName: book.value.name,
      bookAuthor: book.value.author,
      chapterIndex: currentIndex.value,
      chapterName: currentChapter.value.title,
      chapterPos: pos,
      bookText: snippet || content.value.slice(0, 50).replace(/<[^>]+>/g, ''),
      time: Date.now(),
      content: '',
    }
    await saveBookmark(b)
    await fetchBookmarks()
  }

  async function removeBookmark(b: Bookmark) {
    await apiDeleteBookmark(b)
    await fetchBookmarks()
  }

  async function removeBookmarks(items: Bookmark[]) {
    if (!items.length) return
    await apiDeleteBookmarks(items)
    await fetchBookmarks()
  }

  function clear() {
    loadBookRequestId += 1
    sessionSnapshotId = undefined
    loading.value = false
    chaptersLoading.value = false
    progressDirty.value = false
    lastServerProgressKey.value = ''
    book.value = null
    chapters.value = []
    content.value = ''
    currentIndex.value = 0
    chapterScrollProgress.value = 0
    chapterLoadIntent.value = null
    positionRestorePending.value = false
    readChapterKeys.value = new Set()
    stopAutoReading()
  }

  /* ─── Panel visibility ─── */
  const activePanel = ref<ReaderPanel>(null)
  const panelParent = ref<ReaderPanel>(null)

  function openPanel(panel: ReaderPanel, parent: ReaderPanel = null) {
    activePanel.value = panel
    panelParent.value = parent
  }

  function togglePanel(panel: ReaderPanel, parent: ReaderPanel = null) {
    if (activePanel.value === panel) {
      closePanel()
      return
    }
    openPanel(panel, parent)
  }

  function backPanel() {
    if (panelParent.value) {
      activePanel.value = panelParent.value
      panelParent.value = null
      return
    }
    activePanel.value = null
  }

  function closePanel() {
    activePanel.value = null
    panelParent.value = null
  }

  return {
    book, chapters, currentIndex, content, loading, chaptersLoading,
    currentChapter, hasNext, hasPrev, readingProgress,
      loadBook, loadChapter, fetchChapterContent, setActiveChapterState, refreshContent, nextChapter, prevChapter, clear,
      chapterScrollProgress, setChapterScrollProgress, chapterLoadIntent, positionRestorePending, beginChapterLoadIntent, completeChapterLoadIntent,
      getPersistedReaderSession, restorePersistedSession,
      persistProgress, flushProgressToServer, flushProgressToServerKeepalive,
      config, updateConfig, resetConfig, saveConfig,
    themeIndex, isNight, currentTheme, setThemeIndex, toggleNight,
    autoReading, autoReadingTimer, toggleAutoReading, stopAutoReading,
    activePanel, openPanel, togglePanel, backPanel, closePanel,
    bookmarks, fetchBookmarks, addBookmark, removeBookmark, removeBookmarks,
    readChapterKeys, isChapterRead, markChapterAsRead,
    replaceRules, fetchReplaceRules,
    switchSource, preloadNextChapter, preloadAroundChapter,
    refreshChapters,
    isSpeaking, isSpeechLoading, isPaused, startTTS, pauseTTS, stopTTS,
    voiceList, speechConfig, speechStopAt, speechProviderLabel, openAISpeechConfigured,
    systemTtsNativeEventsReliable,
    fetchVoices, setVoiceName, setSpeechProvider, setSpeechRate, setSpeechPitch, setSpeechStopTimer, clearSpeechStopTimer,
    setOpenAISpeechSource, setOpenAISpeechBaseUrl, setOpenAISpeechApiKey, setOpenAISpeechModel, setOpenAISpeechVoice, setOpenAISpeechFormat, setOpenAISpeechRequestMode, preloadOpenAITTS,
    displayContent, processContentForDisplay,
    isAutoScrolling,
  }
})
