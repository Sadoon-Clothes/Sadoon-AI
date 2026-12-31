const fs = require('node:fs')
const path = require('node:path')

const ROOT = __dirname
const CATALOG_CACHE_TTL_MS = Math.max(30_000, Math.min(60_000, Number(process.env.CATALOG_CACHE_TTL_MS) || 60_000))
let catalogCache
let catalogCacheExpiresAt = 0
let catalogRefreshPromise
let catalogCacheIsRemote = false
const NORMALIZED = (value) => String(value || '')
  .toLocaleLowerCase('ar')
  .normalize('NFKD')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ؤ/g, 'و')
  .replace(/ئ/g, 'ي')
  .replace(/ة/g, 'ه')
  .replace(/[ى]/g, 'ي')
  .replace(/(\p{L})\1{2,}/gu, '$1')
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
  // Match the full Arabic letter names first: "اكس" is X, not XS.
  ['اكس اكس اكس لارج', 'xxxl'], ['ثري اكس لارج', 'xxxl'], ['3 اكس لارج', 'xxxl'],
  ['اكس اكس لارج', 'xxl'], ['دبل اكس لارج', 'xxl'], ['2 اكس لارج', 'xxl'], ['اكس اكس', 'xxl'],
  ['اكس لارج', 'xl'], ['اكسترا لارج', 'xl'], ['اكس سمول', 'xs'], ['اكس', 'x'],
])

function normalizeText(value) {
  let text = NORMALIZED(value)
  for (const [from, to] of [...SYNONYMS].sort((left, right) => right[0].length - left[0].length)) {
    text = text.replace(new RegExp(`(^| )${from}(?= |$)`, 'g'), `$1${to}`)
  }
  return text
}

function tokenForms(token) {
  const forms = new Set([token])
  const withoutConjunction = token.replace(/^[وبفل]/, '')
  if (withoutConjunction) forms.add(withoutConjunction)
  for (const form of [...forms]) {
    const withoutArticle = form.replace(/^ال(?=.{3,}$)/, '')
    if (withoutArticle) forms.add(withoutArticle)
  }
  return forms
}

function editDistanceAtMostOne(left, right) {
  if (left === right) return true
  if (Math.abs(left.length - right.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i += 1; j += 1; continue }
    edits += 1
    if (edits > 1) return false
    if (left.length > right.length) i += 1
    else if (right.length > left.length) j += 1
    else { i += 1; j += 1 }
  }
  return edits + Number(i < left.length || j < right.length) <= 1
}

function tokensMatch(queryToken, productToken) {
  for (const queryForm of tokenForms(queryToken)) {
    for (const productForm of tokenForms(productToken)) {
      if (queryForm === productForm) return true
      if (Math.min(queryForm.length, productForm.length) >= 5 && editDistanceAtMostOne(queryForm, productForm)) return true
    }
  }
  return false
}

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function catalogItems(data) {
  return Array.isArray(data) ? data : Array.isArray(data?.products) ? data.products : []
}

function normalizeRemoteProduct(product) {
  const slug = String(product?.slug || product?.id || '').trim()
  if (!slug) return null
  const sizePrices = product.sizePrices && typeof product.sizePrices === 'object' ? product.sizePrices : {}
  const colorIds = Array.isArray(product.colors) ? product.colors : Array.isArray(product.variants?.colors) ? product.variants.colors : []
  const colorOptions = colorIds.map((entry) => {
    const id = String(entry?.id || entry?.name || entry || '')
    const details = product.colorDetails?.[id] || {}
    return { id, name: details.nameAr || details.nameEn || id, rainbow: details.rainbow === true || details.rainbow === 'true' }
  }).filter((color) => color.id)
  const images = Array.isArray(product.images) && product.images.length ? product.images : product.image ? [product.image] : []
  const title = product.name || product.title || slug
  return {
    ...product, id: String(product.id ?? slug), slug,
    url: product.url || `https://sadoon.shop/product/${encodeURIComponent(slug)}`,
    title: typeof title === 'string' ? title : title.ar || title.en || slug,
    description: product.description || product.shortDescription || product.longDescription || product.details || product.summary || product.specifications || '',
    price: Number(product.price) || Math.min(...Object.values(sizePrices).map(Number).filter((value) => Number.isFinite(value) && value > 0)) || 0,
    currency: product.currency || 'EGP', colors: colorOptions.map((color) => color.name), colorOptions,
    sizes: (Array.isArray(product.sizes) ? product.sizes : Array.isArray(product.variants?.sizes) ? product.variants.sizes : []).map((size) => String(size?.name || size)),
    sizePrices, images: images.map((image) => typeof image === 'string' ? image : image?.url || image?.src).filter(Boolean),
  }
}

