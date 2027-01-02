import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword } from '../auth.mjs'
import { getAndroidVersion, isAndroidApp, textToBase64, triggerHaptic } from '../src/native-bridge.js'

const assets = fileURLToPath(new URL('../public/', import.meta.url))

function sendHttp(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c)).on('end', () => {
        const buffer = Buffer.concat(chunks)
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buffer,
          text: buffer.toString('utf8'),
          json: () => JSON.parse(buffer.toString('utf8')),
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

test('Android APK distribution endpoints: missing/invalid state, hot-drop metadata, streaming download, and auth boundaries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'echo-android-apk-'))
  await setOwnerPassword(dir, randomBytes(18).toString('base64url'))

  const server = await createEchoServer({ directory: dir, assets })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await once(server, 'close').catch(() => {})
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`

  // 1. Before any APK or latest.json exists: latest returns 200 { available: false }, apk returns 404
  const emptyLatest = await sendHttp(port, '/api/app/android/latest')
  assert.equal(emptyLatest.status, 200)
  assert.deepEqual(emptyLatest.json(), { available: false })

  const emptyHead = await sendHttp(port, '/api/app/android/latest', { method: 'HEAD' })
  assert.equal(emptyHead.status, 200)
  assert.equal(emptyHead.buffer.length, 0)

  const missingApk = await sendHttp(port, '/api/app/android/apk')
  assert.equal(missingApk.status, 404)
  const missingApkHead = await sendHttp(port, '/api/app/android/apk', { method: 'HEAD' })
  assert.equal(missingApkHead.status, 404)

  // Non-GET/HEAD writes and all private endpoints MUST stay blocked (401/403)
  assert.equal((await sendHttp(port, '/api/app/android/latest', { method: 'POST', headers: { origin, 'content-type': 'application/json' } })).status, 401)
  assert.equal((await sendHttp(port, '/api/app/android/apk', { method: 'POST', headers: { origin, 'content-type': 'application/json' } })).status, 401)
  assert.equal((await sendHttp(port, '/api/app/android/latest', { method: 'POST' })).status, 403)
  assert.equal((await sendHttp(port, '/api/worlds')).status, 401)
  assert.equal((await sendHttp(port, '/api/models')).status, 401)

  // 2. Invalid JSON or missing APK still safely returns { available: false }
  const appDir = join(dir, 'app')
  await mkdir(appDir, { recursive: true })
  await writeFile(join(appDir, 'latest.json'), '{not-valid-json', 'utf8')
  const badJsonRes = await sendHttp(port, '/api/app/android/latest')
  assert.equal(badJsonRes.status, 200)
  assert.deepEqual(badJsonRes.json(), { available: false })

  await writeFile(join(appDir, 'latest.json'), JSON.stringify({ versionCode: 102, versionName: '1.2.0', notes: '更新说明', force: false }), 'utf8')
  const noApkRes = await sendHttp(port, '/api/app/android/latest')
  assert.equal(noApkRes.status, 200)
  assert.deepEqual(noApkRes.json(), { available: false }, 'must require echo-latest.apk to exist')

  // 3. Hot-drop echo-latest.apk WITHOUT restarting server -> immediately available & streams exact bytes!
  const syntheticApk = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(256 * 1024 - 4)])
  await writeFile(join(appDir, 'echo-latest.apk'), syntheticApk)

  const latest = await sendHttp(port, '/api/app/android/latest')
  assert.equal(latest.status, 200)
  assert.deepEqual(latest.json(), {
    available: true,
    versionCode: 102,
    versionName: '1.2.0',
    notes: '更新说明',
    force: false,
    size: syntheticApk.length,
    downloadUrl: '/api/app/android/apk',
  })

  const apkHead = await sendHttp(port, '/api/app/android/apk', { method: 'HEAD' })
  assert.equal(apkHead.status, 200)
  assert.equal(apkHead.headers['content-type'], 'application/vnd.android.package-archive')
  assert.equal(apkHead.headers['content-disposition'], 'attachment; filename="echo-android.apk"')
  assert.equal(apkHead.headers['content-length'], String(syntheticApk.length))
  assert.equal(apkHead.buffer.length, 0)

  const apkGet = await sendHttp(port, '/api/app/android/apk')
  assert.equal(apkGet.status, 200)
  assert.equal(apkGet.headers['content-type'], 'application/vnd.android.package-archive')
  assert.equal(apkGet.headers['content-disposition'], 'attachment; filename="echo-android.apk"')
  assert.equal(apkGet.headers['content-length'], String(syntheticApk.length))
  assert.deepEqual(apkGet.buffer, syntheticApk)
})

test('native-bridge helpers handle browser fallback, UTF-8 base64 encoding, and AndroidBridge version parsing', t => {
  assert.equal(isAndroidApp(), false)
  assert.equal(getAndroidVersion(), null)
  const b64 = textToBase64('Echo 世界备份 🌏')
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), 'Echo 世界备份 🌏')

  const prevWindow = globalThis.window
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })
  const haptics = []
  globalThis.window = {
    AndroidBridge: {
      getAppVersion: () => JSON.stringify({ versionCode: 105, versionName: '1.5.0' }),
      haptic: kind => haptics.push(kind),
    },
  }
  assert.equal(isAndroidApp(), true)
  assert.deepEqual(getAndroidVersion(), { versionCode: 105, versionName: '1.5.0' })
  assert.equal(triggerHaptic('send'), true)
  assert.deepEqual(haptics, ['send'])
})
