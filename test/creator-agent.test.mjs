import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { buildCreatorDossier, parseCreatorResponse, executeCreatorProposal } from '../creator-agent.mjs'
import { reply } from '../chat.mjs'
import { openWorldStore } from '../world-store.mjs'
import { createEchoServer } from '../server.mjs'
import { setOwnerPassword } from '../auth.mjs'
import { roster } from '../src/characters.js'

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function tmpDir(prefix = 'echo-agent-test-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('creator-agent: parses discussion vs proposals and resolves imageRef / wallpaperRef cleanly', () => {
  const knownImages = [
    { kind: 'image', ref: '图1', artId: 'art_portrait_1', name: 'linwan.png' },
    { kind: 'image', ref: '图2', artId: 'art_wall_2', name: 'teahouse.png' },
  ]
  const discuss = parseCreatorResponse(JSON.stringify({
    reply: '我们先聊聊反差感，你更喜欢温柔外壳还是毒舌外壳？',
    proposals: [],
  }), { knownImages, builtinRoster: roster })
  assert.equal(discuss.proposals.length, 0)
  assert.match(discuss.reply, /反差感/)

  const create = parseCreatorResponse(JSON.stringify({
    reply: '方案已整理好，确认后一键创建。',
    proposals: [
      {
        action: 'create_character',
        summary: '创建原创角色「林晚」',
        data: {
          name: '林晚',
          subtitle: '雨夜茶馆的旧书修复师',
          tags: ['日常陪伴', '心动剧情'],
          persona: '温柔克制但偶尔一针见血的旧书修复师。',
          greeting: '*她推开木门，雨水顺着伞骨滴落。*\n这么晚才来，茶快凉了。',
          imageRef: '图1',
        },
      },
      {
        action: 'create_group',
        summary: '创建群聊「雾夜茶馆」',
        data: {
          name: '雾夜茶馆',
          genre: '都市奇幻',
          premise: '凌晨两点只对失眠者开放的茶馆。',
          characters: [
            { useExisting: '闻弦' },
            { name: '林晚', subtitle: '旧书修复师', persona: '温柔克制。', imageRef: '图1' },
          ],
          scenes: [{
            title: '一楼茶室',
            description: '雨打玻璃窗，暖灯微黄。',
            present: ['闻弦', '林晚'],
            wallpaperRef: '图2',
            opening: [{ speaker: '林晚', content: '今夜客人不多，先坐吧。' }],
          }],
        },
      },
    ],
  }), { knownImages, builtinRoster: roster })

  assert.equal(create.proposals.length, 2)
  assert.equal(create.proposals[0].status, 'pending')
  assert.equal(create.proposals[0].data.image, '/api/art/art_portrait_1/image')
  assert.equal(create.proposals[1].data.characters[1].image, '/api/art/art_portrait_1/image')
  assert.equal(create.proposals[1].data.scenes[0].wallpaperId, 'art_wall_2')

  const dossier = buildCreatorDossier({
    nickname: '小王',
    builtinRoster: roster,
    attachments: [
      knownImages[0],
      { kind: 'text', ref: '文件1', name: '世界观.md', content: '一座漂浮在云海之上的旧书店。' },
    ],
    userMessage: '按这个设定帮我建角色',
  })
  assert.match(dossier, /图1：linwan\.png/)
  assert.match(dossier, /漂浮在云海之上的旧书店/)
})

test('chat.mjs multimodal reply automatically falls back to plain text when upstream model rejects image_url', async () => {
  const seenPayloads = []
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    seenPayloads.push(body)
    if (seenPayloads.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'vision unsupported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"reply":"已降级纯文本回复","proposals":[]}' } }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const provider = {
    id: 'test-text',
    name: 'TestText',
    purpose: 'text',
    kind: 'openai',
    url: 'https://example.test/v1/chat/completions',
    key: 'sk-test',
    model: 'deepseek-chat',
    options: {},
  }
  let out = ''
  for await (const chunk of reply({
    task: 'agent',
    source: '请把图1做成角色卡',
    images: [{ ref: '图1', name: 'a.png', dataUrl: TINY_PNG_DATA_URL }],
  }, provider, undefined, fakeFetch)) {
    out += chunk
  }
  assert.equal(seenPayloads.length, 2)
  assert.ok(Array.isArray(seenPayloads[0].messages[1].content), 'first request sends multimodal content array')
  assert.equal(typeof seenPayloads[1].messages[1].content, 'string', 'fallback retry sends plain text content')
  assert.match(out, /已降级纯文本回复/)
})