function getCatalog() {
  if (!catalogCache || Date.now() >= catalogCacheExpiresAt) {
    catalogCache = catalogItems(loadJson(path.join(ROOT, 'catalog.json'), []))
    catalogCacheExpiresAt = Date.now() + (process.env.CATALOG_JSON_URL ? CATALOG_CACHE_TTL_MS : Math.min(CATALOG_CACHE_TTL_MS, 60_000))
  }
  return catalogCache
}

async function refreshCatalog() {
  const urls = [...new Set([process.env.CATALOG_JSON_URL, process.env.CATALOG_API_URL, 'https://clothes-backend-three.vercel.app/api/store'].filter(Boolean))]
  if (catalogCacheIsRemote && Date.now() < catalogCacheExpiresAt) return getCatalog()
  if (!urls.length) return getCatalog()
  if (catalogRefreshPromise) return catalogRefreshPromise
  catalogRefreshPromise = (async () => {
    let lastError
    for (const url of urls) {
      try {
        const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) })
        if (!response.ok) throw Object.assign(new Error('catalog fetch failed'), { status: response.status })
        const items = catalogItems(await response.json()).map(normalizeRemoteProduct).filter(Boolean)
        if (!items.length) throw new Error('remote catalog is empty or invalid')
        catalogCache = items
        catalogCacheIsRemote = true
        catalogCacheExpiresAt = Date.now() + CATALOG_CACHE_TTL_MS
        return catalogCache
      } catch (error) { lastError = error }
    }
    if (!catalogCache) catalogCache = catalogItems(loadJson(path.join(ROOT, 'catalog.json'), []))
    catalogCacheExpiresAt = Date.now() + Math.min(CATALOG_CACHE_TTL_MS, 30_000)
    console.warn(`Remote catalog refresh failed (${lastError?.status || 'request error'}); using the last local cache.`)
    return catalogCache
  })().finally(() => { catalogRefreshPromise = null })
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
  const queryWords = [...new Set(normalizeText(text).split(' ').filter((word) => word.length > 1))]
  const titleMatchesFor = (item) => [...new Set(normalizeText(item.title).split(' ').filter((word) => word.length > 1))]
    .filter((titleWord) => queryWords.some((queryWord) => tokensMatch(queryWord, titleWord)))
  const explicitTitleMatch = (item) => {
    const titleMatches = titleMatchesFor(item)
    if (titleMatches.length >= 2) return true
    return titleMatches.some((matched) => matched.length >= 5 && catalog.filter((candidate) => {
      return normalizeText(candidate.title).split(' ').some((candidateWord) => tokensMatch(candidateWord, matched))
    }).length === 1)
  }
  const mappingConflictsWithText = Boolean(mappedSlug && (
    catalog.some((item) => item.slug !== mappedSlug && explicitTitleMatch(item))
    || urls.some((url) => catalog.some((item) => item.slug !== mappedSlug && (url === item.url || url.includes(`/${item.slug}`))))
  ))
  const candidates = catalog.map((item) => {
    let score = 0
    if (mappedSlug && !mappingConflictsWithText && item.slug === mappedSlug) score += 100
    if (urls.some((url) => url === item.url || url.includes(`/${item.slug}`))) score += 100
    const titleMatches = titleMatchesFor(item)
    score += titleMatches.length * 4
    const optionWords = normalizeText([...(item.colors || []), ...(item.sizes || [])].join(' ')).split(' ').filter((word) => word.length > 1)
    score += queryWords.filter((word) => optionWords.some((option) => tokensMatch(word, option))).length
    if (normalizeText(item.slug).split(' ').some((slugWord) => queryWords.some((word) => tokensMatch(word, slugWord)))) score += 2
    if (!mappedSlug && !urls.length && titleMatches.length < 2) {
      const uniqueSpecificTitleToken = titleMatches.some((matched) => matched.length >= 5 && catalog.filter((candidate) => {
        return normalizeText(candidate.title).split(' ').some((candidateWord) => tokensMatch(candidateWord, matched))
      }).length === 1)
      if (!uniqueSpecificTitleToken) score = 0
    }
    return { item, score }
  }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score)
  return { item: candidates[0]?.item || null, candidates: candidates.slice(0, 3).map(({ item }) => item), urls }
}

module.exports = { extractUrls, getCatalog, getPostMap, getSafeInfo, matchProduct, normalizeText, refreshCatalog }
