import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const files = (folder, pattern) => readdirSync(new URL('../' + folder, import.meta.url), { recursive: true })
  .map((file) => folder + '/' + file.replaceAll('\\', '/')).filter((file) => pattern.test(file))

const sheets = [...files('src', /\.css$/), ...files('styles', /\.css$/)]
const css = sheets.map(read).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
const source = files('src', /\.tsx?$/).map(read).join('\n')

// Classes of the sales screen, which is still being built in the branch Pantalla_venta.
const sales = `brand-name brand-section catalog-brand catalog-brand-mark catalog-card catalog-content catalog-error
  catalog-header catalog-heading catalog-nav catalog-toolbar clear-search empty-icon empty-state error-icon eyebrow
  icon-button price primary-button product-code product-name products-page products-table search-container
  secondary-button stock-badge stock-low stock-ok table-container`.split(/\s+/)

const classes = new Set([...css.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name)
  .filter((name) => name !== 'woff2'))

test('the classes of the sales screen still have styles', () => {
  assert.deepEqual(sales.filter((name) => !classes.has(name)), [])
})

test('no class is left without use', () => {
  const words = new Set(source.match(/[\w-]+/g))
  assert.deepEqual([...classes].filter((name) => !words.has(name) && !sales.includes(name)), [])
})

const tokens = Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, name, hex]) => [name, hex]))

test('colors are written once, as variables', () => {
  const written = css.match(/#[0-9a-f]{3,8}\b/gi)
  assert.equal(written.length, Object.keys(tokens).length, written.join(' '))
  assert.ok(written.length <= 20, String(written.length))
  assert.doesNotMatch(css, /rgba?\(|hsla?\(/)
})

function contrast(one, other) {
  const [dark, light] = [tokens[one], tokens[other]].map((hex) => {
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }).sort((a, b) => a - b)
  return (light + 0.05) / (dark + 0.05)
}

const text = [
  ['--text', '--surface'], ['--text', '--background'], ['--text', '--selected'],
  ['--muted', '--surface'], ['--muted', '--background'], ['--muted', '--selected'],
  ['--navy', '--amber'], ['--surface', '--navy'], ['--teal', '--surface'], ['--teal', '--background'],
  ['--ok', '--surface'], ['--ok', '--background'], ['--ok', '--selected'],
  ['--low', '--surface'], ['--low', '--selected'],
  ['--danger', '--surface'], ['--danger', '--background'], ['--danger', '--selected'],
]
const edges = [
  ['--field-border', '--surface'], ['--field-border', '--background'], ['--navy', '--surface'],
  ['--navy', '--background'], ['--amber', '--navy'], ['--teal', '--surface'],
]
for (const [pairs, minimum] of [[text, 4.5], [edges, 3]]) {
  for (const [one, other] of pairs) {
    test(`contrast of ${one} on ${other} is at least ${minimum}:1`, (t) => {
      const ratio = contrast(one, other)
      t.diagnostic(`${one} ${tokens[one]} / ${other} ${tokens[other]}: ${ratio.toFixed(2)}`)
      assert.ok(ratio >= minimum, ratio.toFixed(2))
    })
  }
}

test('the font travels with the project, with its license', () => {
  const [, font] = css.match(/url\(["']?([^"')]+\.woff2)["']?\)/)
  const folder = 'src/assets/fonts/'
  assert.ok(existsSync(new URL('../' + folder + font.split('/').pop(), import.meta.url)))
  assert.match(read(folder + 'OFL.txt'), /SIL Open Font License, Version 1\.1/)
  assert.doesNotMatch(css + read('index.html') + source, /fonts\.(googleapis|gstatic)/)
  assert.match(css, /font-display:\s*swap/)
  assert.match(css, /"Instrument Sans",\s*system-ui/)
})

test('the web can be installed with its own icons', () => {
  const html = read('index.html')
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/)
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.name, 'DistriBonilla')
  const icons = manifest.icons.map(({ src, sizes }) => [src, sizes])
  icons.push([html.match(/rel="apple-touch-icon" href="([^"]+)"/)[1], '180x180'])
  assert.deepEqual([...new Set(icons.map(([, sizes]) => sizes))].sort(), ['180x180', '192x192', '512x512'])
  for (const [src, sizes] of icons) {
    const png = readFileSync(new URL('../public' + src, import.meta.url))
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src)
  }
})

test('the brand is always written DistriBonilla', () => {
  const texts = source + read('index.html') + read('public/manifest.webmanifest')
  assert.deepEqual(texts.match(/distribonilla/gi).filter((name) => name !== 'DistriBonilla'), [])
})
