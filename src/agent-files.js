import { uploadAgentImage } from './world-api'

export const AGENT_FILE_ACCEPT = 'image/png,image/jpeg,image/webp,.txt,.md,.json,.csv,.yaml,.yml'

const TEXT_EXT = /\.(?:txt|md|markdown|json|csv|yaml|yml|log)$/i

function nextRefNumber(existingHistory = [], pending = [], kind = 'image') {
  const prefix = kind === 'image' ? '图' : '文件'
  let maxN = 0
  const scan = list => {
    for (const a of (list || [])) {
      if (a?.kind !== kind || typeof a.ref !== 'string') continue
      const m = a.ref.match(new RegExp(`^${prefix}(\\d+)$`))
      if (m) maxN = Math.max(maxN, Number(m[1]))
    }
  }
  for (const msg of existingHistory) scan(msg?.attachments)
  scan(pending)
  return `${prefix}${maxN + 1}`
}

async function compressImageToDataUrl(file, maxEdge = 1280) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, w, h)
    let dataUrl = canvas.toDataURL('image/webp', 0.86)
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.88)
    }
    return { dataUrl, size: `${w}x${h}` }
  } finally {
    bitmap.close?.()
  }
}

/**
 * Processes one or more picked/dropped/pasted files for either Global Agent or World Agent:
 * - Images are compressed client-side and persisted via POST /api/agent/upload (user-isolated).
 * - Text/setting files (.txt/.md/.json/etc.) are read safely as UTF-8 text.
 */
export async function prepareAgentFiles(fileList, { history = [], pending = [], maxPending = 6 } = {}) {
  const files = [...(fileList || [])].filter(Boolean)
  const added = []
  const errors = []
  const working = [...pending]

  for (const file of files) {
    if (working.length >= maxPending) {
      errors.push(`单条消息最多附加 ${maxPending} 个文件。`)
      break
    }
    const isImage = file.type?.startsWith('image/')
    const isText = file.type?.startsWith('text/') || file.type === 'application/json' || TEXT_EXT.test(file.name || '')

    if (isImage) {
      if (file.size > 15 * 1024 * 1024) {
        errors.push(`「${file.name || '图片'}」超过 15 MB，请先压缩。`)
        continue
      }
      try {
        const { dataUrl, size } = await compressImageToDataUrl(file)
        const uploaded = await uploadAgentImage({
          dataUrl,
          name: file.name || '上传图片',
          size,
        })
        const ref = nextRefNumber(history, working, 'image')
        const item = {
          kind: 'image',
          ref,
          artId: uploaded.artId,
          url: uploaded.url,
          name: uploaded.name || file.name || '图片',
          size: uploaded.size || size,
        }
        working.push(item)
        added.push(item)
      } catch (err) {
        errors.push(err?.message || `上传「${file.name || '图片'}」失败。`)
      }
    } else if (isText) {
      if (file.size > 1024 * 1024) {
        errors.push(`「${file.name}」超过 1 MB，请精简文本后再上传。`)
        continue
      }
      try {
        const raw = (await file.text()).trim()
        if (!raw) {
          errors.push(`「${file.name}」是空文件。`)
          continue
        }
        const content = raw.slice(0, 24000)
        const ref = nextRefNumber(history, working, 'text')
        const item = {
          kind: 'text',
          ref,
          name: file.name || '设定文档.txt',
          content,
          chars: content.length,
        }
        working.push(item)
        added.push(item)
      } catch {
        errors.push(`读取「${file.name}」失败。`)
      }
    } else {
      errors.push(`暂不支持「${file.name || file.type}」，请上传图片（PNG/JPG/WebP）或文本文档（TXT/MD/JSON）。`)
    }
  }

  return { added, errors }
}
