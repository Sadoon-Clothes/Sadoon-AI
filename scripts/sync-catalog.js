const fs = require('node:fs/promises')
const path = require('node:path')
const { downloadCatalogImages } = require('./download-product-images')

const ROOT = path.resolve(__dirname, '..')
require('dotenv').config({ path: path.join(ROOT, '.env') })
const DEFAULT_LOCAL = path.resolve(ROOT, '..', 'clothes-data', 'storeData.json')
const DEFAULT_API = 'https://clothes-backend-three.vercel.app/api/store'
const COLOR_LABELS_AR = {
  black: 'أسود', white: 'أبيض', sand: 'رملي', olive: 'زيتوني', champagne: 'شامبانيا', stone: 'حجري', navy: 'كحلي',
  cream: 'كريمي', charcoal: 'فحمي', rose: 'وردي', 'mid wash': 'أزرق متوسط', 'light wash': 'أزرق فاتح', bone: 'عاجي',
  espresso: 'بني داكن', tan: 'جملي', gold: 'ذهبي', silver: 'فضي', burgundy: 'نبيتي', red: 'أحمر', blue: 'أزرق',
  green: 'أخضر', beige: 'بيج', purple: 'بنفسجي', pink: 'وردي', rainbow: 'كل الألوان',
}

function text(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') return value.ar || value.en || Object.values(value).find((entry) => typeof entry === 'string') || ''
  return value == null ? '' : String(value)
}

function descriptionText(value) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(descriptionText).filter(Boolean).join('، ')
  if (value && typeof value === 'object') {
    if (typeof value.ar === 'string' || typeof value.en === 'string') return text(value).trim()
    return Object.entries(value).map(([key, entry]) => {
      const content = descriptionText(entry)
      return content ? `${key}: ${content}` : ''
    }).filter(Boolean).join('، ')
  }
  return value == null ? '' : String(value)
}

