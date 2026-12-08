import { describe, expect, it } from 'vitest'
import { catalogRowHeight, getCatalogWindow } from './readerCatalog'

describe('getCatalogWindow', () => {
  it('includes the partially visible bottom row and overscan', () => {
    expect(getCatalogWindow(10_000, 5000 * catalogRowHeight + 1, 10 * catalogRowHeight)).toEqual({
      firstVisible: 5000,
      visibleEnd: 5011,
      start: 4995,
      end: 5016,
    })
  })

  it('clamps the previous scroll offset when search shortens the list', () => {
    expect(getCatalogWindow(12, 5000 * catalogRowHeight, 10 * catalogRowHeight)).toEqual({
      firstVisible: 2,
      visibleEnd: 12,
      start: 0,
      end: 12,
    })
    expect(getCatalogWindow(0, catalogRowHeight, 10 * catalogRowHeight).end).toBe(0)
  })

  it('clamps top overscroll and renders all rows for a short catalog', () => {
    expect(getCatalogWindow(3, -1, 10 * catalogRowHeight)).toEqual({
      firstVisible: 0,
      visibleEnd: 3,
      start: 0,
      end: 3,
    })
  })
})
