import test from 'node:test'
import assert from 'node:assert/strict'
import { swipeStep, wrap } from '../src/carousel.js'

test('poster navigation wraps both ways and commits at most one step', () => {
  assert.equal(wrap(-1, 5), 4)
  assert.equal(wrap(5, 5), 0)
  assert.equal(wrap(2 - 4, 5), 3)
  assert.equal(swipeStep(-700, -3, 360), 1)
  assert.equal(swipeStep(700, 3, 360), -1)
})

test('slow drags respect the poster width up to a desktop cap', () => {
  assert.equal(swipeStep(-65, 0, 290), 1)
  assert.equal(swipeStep(-65, 0, 382), 0)
  assert.equal(swipeStep(96, 0, 1200), -1)
})

test('short flicks must have enough travel and a matching release direction', () => {
  assert.equal(swipeStep(-27, -.6, 360), 1)
  assert.equal(swipeStep(27, .6, 360), -1)
  assert.equal(swipeStep(27, -.6, 360), 0)
  assert.equal(swipeStep(-27, 0, 360), 0)
  assert.equal(swipeStep(10, 1.6, 360), 0)
})
