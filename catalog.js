const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname
const CATALOG_CACHE_TTL_MS = Math.max(30_000, Number(process.env.CATALOG_CACHE_TTL_MS) || 5 * 60 * 1000)
let catalogCache
let catalogCacheExpiresAt = 0
let catalogRefreshPromise
const NORMALIZED = (value) => String(value || '')
  .toLocaleLowerCase('ar')
  .normalize('NFKD')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/[ى]/g, 'ي')
  .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()

const SYNONYMS = new Map([
  ['بكام', 'سعر'], ['بكم', 'سعر'], ['كام', 'سعر'], ['ده', 'هذا'], ['دي', 'هذا'], ['عايز', 'اريد'], ['عاوزه', 'اريد'],
  ['اسود', 'black'], ['سودا', 'black'], ['ابيض', 'white'], ['بيضا', 'white'], ['احمر', 'red'], ['حمرا', 'red'],
  ['ازرق', 'blue'], ['زرقا', 'blue'], ['اخضر', 'green'], ['خضرا', 'green'], ['بيج', 'beige'], ['جملي', 'camel'],
  ['عنابي', 'burgundy'], ['نبيتي', 'burgundy'], ['خمري', 'burgundy'], ['اسمر', 'brown'],
  ['موف', 'purple'], ['رمادي', 'grey'], ['رصاصي', 'grey'], ['اصفر', 'yellow'], ['زهري', 'pink'], ['بمبي', 'pink'], ['كحلي', 'navy'],
  ['صغير', 's'], ['سمول', 's'], ['متوسط', 'm'], ['ميديم', 'm'], ['كبير', 'l'], ['لارج', 'l'], ['كبير جدا', 'xl'],
  ['اكس', 'xs'], ['سمول', 's'], ['ميديم', 'm'], ['لارج', 'l'], ['اكس لارج', 'xl'], ['اكس اكس لارج', 'xxl'],
])

function normalizeText(value) {
  let text = NORMALIZED(value)
  for (const [from, to] of SYNONYMS) text = text.replace(new RegExp(`(^| )${from}(?= |$)`, 'g'), `$1${to}`)
  return text
}

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function catalogItems(data) {
  return Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products : []
}

function getCatalog() {
  if (!catalogCache || Date.now() >= catalogCacheExpiresAt) {
    catalogCache = catalogItems(loadJson(path.join(ROOT, 'catalog.json'), []))
    catalogCacheExpiresAt = Date.now() + (process.env.CATALOG_JSON_URL ? CATALOG_CACHE_TTL_MS : Math.min(CATALOG_CACHE_TTL_MS, 60_000))
  }
  return catalogCache
}

async function refreshCatalog() {
  const url = process.env.CATALOG_JSON_URL
  if (Date.now() < catalogCacheExpiresAt) return getCatalog()
  if (!url) return getCatalog()
  if (catalogRefreshPromise) return catalogRefreshPromise
  catalogRefreshPromise = (async () => {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw Object.assign(new Error('catalog fetch failed'), { status: response.status })
      const items = catalogItems(await response.json())
      if (!items.length) throw new Error('remote catalog is empty or invalid')
      catalogCache = items
      catalogCacheExpiresAt = Date.now() + CATALOG_CACHE_TTL_MS
    } catch (error) {
      if (!catalogCache) catalogCache = catalogItems(loadJson(path.join(ROOT, 'catalog.json'), []))
      catalogCacheExpiresAt = Date.now() + Math.min(CATALOG_CACHE_TTL_MS, 30_000)
      console.warn(`Remote catalog refresh failed (${error.status || 'request error'}); using the last local cache.`)
    } finally {
      catalogRefreshPromise = null
    }
    return catalogCache
  })()
  return catalogRefreshPromise
}

function getSafeInfo() {
  const info = loadJson(path.join(ROOT, 'info.json'), {})
  if (!info || typeof info !== 'object' || Array.isArray(info)) return {}
  return Object.fromEntries(Object.entries(info).filter(([key, value]) => {
    return !/(token|secret|key|password)/i.test(key) && typeof value === 'string' && value.length < 2000
  }))
}

function getPostMap() { return loadJson(path.join(ROOT, 'data', 'post-map.json'), {}) }

function extractUrls(text) {
  return [...String(text || '').matchAll(/https?:\/\/[^\s<>"']+/gi)].map(([url]) => url.replace(/[),.!؟]+$/, ''))
    .filter((url) => { try { return new URL(url).hostname === 'sadoon.shop' || new URL(url).hostname.endsWith('.sadoon.shop') } catch { return false } })
}

function matchProduct(text, { postId, catalog = getCatalog(), postMap = getPostMap() } = {}) {
  const urls = extractUrls(text)
  const mapped = postId && postMap[postId]
  const mappedSlug = typeof mapped === 'string' ? mapped : mapped?.slug
  const candidates = catalog.map((item) => {
    let score = 0
    if (mappedSlug && item.slug === mappedSlug) score += 100
    if (urls.some((url) => url === item.url || url.includes(`/${item.slug}`))) score += 100
    const haystack = normalizeText([item.title, item.slug, ...(item.colors || []), ...(item.sizes || [])].join(' '))
    const words = [...new Set(normalizeText(text).split(' ').filter((word) => word.length > 1))]
    score += words.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0)
    return { item, score }
  }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score)
  return { item: candidates[0]?.item || null, candidates: candidates.slice(0, 3).map(({ item }) => item), urls }
}

module.exports = { extractUrls, getCatalog, getPostMap, getSafeInfo, matchProduct, normalizeText, refreshCatalog }
