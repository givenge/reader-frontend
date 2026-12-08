import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  getBookshelfWithCacheInfo,
  getBookGroups,
  deleteBook as apiDeleteBook,
  deleteBooks as apiDeleteBooks,
  saveBookGroup as apiSaveBookGroup,
  deleteBookGroup as apiDeleteBookGroup,
  saveBooks as apiSaveBooks,
  updateBooksGroup as apiUpdateBooksGroup,
} from '../api/bookshelf'
import type { Book, BookGroup, SearchBook } from '../types'
import { deleteBrowserBookCache, listBrowserCacheSummary } from '../utils/browserCache'
import { pullChapterListFromServer } from '../utils/browserTocCache'
import { isLocalBook } from '../utils/localBook'
import { clearRecentReadBooks, getRecentReadBookKey, loadRecentReadBooks, removeRecentReadBook } from '../utils/recentBooks'

const TOC_CACHE_REFRESH_CONCURRENCY = 3

interface TocCacheRefreshResult {
  total: number
  refreshed: number
  failed: number
}

export const useBookshelfStore = defineStore('bookshelf', () => {
  // ─── Bookshelf ───
  const books = ref<Book[]>([])
  const recentBooks = ref<Book[]>([])
  const loading = ref(false)
  const refreshing = ref(false)
  const sorting = ref(false)
  const openOrders = new Map<string, string[]>()

  function openOrderKey() {
    const prefix = 'reader-shelf-open-order:'
    try {
      const token = localStorage.getItem('accessToken')?.trim() || ''
      const separator = token.indexOf(':')
      return separator > 0 ? `${prefix}${token.slice(0, separator)}` : prefix
    } catch { return prefix }
  }

  function getOpenOrder(key: string) {
    const cached = openOrders.get(key)
    if (cached) return cached
    let order: string[] = []
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) || '[]')
      if (Array.isArray(stored)) order = stored.filter((url): url is string => typeof url === 'string')
    } catch { /* Storage may be unavailable. */ }
    openOrders.set(key, order)
    return order
  }

  function setOpenOrder(key: string, order: string[]) {
    openOrders.set(key, order)
    try {
      if (order.length) localStorage.setItem(key, JSON.stringify(order))
      else localStorage.removeItem(key)
    } catch { /* Keep the order in memory if storage is unavailable. */ }
  }

  function applyOpenOrder(shelf: Book[], order: string[]) {
    if (!order.length) return shelf
    const byUrl = new Map(shelf.map((book) => [book.bookUrl, book]))
    const opened: Book[] = []
    for (const url of order) {
      const book = byUrl.get(url)
      if (book) {
        opened.push(book)
        byUrl.delete(url)
      }
    }
    return [...opened, ...byUrl.values()]
  }

  function applySavedOpenOrder(shelf: Book[]) {
    const key = openOrderKey()
    const order = getOpenOrder(key)
    if (!order.length) return shelf
    const urls = new Set(shelf.map((book) => book.bookUrl))
    const present = order.filter((url) => urls.has(url))
    if (present.length !== order.length) setOpenOrder(key, present)
    return applyOpenOrder(shelf, present)
  }

  async function refreshRecentBooks(browserCounts?: Map<string, number>) {
    const browserMap = browserCounts ?? new Map(
      (await listBrowserCacheSummary().catch(() => [])).map((item) => [item.bookUrl, item.cachedChapterCount]),
    )
    const shelfMap = new Map(books.value.map((book) => [getRecentReadBookKey(book), book]))
    recentBooks.value = loadRecentReadBooks().map((entry) => {
      const shelfBook = shelfMap.get(getRecentReadBookKey(entry))
      const merged = shelfBook
        ? {
            ...entry,
            ...shelfBook,
            recentReadAt: entry.recentReadAt,
            durChapterTime: entry.recentReadAt,
          }
        : entry
      return {
        ...merged,
        browserCachedChapterCount: isLocalBook(merged) ? 0 : browserMap.get(merged.bookUrl) || merged.browserCachedChapterCount || 0,
      }
    })
  }

  async function removeRecentBook(book: Pick<Book, 'bookUrl' | 'origin'>) {
    removeRecentReadBook(book)
    await refreshRecentBooks()
  }

  async function clearAllRecentBooks() {
    clearRecentReadBooks()
    await refreshRecentBooks()
  }

  async function fetchBooks() {
    loading.value = true
    try {
      const [serverBooks, browserSummaries] = await Promise.all([
        getBookshelfWithCacheInfo(),
        listBrowserCacheSummary().catch(() => []),
      ])
      const browserMap = new Map(browserSummaries.map((item) => [item.bookUrl, item.cachedChapterCount]))
      books.value = applySavedOpenOrder(serverBooks.map((book) => ({
        ...book,
        browserCachedChapterCount: isLocalBook(book) ? 0 : browserMap.get(book.bookUrl) || 0,
      })))
      await refreshRecentBooks(browserMap)
    } finally {
      loading.value = false
    }
  }

  async function refreshRemoteTocCaches(serverBooks: Book[]): Promise<TocCacheRefreshResult> {
    const remoteBooks = serverBooks.filter((book) => !isLocalBook(book))
    let nextIndex = 0
    let refreshed = 0
    let failed = 0

    const workers = Array.from(
      { length: Math.min(TOC_CACHE_REFRESH_CONCURRENCY, remoteBooks.length) },
      async () => {
        while (nextIndex < remoteBooks.length) {
          const book = remoteBooks[nextIndex]
          nextIndex += 1
          try {
            await pullChapterListFromServer(book)
            refreshed += 1
          } catch {
            failed += 1
          }
        }
      },
    )

    await Promise.all(workers)
    return { total: remoteBooks.length, refreshed, failed }
  }

  async function refreshBooks(): Promise<TocCacheRefreshResult> {
    refreshing.value = true
    try {
      const [serverBooks, browserSummaries] = await Promise.all([
        getBookshelfWithCacheInfo(),
        listBrowserCacheSummary().catch(() => []),
      ])
      const browserMap = new Map(browserSummaries.map((item) => [item.bookUrl, item.cachedChapterCount]))
      books.value = applySavedOpenOrder(serverBooks.map((book) => ({
        ...book,
        browserCachedChapterCount: isLocalBook(book) ? 0 : browserMap.get(book.bookUrl) || 0,
      })))
      const tocResult = await refreshRemoteTocCaches(serverBooks)
      await refreshRecentBooks(browserMap)
      return tocResult
    } finally {
      refreshing.value = false
    }
  }

  async function removeBook(book: Book) {
    await apiDeleteBook(book)
    await deleteBrowserBookCache(book.bookUrl).catch(() => undefined)
    books.value = applySavedOpenOrder(books.value.filter((b) => b.bookUrl !== book.bookUrl))
    await refreshRecentBooks()
  }

  // ─── Groups ───
  const groups = ref<BookGroup[]>([])
  const activeGroupId = ref<number>(-1) // -1 = all

  const displayGroups = computed(() => {
    const all: BookGroup = { groupId: -1, groupName: '全部' }
    const ungrouped: BookGroup = { groupId: 0, groupName: '未分组' }
    return [all, ...groups.value, ungrouped]
  })

  const filteredBooks = computed(() => {
    if (activeGroupId.value === -1) return books.value
    if (activeGroupId.value === 0) {
      return books.value.filter((b) => !b.group || b.group === 0)
    }
    return books.value.filter(
      (b) => b.group && (b.group & activeGroupId.value) !== 0
    )
  })

  async function fetchGroups() {
    try {
      groups.value = await getBookGroups()
    } catch {
      groups.value = []
    }
  }

  async function saveGroup(groupName: string, groupId = 0) {
    await apiSaveBookGroup({
      groupId,
      groupName,
      orderNo: groups.value.length,
    })
    await fetchGroups()
    return groups.value.find((group) => group.groupName === groupName)?.groupId || groupId
  }

  async function removeGroup(groupId: number) {
    await apiDeleteBookGroup(groupId)
    groups.value = groups.value.filter((group) => group.groupId !== groupId)
    books.value = books.value.map((book) => {
      if (book.group && (book.group & groupId) !== 0) {
        return { ...book, group: book.group & ~groupId }
      }
      return book
    })
  }

  // ─── Search ───
  const searchResults = ref<SearchBook[]>([])
  const isSearching = ref(false)
  const searchKey = ref('')
  const searchScope = ref<'all' | 'group' | 'source'>('source')
  const searchGroup = ref('')
  const searchSourceUrl = ref('')

  function startSearch(key: string, options: {
    scope?: 'all' | 'group' | 'source'
    group?: string
    sourceUrl?: string
  } = {}) {
    const nextKey = key.trim()
    if (!nextKey) {
      clearSearch()
      return
    }

    searchScope.value = options.scope || 'source'
    searchGroup.value = options.group || ''
    searchSourceUrl.value = options.sourceUrl || ''
    searchKey.value = nextKey
  }

  function clearSearch() {
    searchResults.value = []
    searchKey.value = ''
    isSearching.value = false
    searchScope.value = 'source'
    searchGroup.value = ''
    searchSourceUrl.value = ''
  }

  const isSearchMode = computed(() => searchKey.value.length > 0)

  // ─── Edit mode and Selection ───
  const editMode = ref(false)
  const selectedBookUrls = ref<Set<string>>(new Set())

  function toggleSelection(url: string) {
    if (selectedBookUrls.value.has(url)) {
      selectedBookUrls.value.delete(url)
    } else {
      selectedBookUrls.value.add(url)
    }
  }

  function selectAll() {
    filteredBooks.value.forEach(b => selectedBookUrls.value.add(b.bookUrl))
  }

  function clearSelection() {
    selectedBookUrls.value.clear()
  }

  async function bulkDelete() {
    const toDelete = books.value
      .filter(b => selectedBookUrls.value.has(b.bookUrl))
      .map(b => ({ bookUrl: b.bookUrl, origin: b.origin }))
    
    if (toDelete.length === 0) return
    await apiDeleteBooks(toDelete as Book[])
    await Promise.all(toDelete.map((book) => deleteBrowserBookCache(book.bookUrl).catch(() => undefined)))
    books.value = applySavedOpenOrder(books.value.filter(b => !selectedBookUrls.value.has(b.bookUrl)))
    clearSelection()
  }

  async function bulkSetGroup(groupId: number) {
    const urls = Array.from(selectedBookUrls.value)
    if (!urls.length) return
    await apiUpdateBooksGroup(urls, groupId)
    // Refresh to get updated groups
    await fetchBooks()
    clearSelection()
  }

  async function reorderBooks(draggedUrl: string, targetUrl: string) {
    if (sorting.value || !draggedUrl || !targetUrl || draggedUrl === targetUrl) return

    const snapshot = books.value.slice()
    const fromIndex = snapshot.findIndex((book) => book.bookUrl === draggedUrl)
    const toIndex = snapshot.findIndex((book) => book.bookUrl === targetUrl)
    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return

    const next = snapshot.slice()
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved)

    const key = openOrderKey()
    const previousOrder = getOpenOrder(key)
    if (previousOrder.length) setOpenOrder(key, [])
    books.value = next
    sorting.value = true
    try {
      await apiSaveBooks(next)
    } catch (error) {
      const openedWhileSaving = getOpenOrder(key)
      if (previousOrder.length) setOpenOrder(key, [...new Set([...openedWhileSaving, ...previousOrder])])
      if (openOrderKey() === key) {
        books.value = applyOpenOrder(books.value, [...openedWhileSaving, ...snapshot.map((book) => book.bookUrl)])
      }
      throw error
    } finally {
      sorting.value = false
    }
  }

  function moveBookToFront(bookUrl: string) {
    if (!bookUrl || books.value.length <= 1) return

    const fromIndex = books.value.findIndex((book) => book.bookUrl === bookUrl)
    if (fromIndex < 0 || (fromIndex === 0 && !sorting.value)) return

    const key = openOrderKey()
    setOpenOrder(key, [bookUrl, ...getOpenOrder(key).filter((url) => url !== bookUrl)])
    if (fromIndex === 0) return
    const next = books.value.slice()
    const [moved] = next.splice(fromIndex, 1)
    books.value = [moved, ...next]
  }

  return {
    books, recentBooks, loading, refreshing, sorting,
    fetchBooks, refreshBooks, removeBook,
    refreshRecentBooks, removeRecentBook, clearAllRecentBooks,
    groups, activeGroupId, displayGroups, filteredBooks,
    fetchGroups, saveGroup, removeGroup,
    searchResults, isSearching, searchKey,
    searchScope, searchGroup, searchSourceUrl, startSearch, clearSearch, isSearchMode,
    editMode,
    selectedBookUrls, toggleSelection, selectAll, clearSelection,
    bulkDelete, bulkSetGroup, reorderBooks, moveBookToFront,
  }
})
