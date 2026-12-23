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

/** Where each place starts, in pixels, when some rows are not of the standard height. */
export function rowTops(map: ReturnType<typeof rowMap>, heights: Record<number, number>, standard: number) {
  const own = Object.entries(heights).map(([r, h]) => ({ r: Number(r), h })).filter(x => map.shows(x.r)).sort((a, b) => a.r - b.r)
  let extra = 0
  const list = own.map(({ r, h }) => { const place = map.of(r), top = place * standard + extra; extra += h - standard; return { place, top, h } })
  /** The last row with its own height that passes a test that is true up to some point. */
  const last = (test: (x: (typeof list)[number]) => boolean) => {
    let [lo, hi] = [0, list.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (test(list[mid])) lo = mid + 1; else hi = mid }
    return list[lo - 1]
  }
  return {
    top: (place: number) => { const x = last(x => x.place < place); return x ? x.top + x.h + (place - x.place - 1) * standard : place * standard },
    /** The place at a distance from the top. */
    at: (y: number) => {
      const x = last(x => x.top <= y)
      if (!x) return Math.floor(y / standard)
      return y < x.top + x.h ? x.place : x.place + 1 + Math.floor((y - x.top - x.h) / standard)
    },
  }
}
