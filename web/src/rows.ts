/** Turns rows into places on the screen and back, when a filter hides some of them. */
export function rowMap(hidden: [number, number][]) {
  /** For each hidden run, how many rows are hidden before it. */
  const before: number[] = []
  let count = 0
  for (const [a, b] of hidden) { before.push(count); count += b - a + 1 }
  /** How many runs pass a test that is true up to some point. */
  const upTo = (test: (i: number) => boolean) => {
    let [lo, hi] = [0, hidden.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (test(mid)) lo = mid + 1; else hi = mid }
    return lo
  }
  const through = (runs: number) => (runs ? before[runs - 1] + hidden[runs - 1][1] - hidden[runs - 1][0] + 1 : 0)
  return {
    count,
    /** The row shown at a place. */
    at: (place: number) => place + through(upTo(i => hidden[i][0] - before[i] <= place)),
    /** The place of a row. A hidden row gives the place of the next one that shows. */
    of: (row: number) => {
      const n = upTo(i => hidden[i][0] <= row)
      return n && row <= hidden[n - 1][1] ? hidden[n - 1][0] - before[n - 1] : row - through(n)
    },
    shows: (row: number) => { const n = upTo(i => hidden[i][0] <= row); return !n || row > hidden[n - 1][1] },
  }
}
