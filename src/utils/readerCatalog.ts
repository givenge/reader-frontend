export const catalogRowHeight = 48
const overscanRows = 5

export function getCatalogWindow(count: number, scrollTop: number, viewportHeight: number) {
  const maxScroll = Math.max(0, count * catalogRowHeight - viewportHeight)
  const offset = Math.min(Math.max(0, scrollTop), maxScroll)
  const firstVisible = Math.floor(offset / catalogRowHeight)
  const visibleEnd = Math.min(count, Math.ceil((offset + viewportHeight) / catalogRowHeight))
  return {
    firstVisible,
    visibleEnd,
    start: Math.max(0, firstVisible - overscanRows),
    end: Math.min(count, visibleEnd + overscanRows),
  }
}
