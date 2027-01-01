import test from 'node:test'
import assert from 'node:assert/strict'
import { avatarAccent, defaultAccent, palettes, readingSettings, readingStyle, scenery, visibleScenery } from '../src/reading.js'

test('old saves and invalid display values fall back without affecting other preferences', () => {
  const defaults = { layout:'bubble', theme:'avatar', bubble:15, novel:18, background:35, scenery:'harbor', motion:true, showThoughts:true, speechMode:'dialogue' }
  assert.deepEqual(readingSettings(), defaults)
  assert.deepEqual(readingSettings({ layout:'bad', theme:'other', bubble:'20', novel:999, background:-1, scenery:'unknown', motion:'no', showThoughts:'no', speechMode:'invalid' }), defaults)
  const saved = { layout:'novel', theme:'rose', bubble:14, novel:22, background:0, scenery:'plain', motion:false, showThoughts:false, speechMode:'dialogue-action' }
  assert.deepEqual(readingSettings(saved), saved)
  assert.equal(readingSettings({ speechMode:'all' }).speechMode, 'all')
  const color = palettes.find(p => p.id === 'rose').color
  assert.deepEqual(readingStyle(saved, '#abc123'), {'--mint':color, '--reading-size':'22px', '--wall-shade':'100%'})
  assert.equal(readingStyle({ ...saved, layout:'bubble' })['--reading-size'], '14px')
  assert.equal(readingStyle(defaults,'#abc123')['--mint'], '#abc123')
  assert.equal(readingStyle(defaults)['--mint'], defaultAccent)
})

test('backdrops respect old preferences, hidden images and per-thread album overrides', () => {
  const old = readingSettings({ layout:'novel', theme:'rose', background:20 })
  assert.equal(old.scenery, 'harbor')
  assert.equal(old.layout, 'novel')
  assert.equal(old.background, 20)
  assert.equal(old.showThoughts, true)
  assert.equal(old.speechMode, 'dialogue')
  for (const {id} of scenery) {
    const saved = readingSettings({ ...old, scenery:id })
    assert.equal(saved.scenery, id)
    assert.equal(visibleScenery(saved, { '--wall':'url(album)' }), undefined)
    assert.equal(visibleScenery({ ...saved, background:0 }), undefined)
    assert.equal(visibleScenery(saved), id === 'plain' ? undefined : id)
  }
})

test('transparent, dark and neutral pixels do not drown out a colored portrait', () => {
  const neutral = [180,180,180,255, 255,0,0,0, 4,30,20,255, 255,255,255,255]
  assert.equal(avatarAccent([]), defaultAccent)
  assert.equal(avatarAccent(neutral), defaultAccent)
  const blue = [0,0,255,255], red = [255,0,0,255]
  assert.notEqual(avatarAccent(blue),avatarAccent(red))
  assert.equal(avatarAccent([...neutral,...blue,...neutral]),avatarAccent(blue))
  assert.equal(avatarAccent([...blue,...red,...blue]),avatarAccent(blue))
  assert.equal(avatarAccent([255,5,0,255, 255,0,5,255]),avatarAccent(red))
})

function luminance(hex) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, factor, i) => {
    const s = parseInt(hex.slice(1+i*2,3+i*2),16)/255
    return sum + factor*(s<=0.04045 ? s/12.92 : ((s+0.055)/1.055)**2.4)
  },0)
}

test('every hue and preset contrasts with the dark chat surface and the self bubble ink', () => {
  const colors = new Set(palettes.map(p=>p.color).filter(Boolean))
  for (let r=0;r<=255;r+=51) for (let g=0;g<=255;g+=51) for (let b=0;b<=255;b+=51) {
    colors.add(avatarAccent([r,g,b,255]))
  }
  assert.ok(colors.size >= 24)
  for (const accent of colors) {
    assert.match(accent,/^#[0-9a-f]{6}$/)
    for (const dark of ['#101113','#14171e','#161821','#26272d']) {
      assert.ok((luminance(accent)+.05)/(luminance(dark)+.05) >= 4.5, accent+' / '+dark)
    }
  }
})
