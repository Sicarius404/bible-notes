import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { APP_MANIFEST_PATH, getAppBrand, getAppManifestRewrites } from './app-brand.ts'

const readAsset = (path: string) => readFileSync(new URL(`../../public${path}`, import.meta.url))

test('only an explicitly dev build uses the green identity', () => {
  for (const input of [undefined, '', 'production', 'preview']) {
    const brand = getAppBrand(input)
    assert.equal(brand.name, 'Bible Notes')
    assert.equal(brand.themeColor, '#b5821e')
    assert.equal(brand.manifestAsset, '/manifest.json')
    assert.equal(brand.variant, undefined)
    assert.deepEqual(getAppManifestRewrites(input), { beforeFiles: [] })
  }
  const dev = getAppBrand('dev')
  assert.equal(dev.name, 'Bible Notes Dev')
  assert.equal(dev.themeColor, '#166534')
  assert.equal(dev.manifestAsset, '/manifest-dev.json')
  assert.equal(dev.variant, 'dev')
  assert.equal(APP_MANIFEST_PATH, '/manifest.json')
  assert.deepEqual(getAppManifestRewrites('dev'), {
    beforeFiles: [{ source: '/manifest.json', destination: '/manifest-dev.json' }],
  })
})

test('both install manifests match the page metadata and refer to valid icon assets', () => {
  for (const variant of [undefined, 'dev']) {
    const brand = getAppBrand(variant)
    const manifest = JSON.parse(readAsset(brand.manifestAsset).toString('utf8'))
    assert.equal(manifest.name, brand.name)
    assert.equal(manifest.short_name, brand.shortName)
    assert.equal(manifest.theme_color, brand.themeColor)
    assert.equal(manifest.id, '/')
    assert.equal(manifest.start_url, '/')
    assert.equal(manifest.scope, '/')
    const shortcut = manifest.shortcuts.find((item: { name: string }) => item.name === 'New Revelation')
    assert.equal(shortcut.url, '/revelations#quick-jot')
    assert.equal(shortcut.icons[0].src, brand.icon192)
    assert.ok(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable'))
    for (const path of [brand.icon192, brand.icon512, brand.iconSvg]) {
      assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === path))
    }
    assert.match(readAsset(brand.iconSvg).toString('utf8'), new RegExp(brand.themeColor, 'i'))
    for (const { src, sizes } of [...manifest.icons, { src: brand.appleIcon, sizes: '180x180' }]) {
      if (sizes === 'any') continue
      const bytes = readAsset(src)
      assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG')
      const [width, height] = sizes.split('x').map(Number)
      assert.equal(bytes.readUInt32BE(16), width, src)
      assert.equal(bytes.readUInt32BE(20), height, src)
    }
  }
})