function normalize(product, updatedAt, translations = {}) {
  const slug = text(product.slug || product.id).trim()
  const images = Array.isArray(product.images) && product.images.length ? product.images : product.image ? [product.image] : []
  const sizePrices = product.sizePrices && typeof product.sizePrices === 'object' ? product.sizePrices : {}
  const translatedTitle = translations?.ar?.products?.[slug]?.name || product.translations?.ar?.name
  const colorIds = Array.isArray(product.colors) ? product.colors : Array.isArray(product.variants?.colors) ? product.variants.colors : []
  const colorOptions = colorIds.map((entry) => {
    const id = text(entry?.id || entry?.name || entry)
    const details = product.colorDetails?.[id] || {}
    const name = details.nameAr || details.nameEn || ((details.rainbow === true || details.rainbow === 'true')
      ? COLOR_LABELS_AR.rainbow
      : COLOR_LABELS_AR[id.toLowerCase()] || details.hex || (id.startsWith('custom-') ? 'لون غير مسمى' : id))
    const secondName = details.secondNameAr || details.secondNameEn || details.secondHex
    return { id, name: secondName ? `${name} + ${secondName}` : name, rainbow: details.rainbow === true || details.rainbow === 'true' }
  })
  const price = Number(product.price) || Math.min(...Object.values(sizePrices).map(Number).filter((value) => Number.isFinite(value) && value > 0)) || 0
  const originalPrice = Number(product.originalPrice || product.compareAtPrice || product.oldPrice) || 0
  const sizeOriginalPrices = product.sizeOriginalPrices && typeof product.sizeOriginalPrices === 'object' ? product.sizeOriginalPrices : {}
  let url = product.url || `https://sadoon.shop/product/${encodeURIComponent(slug)}`
  try {
    const parsed = new URL(url, 'https://sadoon.shop')
    if (parsed.hostname !== 'sadoon.shop' && !parsed.hostname.endsWith('.sadoon.shop')) throw new Error('catalog url must stay on sadoon.shop')
    parsed.pathname = decodeURIComponent(parsed.pathname).replace(/سعدون/g, 'sadoon').replace(/^\/products\//, '/product/').split('/').map(encodeURIComponent).join('/')
    url = parsed.href
  } catch { url = `https://sadoon.shop/product/${encodeURIComponent(slug.replace(/سعدون/g, 'sadoon'))}` }
  return {
    id: String(product.id ?? slug), slug,
    url,
    title: text(translatedTitle || product.name || product.title || slug),
    description: descriptionText(product.description || product.shortDescription || product.longDescription || product.details || product.summary || product.specifications || translations?.ar?.products?.[slug]?.description || ''),
    price,
    originalPrice,
    discount: Number(product.discount) || (originalPrice > price && price > 0 ? Math.round((originalPrice - price) / originalPrice * 100) : 0),
    currency: text(product.currency || 'EGP'),
    colors: colorOptions.map((color) => color.name).filter(Boolean),
    colorOptions,
    sizes: (Array.isArray(product.sizes) ? product.sizes : Array.isArray(product.variants?.sizes) ? product.variants.sizes : []).map((size) => text(size.name || size)).filter(Boolean),
    sizePrices,
    sizeOriginalPrices,
    imageColors: product.imageColors && typeof product.imageColors === 'object' ? product.imageColors : {},
    colorImages: product.colorImages && typeof product.colorImages === 'object' ? product.colorImages : {},
    whatsappUrl: text(product.whatsappUrl || product.whatsAppUrl || ''),
    images: images.map((image) => typeof image === 'string' ? image : image.url || image.src).filter(Boolean),
    updatedAt,
  }
}

async function readLocal() {
  const configured = process.env.CATALOG_SOURCE_FILE && path.resolve(ROOT, process.env.CATALOG_SOURCE_FILE)
  const source = configured || DEFAULT_LOCAL
  try { return JSON.parse(await fs.readFile(source, 'utf8')) } catch (error) {
    if (configured) throw new Error(`Unable to read configured CATALOG_SOURCE_FILE: ${error.message}`)
    return null
  }
}

async function fetchStore() {
  const url = process.env.CATALOG_API_URL || DEFAULT_API
  const response = await fetch(url, { headers: { 'User-Agent': 'SadoonCatalogSync/1.0 (+https://sadoon.shop)', Accept: 'application/json,text/html;q=0.8' } })
  if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`)
  const body = await response.text()
  try { return JSON.parse(body) } catch { return scrapeHtml(body, url) }
}

function scrapeHtml(html, baseUrl) {
  const found = []
  const blocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || []
  for (const block of blocks) {
    const raw = block.replace(/^.*?>/s, '').replace(/<\/script>$/i, '')
    try {
      const parsed = JSON.parse(raw)
      const values = Array.isArray(parsed) ? parsed : [parsed]
      for (const value of values) {
        const products = value['@type'] === 'ItemList' ? value.itemListElement.map((item) => item.item || item) : [value]
        for (const product of products) if (String(product['@type']).includes('Product')) found.push({
          id: product.sku || product.productID || product.name, slug: (product.url || '').split('/').filter(Boolean).pop(),
          url: new URL(product.url || baseUrl, baseUrl).href, title: product.name,
          description: text(product.description || ''),
          price: product.offers?.price ?? product.offers?.[0]?.price,
          currency: product.offers?.priceCurrency || product.offers?.[0]?.priceCurrency,
          images: Array.isArray(product.image) ? product.image : product.image ? [product.image] : [],
        })
      }
    } catch {}
  }
  if (!found.length) throw new Error('No product data found. Set CATALOG_SOURCE_FILE or CATALOG_API_URL to the storefront catalog.')
  return { products: found }
}

async function main() {
  let source
  if (process.env.CATALOG_API_URL) source = await fetchStore()
  else {
    source = await readLocal()
    if (!source) source = await fetchStore()
  }
  const products = Array.isArray(source) ? source : source.products
  if (!Array.isArray(products)) throw new Error('Catalog source has no products array')
  const updatedAt = new Date().toISOString()
  const normalizedBySlug = new Map(products.map((product) => normalize(product, updatedAt, source.translations)).filter((product) => product.slug && product.title).map((product) => [product.slug, product]))
  const previousCatalog = await fs.readFile(path.join(ROOT, 'catalog.json'), 'utf8').then(JSON.parse).catch(() => [])
  for (const product of normalizedBySlug.values()) {
    if (product.images.length) continue
    const previous = previousCatalog.find((entry) => entry.slug === product.slug)
    if (Array.isArray(previous?.images) && previous.images.length) product.images = previous.images
  }
  try {
    const overrides = JSON.parse(await fs.readFile(path.join(ROOT, 'catalog.overrides.json'), 'utf8'))
    for (const override of Array.isArray(overrides) ? overrides : []) {
      const product = normalize(override, updatedAt)
      if (product.slug && product.title) normalizedBySlug.set(product.slug, product)
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const normalized = [...normalizedBySlug.values()]
  await downloadCatalogImages(normalized)
  await fs.writeFile(path.join(ROOT, 'catalog.json'), `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  console.log(`Synced ${normalized.length} products and their local image references to catalog.json`)
}

if (require.main === module) main().catch((error) => { console.error(`Catalog sync failed: ${error.message}`); process.exitCode = 1 })
module.exports = { descriptionText, normalize, scrapeHtml }