test('HTTP server: Global Creator Agent upload -> chat -> apply character/group + World Agent image/wallpaper ops', async () => {
  const dir = tmpDir('echo-agent-http-')
  let server
  try {
    await setOwnerPassword(dir, 'agent-pass-123456')
    let mockMode = 'creator'
    const mockFetch = async (_url, init) => {
      const payload = JSON.parse(init.body)
      const userContent = typeof payload.messages[1].content === 'string'
        ? payload.messages[1].content
        : payload.messages[1].content.find(c => c.type === 'text')?.text || ''

      if (mockMode === 'creator') {
        assert.match(userContent, /图1/)
        assert.match(userContent, /夜航船大纲/)
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: '我按你的设定稿和图1整理好了角色与群聊方案，确认后即可创建。',
                proposals: [
                  {
                    action: 'create_character',
                    summary: '创建角色「沈舟」',
                    data: {
                      name: '沈舟',
                      subtitle: '夜航船大副',
                      tags: ['奇幻冒险'],
                      persona: '沉稳敏锐的夜航船大副。',
                      greeting: '雾起了，先抓紧栏杆。',
                      imageRef: '图1',
                    },
                  },
                  {
                    action: 'create_group',
                    summary: '创建群聊「云海夜航」',
                    data: {
                      name: '云海夜航',
                      genre: '奇幻冒险',
                      premise: '穿过迷雾的云海客轮。',
                      saveCharacters: false,
                      characters: [
                        { useExisting: '闻弦' },
                        { name: '沈舟', subtitle: '夜航船大副', persona: '沉稳敏锐。', imageRef: '图1' },
                      ],
                      scenes: [{
                        title: '前甲板',
                        description: '风声掠过灯笼。',
                        present: ['闻弦', '沈舟'],
                        wallpaperRef: '图2',
                        opening: [{ speaker: '沈舟', content: '前面有钟声。' }],
                      }],
                    },
                  },
                ],
              }),
            },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }

      // World Agent image + wallpaper update mode
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              reply: '已把图1设为沈舟的新立绘，并把图2换成了当前场景背景。',
              ops: [
                { op: 'set_character_image', summary: '更换沈舟立绘', confirm: false, data: { name: '沈舟', imageRef: '图1' } },
                { op: 'set_scene_wallpaper', summary: '更换前甲板背景图', confirm: false, data: { wallpaperRef: '图2' } },
              ],
              suggestRegenerate: false,
            }),
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    server = await createEchoServer({ directory: dir, godRequest: mockFetch })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = `http://127.0.0.1:${server.address().port}`

    const loginRes = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ username: 'admin', password: 'agent-pass-123456' }),
    })
    assert.equal(loginRes.status, 200)
    const cookie = loginRes.headers.getSetCookie()[0].split(';')[0]
    const req = (path, opts = {}) => fetch(`${base}${path}`, {
      ...opts,
      headers: { 'content-type': 'application/json', origin: base, cookie, ...(opts.headers || {}) },
    })

    // Configure a mock text model so Agent endpoints have an active provider
    const addModelRes = await req('/api/models', {
      method: 'POST',
      body: JSON.stringify({
        name: 'MockLLM',
        purpose: 'text',
        kind: 'openai',
        key: 'sk-mock-key',
        model: 'gpt-4o-mini',
        base: 'https://api.openai.com/v1',
      }),
    })
    assert.equal(addModelRes.status, 200)
    const modelPayload = await addModelRes.json()
    const model = Array.isArray(modelPayload) ? modelPayload[0] : (modelPayload.model || modelPayload.models?.[0] || modelPayload)
    assert.ok(model?.id)

    // 1. Upload two images (portrait + wallpaper) via /api/agent/upload
    const up1 = await (await req('/api/agent/upload', {
      method: 'POST',
      body: JSON.stringify({ name: 'shenzhou.png', size: '512x768', dataUrl: TINY_PNG_DATA_URL }),
    })).json()
    const up2 = await (await req('/api/agent/upload', {
      method: 'POST',
      body: JSON.stringify({ name: 'deck.png', size: '1280x720', dataUrl: TINY_PNG_DATA_URL }),
    })).json()
    assert.ok(up1.artId && up1.url.startsWith('/api/art/'))
    assert.ok(up2.artId && up2.url.startsWith('/api/art/'))

    // 2. Chat with Global Creator Agent with image + text doc attachments
    const chatRes = await req('/api/agent/chat', {
      method: 'POST',
      body: JSON.stringify({
        message: '帮我把沈舟和云海夜航建出来',
        provider: model.id,
        attachments: [
          { kind: 'image', ref: '图1', artId: up1.artId, url: up1.url, name: up1.name, size: up1.size },
          { kind: 'image', ref: '图2', artId: up2.artId, url: up2.url, name: up2.name, size: up2.size },
          { kind: 'text', ref: '文件1', name: '夜航船大纲.md', content: '夜航船大纲：穿行云海的列车式客轮。', chars: 18 },
        ],
      }),
    })
    assert.equal(chatRes.status, 200)
    const chatData = await chatRes.json()
    assert.equal(chatData.proposals.length, 2)
    assert.equal(chatData.assistantMessage.proposals.length, 2)
    const msgId = chatData.assistantMessage.id
    const [charProp, groupProp] = chatData.assistantMessage.proposals

    // 3. Apply character proposal -> verify template persisted with uploaded image URL
    const applyCharRes = await req('/api/agent/apply', {
      method: 'POST',
      body: JSON.stringify({ messageId: msgId, proposalId: charProp.id }),
    })
    assert.equal(applyCharRes.status, 201)
    const applyChar = await applyCharRes.json()
    assert.equal(applyChar.template.name, '沈舟')
    assert.equal(applyChar.template.image, up1.url)

    // Duplicate apply must return 409
    const dupRes = await req('/api/agent/apply', {
      method: 'POST',
      body: JSON.stringify({ messageId: msgId, proposalId: charProp.id }),
    })
    assert.equal(dupRes.status, 409)

    // 4. Apply group proposal -> verify world created with 2 cast & uploaded wallpaperId
    const applyGroupRes = await req('/api/agent/apply', {
      method: 'POST',
      body: JSON.stringify({ messageId: msgId, proposalId: groupProp.id }),
    })
    assert.equal(applyGroupRes.status, 201)
    const applyGroup = await applyGroupRes.json()
    assert.equal(applyGroup.world.name, '云海夜航')
    assert.equal(applyGroup.world.characters.length, 2)
    assert.equal(applyGroup.world.scenes[0].wallpaperId, up2.artId)

    // 5. Test World Agent (/api/worlds/:id/agent) with image attachments -> updates portrait & wallpaper!
    mockMode = 'world'
    const up3 = await (await req('/api/agent/upload', {
      method: 'POST',
      body: JSON.stringify({ name: 'new-avatar.png', size: '512x512', dataUrl: TINY_PNG_DATA_URL }),
    })).json()
    const up4 = await (await req('/api/agent/upload', {
      method: 'POST',
      body: JSON.stringify({ name: 'new-wall.png', size: '1280x720', dataUrl: TINY_PNG_DATA_URL }),
    })).json()
    const worldAgentRes = await req(`/api/worlds/${applyGroup.world.id}/agent`, {
      method: 'POST',
      body: JSON.stringify({
        message: '把图1换给沈舟当头像，图2设成当前场景背景',
        provider: model.id,
        attachments: [
          { kind: 'image', ref: '图1', artId: up3.artId, url: up3.url, name: up3.name },
          { kind: 'image', ref: '图2', artId: up4.artId, url: up4.url, name: up4.name },
        ],
      }),
    })
    assert.equal(worldAgentRes.status, 200)
    const waData = await worldAgentRes.json()
    assert.equal(waData.opError, '')
    assert.equal(waData.applied.length, 2)
    const updatedShen = waData.world.characters.find(c => c.name === '沈舟')
    assert.equal(updatedShen.image, up3.url)
    assert.equal(waData.world.scenes[0].wallpaperId, up4.artId)
    assert.equal(waData.world.directorMessages[0].attachments.length, 2)

    // 6. Verify Agent history persists & clears cleanly
    const hist = await (await req('/api/agent/history')).json()
    assert.equal(hist.messages.length, 2)
    assert.equal(hist.messages[1].proposals.every(p => p.status === 'applied'), true)
    const cleared = await (await req('/api/agent/clear', { method: 'POST', body: '{}' })).json()
    assert.equal(cleared.messages.length, 0)
  } finally {
    if (server) {
      server.closeAllConnections()
      await new Promise(r => server.close(r))
    }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* windows sqlite handle cleanup */ }
  }
})
