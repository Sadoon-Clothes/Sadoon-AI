const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

process.env.VERCEL = '1'
process.env.VERIFY_TOKEN = 'dry-run-verify-token'
process.env.PAGE_ACCESS_TOKEN = ''
process.env.GEMINI_API_KEY = ''
process.env.GEMINI_API_KEY_2 = ''
process.env.GOOGLE_API_KEY = ''
process.env.CATALOG_JSON_URL = ''
process.env.SITE_URL = 'https://sadoon.shop'
process.env.WHATSAPP_PURCHASE_URL = 'https://wa.me/201149136865'

const { app, buildProductSummaryReply, generateSalesReply, handleWebhook } = require('../server')
const apiApp = require('../api')
const { getCatalog, normalizeText } = require('../catalog')
assert.equal(apiApp, app, 'Vercel entrypoint must export the Express app')

async function main() {
  const postMapPath = path.join(__dirname, '..', 'data', 'post-map.json')
  const postMapExisted = fs.existsSync(postMapPath)
  const server = app.listen(0)
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  try {
    const verify = await fetch(`${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=dry-run-verify-token&hub.challenge=challenge-ok`)
    assert.equal(verify.status, 200)
    assert.equal(await verify.text(), 'challenge-ok')

    const health = await fetch(`${baseUrl}/api/health`)
    assert.equal(health.status, 200)
    assert.equal((await health.json()).ok, true)

    const root = await fetch(`${baseUrl}/`)
    assert.equal(root.status, 200)

    const post = await fetch(`${baseUrl}/webhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ object: 'page', entry: [{}] }),
    })
    assert.equal(post.status, 200)
    assert.equal(await post.text(), 'EVENT_RECEIVED')

    const product = getCatalog()[0]
    assert.ok(product?.url, 'dry-run needs the local catalog fixture')
    assert.equal(normalizeText('عاااوزة مقاس ٥٢'), 'اريد مقاس 52', 'Arabic spelling variants and stretched letters must normalize for matching')
    const imageFallback = await generateSalesReply('dry-image-sender', '', ['https://example.com/unmatched-image.jpg'])
    assert.ok(imageFallback.includes('تحليل الصور مش مفعّل'), 'unmatched images without Gemini must receive the configured fallback reply')

    const unknownCommentReply = await generateSalesReply('dry-comment-sender', 'unlisted mystery item', [], 'unmapped-post', { fullProduct: true })
    assert.ok(unknownCommentReply.includes('https://sadoon.shop'), 'unmatched post comments must include the website link')
    assert.ok(unknownCommentReply.includes('https://wa.me/201149136865'), 'unmatched post comments must include the WhatsApp contact link')

    const productReply = buildProductSummaryReply(product)
    assert.ok(productReply.includes(product.url), 'product replies must use the catalog product URL')
    assert.ok(productReply.includes('https://wa.me/201149136865'), 'product replies must include a WhatsApp order link')

    const parsed = await handleWebhook({
      object: 'page',
      entry: [{
        changes: [{ field: 'feed', value: { post_id: 'dry-post', comment_id: 'dry-comment', message: `dry payload ${product.url}` } }],
        messaging: [{ sender: { id: 'dry-sender' }, message: { mid: 'dry-message', text: 'dry message' } }],
      }],
    }, { dryRun: true })
    assert.deepEqual(parsed, { parsedEvents: 2 })
    assert.equal(fs.existsSync(postMapPath), postMapExisted, 'dry-run must not write post-map data')

    console.log('Vercel dry-run passed: app export, GET verification, health/root, awaited POST acknowledgement, payload parsing, and no external sends or filesystem writes.')
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

main().catch((error) => {
  console.error(`Vercel dry-run failed: ${error.message}`)
  process.exitCode = 1
})
