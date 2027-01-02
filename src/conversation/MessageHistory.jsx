import React, { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Message } from './Message'
import { HISTORY_PAGE_SIZE, computeVisibleWindow, speakerFor } from './conversation-utils.js'

// Stream updates change the pending bubble, not the saved conversation.
// Long histories render incrementally from the tail while preserving scroll.
export const MessageHistory = memo(function MessageHistory({
  messages, c, art, busy, onArt, onOpenAlbum, canBranch, onBranch, onRetry,
  scrollToEnd, replacing, voices, hitIndex, searchQuery, onRestore,
  showThoughts, speechMode, scroller, settledIndex = -1,
}) {
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE)
  const prevScrollHeight = useRef(null)

  const illustrations = useMemo(() => {
    const byMessage = new Map()
    for (const pic of art) {
      if (!byMessage.has(pic.at)) byMessage.set(pic.at, [])
      byMessage.get(pic.at).push(pic)
    }
    return byMessage
  }, [art])

  const displayed = useMemo(() => replacing ? messages.slice(0, -1) : messages, [messages, replacing])
  const { start, hidden } = computeVisibleWindow(displayed.length, visibleCount, hitIndex)
  const lastIndex = messages.length - 1

  useLayoutEffect(() => {
    if (prevScrollHeight.current === null || !scroller?.current) return
    const delta = scroller.current.scrollHeight - prevScrollHeight.current
    if (delta > 0) scroller.current.scrollTop += delta
    prevScrollHeight.current = null
  }, [start, scroller])

  function loadEarlier() {
    prevScrollHeight.current = scroller?.current?.scrollHeight ?? null
    setVisibleCount(count => Math.min(displayed.length, Math.max(count, displayed.length - start) + HISTORY_PAGE_SIZE))
  }

  return <>
    {hidden > 0 && <button type="button" className="load-earlier" onClick={loadEarlier}>
      显示更早的消息（还有 {hidden} 条）
    </button>}
    {displayed.slice(start).map((m, offset) => {
      const i = start + offset
      const isLast = i === lastIndex
      return <React.Fragment key={i}>
        <Message
          index={i}
          hit={i === hitIndex ? searchQuery : ''}
          interrupted={m.interrupted}
          fromStream={i === settledIndex}
          text={m.content}
          user={m.role === 'user'}
          c={m.author ? (speakerFor(c, m.author) || (!c?.members?.length ? c : undefined)) : c}
          speaker={m.speaker}
          voices={voices}
          showThoughts={showThoughts}
          speechMode={speechMode}
          busy={busy}
          canRetry={isLast && !!onRetry}
          onRetry={onRetry}
          versionCount={isLast ? (m.versions?.length || 0) : 0}
          onRestore={onRestore}
          canBranch={canBranch}
          onArt={onArt}
          onBranch={onBranch}
        />
        {illustrations.get(i)?.map(pic => <button key={pic.id} type="button" className="still" onClick={() => onOpenAlbum(i, pic)}>
          <img src={pic.image} alt="打开剧情插图" loading="lazy" onLoad={scrollToEnd}/>
        </button>)}
      </React.Fragment>
    })}
  </>
})
