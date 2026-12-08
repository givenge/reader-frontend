const DB_NAME = 'reader-browser-cache'
const DB_VERSION = 2
const STORE_NAME = 'chapters'
const TOC_STORE_NAME = 'chapterLists'
let dbPromise: Promise<IDBDatabase> | null = null

export interface BrowserChapterCacheRecord {
  key: string
  bookUrl: string
  chapterUrl: string
  chapterTitle: string
  content: string
  size: number
  updatedAt: number
}

export interface BrowserBookCacheSummary {
  bookUrl: string
  cachedChapterCount: number
}

export interface BrowserChapterListCacheRecord {
  key: string
  bookUrl: string
  tocUrl: string
  origin: string
  chapters: Array<{ title: string; url: string; index: number }>
  updatedAt: number
}

function cacheKey(bookUrl: string, chapterUrl: string) {
  return `${bookUrl}::${chapterUrl}`
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION)

      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' })
          store.createIndex('bookUrl', 'bookUrl', { unique: false })
          store.createIndex('updatedAt', 'updatedAt', { unique: false })
        }
        if (!db.objectStoreNames.contains(TOC_STORE_NAME)) {
          const store = db.createObjectStore(TOC_STORE_NAME, { keyPath: 'key' })
          store.createIndex('bookUrl', 'bookUrl', { unique: false })
          store.createIndex('updatedAt', 'updatedAt', { unique: false })
        }
      }
    }).catch((error: unknown) => {
      dbPromise = null
      throw error
    })
  }
  return dbPromise!
}

async function withStore<T>(mode: IDBTransactionMode, handler: (store: IDBObjectStore) => Promise<T>, storeName = STORE_NAME): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)

    handler(store)
      .then((result) => {
        tx.oncomplete = () => {
          resolve(result)
        }
        tx.onerror = () => {
          reject(tx.error)
        }
      })
      .catch((error) => {
        reject(error)
      })
  })
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function getBrowserCachedChapter(bookUrl: string, chapterUrl: string) {
  return withStore('readonly', async (store) => {
    const result = await requestToPromise(store.get(cacheKey(bookUrl, chapterUrl)))
    const record = result as BrowserChapterCacheRecord | undefined
    return record?.content || null
  })
}

export async function setBrowserCachedChapter(params: {
  bookUrl: string
  chapterUrl: string
  chapterTitle?: string
  content: string
}) {
  return withStore('readwrite', async (store) => {
    const record: BrowserChapterCacheRecord = {
      key: cacheKey(params.bookUrl, params.chapterUrl),
      bookUrl: params.bookUrl,
      chapterUrl: params.chapterUrl,
      chapterTitle: params.chapterTitle || '',
      content: params.content,
      size: new Blob([params.content]).size,
      updatedAt: Date.now(),
    }
    await requestToPromise(store.put(record))
  })
}

function chapterListCacheKey(bookUrl: string, tocUrl: string, origin: string) {
  return JSON.stringify([bookUrl, tocUrl, origin])
}

export async function getBrowserCachedChapterList(params: { bookUrl: string; tocUrl?: string; origin?: string }) {
  return withStore('readonly', async (store) => {
    const record = await requestToPromise(store.get(chapterListCacheKey(params.bookUrl, params.tocUrl || '', params.origin || '')))
    return (record as BrowserChapterListCacheRecord | undefined)?.chapters ?? null
  }, TOC_STORE_NAME)
}

export async function setBrowserCachedChapterList(params: {
  bookUrl: string
  tocUrl?: string
  origin?: string
  chapters: Array<{ title: string; url: string; index: number }>
}) {
  return withStore('readwrite', async (store) => {
    const record: BrowserChapterListCacheRecord = {
      key: chapterListCacheKey(params.bookUrl, params.tocUrl || '', params.origin || ''),
      bookUrl: params.bookUrl,
      tocUrl: params.tocUrl || '',
      origin: params.origin || '',
      chapters: params.chapters,
      updatedAt: Date.now(),
    }
    await requestToPromise(store.put(record))
  }, TOC_STORE_NAME)
}

async function deleteBookRecords(bookUrl: string, storeName: string) {
  return withStore('readwrite', async (store) => {
    const keys = await requestToPromise(store.index('bookUrl').getAllKeys(bookUrl))
    await Promise.all(keys.map((key) => requestToPromise(store.delete(key))))
  }, storeName)
}

export async function deleteBrowserBookCache(bookUrl: string) {
  await deleteBookRecords(bookUrl, STORE_NAME)
  await deleteBookRecords(bookUrl, TOC_STORE_NAME)
}

export async function deleteBrowserCachedChapterLists(bookUrl: string) {
  await deleteBookRecords(bookUrl, TOC_STORE_NAME)
}

export async function countBrowserBookCache(bookUrl: string) {
  return withStore('readonly', (store) => requestToPromise(store.index('bookUrl').count(bookUrl)))
}

export async function listBrowserCachedChapterUrls(bookUrl: string) {
  return withStore('readonly', async (store) => {
    const keys = await requestToPromise(store.index('bookUrl').getAllKeys(bookUrl))
    const prefixLength = cacheKey(bookUrl, '').length
    return new Set(keys.map((key) => (key as string).slice(prefixLength)).filter(Boolean))
  })
}

export async function listBrowserCacheSummary(): Promise<BrowserBookCacheSummary[]> {
  return withStore('readonly', (store) => new Promise<BrowserBookCacheSummary[]>((resolve, reject) => {
    const index = store.index('bookUrl')
    const summaries: BrowserBookCacheSummary[] = []
    const books = index.openKeyCursor(null, 'nextunique')
    books.onerror = () => reject(books.error)
    books.onsuccess = () => {
      const cursor = books.result
      if (!cursor) {
        resolve(summaries)
        return
      }
      const bookUrl = cursor.key as string
      const count = index.count(bookUrl)
      count.onerror = () => reject(count.error)
      count.onsuccess = () => summaries.push({ bookUrl, cachedChapterCount: count.result })
      cursor.continue()
    }
  }))
}

export async function clearAllBrowserCache() {
  await withStore('readwrite', async (store) => {
    await requestToPromise(store.clear())
  })
  await withStore('readwrite', async (store) => {
    await requestToPromise(store.clear())
  }, TOC_STORE_NAME)
}
