export function shortenAddress(address) {
  return `${address.slice(0, 5)}...${address.slice(-4)}`
}

export function parseBigIntSafe(value) {
  if (typeof value === 'bigint') {
    return value >= 0n ? value : null
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    return BigInt(trimmed)
  }
  return null
}

export async function mapWithConcurrency(items, limit, worker) {
  if (!items || items.length === 0) return []
  const workerCount = Math.max(1, Math.min(limit, items.length))
  const results = new Array(items.length)
  let nextIndex = 0

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex
      nextIndex += 1
      results[idx] = await worker(items[idx], idx)
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}
