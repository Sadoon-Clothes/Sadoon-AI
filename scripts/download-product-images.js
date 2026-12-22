const fs = require('node:fs/promises')
const path = require('node:path')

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
