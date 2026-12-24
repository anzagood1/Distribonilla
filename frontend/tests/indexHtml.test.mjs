import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

test('the page identifies the project in Spanish', () => {
  assert.match(html, /<html lang="es">/)
  assert.match(html, /<title>DistriBonilla<\/title>/)
  assert.match(html, /<meta name="description" content="[^"]+"/)
})

test('the linked favicon exists', () => {
  const icon = html.match(/rel="icon"[^>]*href="\/([^"]+)"/)[1]
  assert.ok(existsSync(new URL(`../public/${icon}`, import.meta.url)), icon)
})
