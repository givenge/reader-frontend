import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBookshelfStore } from './bookshelf'
import { getBookshelfWithCacheInfo } from '../api/bookshelf'
import { listBrowserCacheSummary } from '../utils/browserCache'
import { pullChapterListFromServer } from '../utils/browserTocCache'

vi.mock('../api/bookshelf', () => ({
  getBookshelfWithCacheInfo: vi.fn(),
  getBookGroups: vi.fn(),
  deleteBook: vi.fn(),
  deleteBooks: vi.fn(),
  saveBookGroupId: vi.fn(),
  saveBookGroup: vi.fn(),
  deleteBookGroup: vi.fn(),
  saveBooks: vi.fn(),
}))

vi.mock('../utils/browserCache', () => ({
  deleteBrowserBookCache: vi.fn(),
  listBrowserCacheSummary: vi.fn(),
}))

vi.mock('../utils/browserTocCache', () => ({
  pullChapterListFromServer: vi.fn(),
}))

vi.mock('../utils/recentBooks', () => ({
  clearRecentReadBooks: vi.fn(),
  getRecentReadBookKey: vi.fn((book) => `${book.origin || ''}::${book.bookUrl}`),
  loadRecentReadBooks: vi.fn(() => []),
  removeRecentReadBook: vi.fn(),
}))

describe('bookshelf search state', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([])
    vi.mocked(listBrowserCacheSummary).mockResolvedValue([])
    vi.mocked(pullChapterListFromServer).mockReset()
    vi.mocked(pullChapterListFromServer).mockResolvedValue([])
  })

  it('starts searches in single-source scope by default', () => {
    const store = useBookshelfStore()

    store.startSearch('星门')

    expect(store.searchKey).toBe('星门')
    expect(store.searchScope).toBe('source')
    expect(store.searchSourceUrl).toBe('')
    expect(store.searchGroup).toBe('')
  })


  it('does not display browser cache counts for uploaded local txt books', async () => {
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([
      {
        name: '本地书',
        author: '本地导入',
        origin: 'local-txt',
        bookUrl: 'local-txt:abc',
        cachedChapterCount: 12,
      },
      {
        name: '远程书',
        author: '作者',
        origin: 'https://source.example',
        bookUrl: 'https://book.example/1',
      },
    ] as never)
    vi.mocked(listBrowserCacheSummary).mockResolvedValue([
      { bookUrl: 'local-txt:abc', cachedChapterCount: 12, bytes: 100, updatedAt: 1 },
      { bookUrl: 'https://book.example/1', cachedChapterCount: 3, bytes: 200, updatedAt: 2 },
    ])
    const store = useBookshelfStore()

    await store.fetchBooks()

    expect(store.books.find((book) => book.bookUrl === 'local-txt:abc')?.browserCachedChapterCount).toBe(0)
    expect(store.books.find((book) => book.bookUrl === 'https://book.example/1')?.browserCachedChapterCount).toBe(3)
  })

  it('pulls remote TOCs from the server cache and skips local books', async () => {
    const localBook = {
      name: '本地书',
      author: '本地导入',
      origin: 'local-txt',
      bookUrl: 'local-txt:abc',
    }
    const remoteBook = {
      name: '远程书',
      author: '作者',
      origin: 'https://source.example',
      bookUrl: 'https://book.example/1',
    }
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([localBook, remoteBook] as never)
    const store = useBookshelfStore()

    await expect(store.refreshBooks()).resolves.toEqual({ total: 1, refreshed: 1, failed: 0 })

    expect(pullChapterListFromServer).toHaveBeenCalledTimes(1)
    expect(pullChapterListFromServer).toHaveBeenCalledWith(remoteBook)
    expect(store.books).toHaveLength(2)
  })

  it('keeps the shelf refresh successful when an individual TOC pull fails', async () => {
    const books = [
      { name: '书一', author: '作者', origin: 'https://source.example', bookUrl: 'https://book.example/1' },
      { name: '书二', author: '作者', origin: 'https://source.example', bookUrl: 'https://book.example/2' },
    ]
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue(books as never)
    vi.mocked(pullChapterListFromServer)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('source unavailable'))
    const store = useBookshelfStore()

    await expect(store.refreshBooks()).resolves.toEqual({ total: 2, refreshed: 1, failed: 1 })

    expect(pullChapterListFromServer).toHaveBeenCalledTimes(2)
    expect(store.books.map((book) => book.bookUrl)).toEqual(books.map((book) => book.bookUrl))
  })

  it('can start a search with the active explore source selected', () => {
    const store = useBookshelfStore()

    store.startSearch('星门', { sourceUrl: 'https://m.cuoceng.com' })

    expect(store.searchKey).toBe('星门')
    expect(store.searchScope).toBe('source')
    expect(store.searchSourceUrl).toBe('https://m.cuoceng.com')
  })
})
