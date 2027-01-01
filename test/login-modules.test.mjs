import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatInviteValue,
  isInviteFormatValid,
  validatePassword,
  validatePasswordConfirm,
  validateUsername,
} from '../public/login/validation.js'
import { detectMotionProfile } from '../public/login/motion.js'
import { computeGalleryLayout } from '../public/login/gallery.js'

test('login validation formats invite codes and validates registration inputs', () => {
  assert.equal(formatInviteValue('echo1234abcd5678'), 'ECHO-1234-ABCD-5678')
  assert.equal(isInviteFormatValid('ECHO-1234-ABCD-5678'), true)
  assert.equal(isInviteFormatValid('1234-ABCD-5678'), true)
  assert.equal(isInviteFormatValid('SHORT'), false)

  assert.equal(validateUsername('alice_1').ok, true)
  assert.equal(validateUsername('admin').ok, false)
  assert.equal(validateUsername('_bad').ok, false)
  assert.equal(validateUsername('ab').ok, false)

  assert.equal(validatePassword('12345678').ok, true)
  assert.equal(validatePassword('   1234   ').ok, false)
  assert.equal(validatePasswordConfirm('12345678', '12345678').ok, true)
  assert.equal(validatePasswordConfirm('12345678', '12345679').ok, false)
})

test('motion profile degrades for reduced motion, saveData, slow networks, and low-end devices', () => {
  assert.deepEqual(detectMotionProfile({}), {
    reduced: false, saveData: false, staticBg: false, lowEnd: false, calm: false,
  })
  assert.equal(detectMotionProfile({ reducedMotion: true }).calm, true)
  assert.equal(detectMotionProfile({ saveData: true }).staticBg, true)
  assert.equal(detectMotionProfile({ saveData: true }).calm, true)
  assert.equal(detectMotionProfile({ effectiveType: '2g' }).staticBg, true)
  assert.equal(detectMotionProfile({ hardwareConcurrency: 2 }).lowEnd, true)
  assert.equal(detectMotionProfile({ deviceMemory: 4 }).calm, true)
})

test('gallery layout reduces columns on mobile and avoids duplicate DOM when static', () => {
  const mobile = computeGalleryLayout(390, 844, { animated: true })
  assert.ok(mobile.cols <= 3)
  assert.ok(mobile.per <= 4)

  const desktopAnim = computeGalleryLayout(1440, 900, { animated: true })
  const desktopStatic = computeGalleryLayout(1440, 900, { animated: false })
  assert.ok(desktopAnim.cols <= 7)
  assert.equal(desktopAnim.copies, 2)
  assert.equal(desktopStatic.copies, 1)
})
