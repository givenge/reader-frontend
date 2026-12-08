import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBookshelfStore } from './bookshelf'
import { getBookshelfWithCacheInfo, saveBooks } from '../api/bookshelf'
import { listBrowserCacheSummary } from '../utils/browserCache'
import { pullChapterListFromServer } from '../utils/browserTocCache'
import { loadRecentReadBooks } from '../utils/recentBooks'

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

describe('bookshelf store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.mocked(saveBooks).mockReset().mockResolvedValue([])
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([])
    vi.mocked(listBrowserCacheSummary).mockClear().mockResolvedValue([])
    vi.mocked(loadRecentReadBooks).mockReturnValue([])
    vi.mocked(pullChapterListFromServer).mockReset()
    vi.mocked(pullChapterListFromServer).mockResolvedValue([])
  })

  afterEach(() => vi.unstubAllGlobals())

  it('starts searches in single-source scope by default', () => {
    const store = useBookshelfStore()

    store.startSearch('星门')

    expect(store.searchKey).toBe('星门')
    expect(store.searchScope).toBe('source')
    expect(store.searchSourceUrl).toBe('')
    expect(store.searchGroup).toBe('')
  })


  it('shares browser cache counts across the shelf and recents while excluding local books', async () => {
    const books = [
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
    ]
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue(books)
    vi.mocked(loadRecentReadBooks).mockReturnValue(books.map((book) => ({ ...book, recentReadAt: 1 })))
    vi.mocked(listBrowserCacheSummary).mockResolvedValue([
      { bookUrl: 'local-txt:abc', cachedChapterCount: 12 },
      { bookUrl: 'https://book.example/1', cachedChapterCount: 3 },
    ])
    const store = useBookshelfStore()

    await store.fetchBooks()

    expect(store.books.find((book) => book.bookUrl === 'local-txt:abc')?.browserCachedChapterCount).toBe(0)
    expect(store.books.find((book) => book.bookUrl === 'https://book.example/1')?.browserCachedChapterCount).toBe(3)
    expect(store.recentBooks.map((book) => book.browserCachedChapterCount)).toEqual([0, 3])
    expect(listBrowserCacheSummary).toHaveBeenCalledTimes(1)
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
    expect(listBrowserCacheSummary).toHaveBeenCalledTimes(1)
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

  it('remembers automatic moves per account without writing the server shelf', async () => {
    const books = ['first', 'second', 'third'].map((bookUrl) => ({ bookUrl, name: bookUrl, author: '', origin: 'source' }))
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue(books)
    localStorage.setItem('accessToken', 'reader-a:old-session')
    const store = useBookshelfStore()
    await store.fetchBooks()
    store.moveBookToFront('second')
    store.moveBookToFront('third')
    expect(store.books.map((book) => book.bookUrl)).toEqual(['third', 'second', 'first'])
    expect(saveBooks).not.toHaveBeenCalled()

    localStorage.setItem('accessToken', 'reader-b:session')
    await store.fetchBooks()
    expect(store.books.map((book) => book.bookUrl)).toEqual(['first', 'second', 'third'])

    localStorage.setItem('accessToken', 'reader-a:new-session')
    setActivePinia(createPinia())
    const reopened = useBookshelfStore()
    await reopened.fetchBooks()
    expect(reopened.books.map((book) => book.bookUrl)).toEqual(['third', 'second', 'first'])
    await reopened.reorderBooks('third', 'first')
    expect(vi.mocked(saveBooks).mock.calls[0]?.[0].map((book) => book.bookUrl)).toEqual(['second', 'first', 'third'])
    vi.mocked(getBookshelfWithCacheInfo).mockResolvedValue([books[1]!, books[0]!, books[2]!])
    await reopened.fetchBooks()
    expect(reopened.books.map((book) => book.bookUrl)).toEqual(['second', 'first', 'third'])
  })

  it('keeps a newer automatic move if a manual save fails', async () => {
    const store = useBookshelfStore()
    store.books = ['first', 'second', 'third'].map((bookUrl) => ({ bookUrl, name: bookUrl, author: '', origin: 'source' }))
    store.moveBookToFront('second')
    let rejectSave!: (cause: Error) => void
    vi.mocked(saveBooks).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSave = reject }))

    const failedSave = expect(store.reorderBooks('second', 'third')).rejects.toThrow('unavailable')
    store.moveBookToFront('third')
    rejectSave(new Error('unavailable'))
    await failedSave

    expect(store.books.map((book) => book.bookUrl)).toEqual(['third', 'second', 'first'])
    expect(store.sorting).toBe(false)
    expect(saveBooks).toHaveBeenCalledTimes(1)
  })
})
