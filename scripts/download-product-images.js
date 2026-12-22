const fs = require('node:fs/promises')
const path = require('node:path')
const sharp = require('sharp')

const ROOT = path.resolve(__dirname, '..')
const IMAGE_ROOT = path.join(ROOT, 'images')
const MAX_IMAGE_BYTES = 750_000
const MIME_EXTENSIONS = new Map([
  ['image/avif', 'avif'], ['image/jpeg', 'jpg'], ['image/png', 'png'],
  ['image/webp', 'webp'], ['image/gif', 'gif'],
])

function safeSlug(slug) {
  return String(slug || 'product').replace(/[^a-zA-Z0-9_-]/g, '_')
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return fallback }
}

function escapeSvg(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character])
}

async function createReferenceSheets(products) {
  const items = products.filter((product) => product.imageFiles?.length)
  const sheetsDirectory = IMAGE_ROOT
  const tileWidth = 360
  const tileHeight = 440
  const totalSheets = Math.ceil(items.length / 4)
  const existing = await fs.readdir(sheetsDirectory).catch(() => [])
  for (const name of existing) {
    const index = /^catalog-reference-(\d+)\.webp$/.exec(name)
    if (index && Number(index[1]) > totalSheets) await fs.unlink(path.join(sheetsDirectory, name))
  }
  for (let offset = 0, sheetIndex = 0; offset < items.length; offset += 4, sheetIndex += 1) {
    const group = items.slice(offset, offset + 4)
    const rows = Math.ceil(group.length / 2)
    const width = tileWidth * 2
    const height = tileHeight * rows
    const composites = []
    for (const [index, product] of group.entries()) {
      const x = (index % 2) * tileWidth
      const y = Math.floor(index / 2) * tileHeight
      const image = await sharp(path.join(ROOT, product.imageFiles[0].path))
        .resize(tileWidth - 20, 350, { fit: 'contain', background: '#f5f5f5' })
        .webp({ quality: 78 })
        .toBuffer()
      const label = Buffer.from(`<svg width="${tileWidth}" height="80" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#fff"/><text x="180" y="30" text-anchor="middle" direction="rtl" font-family="Arial,sans-serif" font-size="17" fill="#111">${escapeSvg(product.title)}</text><text x="180" y="58" text-anchor="middle" font-family="Arial,sans-serif" font-size="13" fill="#555">${escapeSvg(product.slug)}</text></svg>`)
      composites.push({ input: image, left: x + 10, top: y })
      composites.push({ input: label, left: x, top: y + 360 })
    }
    const output = path.join(sheetsDirectory, `catalog-reference-${String(sheetIndex + 1).padStart(2, '0')}.webp`)
    await sharp({ create: { width, height, channels: 3, background: '#f5f5f5' } })
      .composite(composites)
      .webp({ quality: 78 })
      .toFile(output)
  }
}

async function downloadCatalogImages(products) {
  for (const product of products) {
    const urls = Array.isArray(product.images) ? product.images : []
    const slug = safeSlug(product.slug)
    const directory = path.join(IMAGE_ROOT, slug)
    const manifestPath = path.join(directory, 'manifest.json')
    const previous = await readJson(manifestPath, [])
    const previousByUrl = new Map(previous.map((entry) => [entry.sourceUrl, entry]))
    const imageFiles = []
    const manifest = []

    for (const [index, sourceUrl] of urls.entries()) {
      const cached = previousByUrl.get(sourceUrl)
      if (cached?.file && await fs.access(path.join(ROOT, cached.file)).then(() => true, () => false)) {
        imageFiles.push({ path: cached.file, mimeType: cached.mimeType })
        manifest.push(cached)
        continue
      }
      try {
        const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(10_000) })
        const mimeType = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase()
        const extension = MIME_EXTENSIONS.get(mimeType)
        if (!response.ok || !extension) throw new Error(`image response ${response.status}/${mimeType || 'unknown-type'}`)
        const bytes = Buffer.from(await response.arrayBuffer())
        if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('image size is outside the supported limit')
        await fs.mkdir(directory, { recursive: true })
        const file = path.posix.join('images', slug, `${String(index + 1).padStart(2, '0')}.${extension}`)
        await fs.writeFile(path.join(ROOT, file), bytes)
        imageFiles.push({ path: file, mimeType })
        manifest.push({ sourceUrl, file, mimeType })
      } catch (error) {
        console.warn(`Product image download skipped (${product.slug}, image ${index + 1}): ${error.message}`)
      }
    }

    product.imageFiles = imageFiles
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
  await createReferenceSheets(products)
  return products
}

async function main() {
  const catalogPath = path.join(ROOT, 'catalog.json')
  const catalog = await readJson(catalogPath, null)
  if (!Array.isArray(catalog)) throw new Error('catalog.json is missing or invalid')
  await downloadCatalogImages(catalog)
  await fs.writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
  console.log(`Prepared local image references for ${catalog.filter((product) => product.imageFiles.length).length} products.`)
}

if (require.main === module) main().catch((error) => { console.error(`Product image sync failed: ${error.message}`); process.exitCode = 1 })
module.exports = { downloadCatalogImages }
