import type { Change } from '../../shared/types.ts'

/** Number of distinct cells covered; ranges may overlap. */
export function countCells(changes: Change[]): number {
  let total = 0
  changes = changes.filter(c => c.chart === undefined)
  for (const tab of new Set(changes.map(c => c.tab))) {
    const list = changes.filter(c => c.tab === tab)
    const edges = [...new Set(list.flatMap(c => [c.c1, c.c2 + 1]))].sort((a, b) => a - b)
    for (let i = 0; i + 1 < edges.length; i++) {
      const rows = list.filter(c => c.c1 <= edges[i] && c.c2 >= edges[i]).sort((a, b) => a.r1 - b.r1)
      let height = 0
      let end = -1
      for (const { r1, r2 } of rows) if (r2 > end) { height += r2 - Math.max(r1, end + 1) + 1; end = r2 }
      total += height * (edges[i + 1] - edges[i])
    }
  }
  return total
}
