import { useLayoutEffect, useRef } from 'react'

// Keep the desktop panels mounted (including avatar colors), but make them
// modal on small screens. Restore exactly the focus and inert state we replaced.
export function useDrawer(open, breakpoint, close) {
  const panel = useRef(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    if (!open) return
    const media = matchMedia(breakpoint)
    if (!media.matches) {
      dismiss.current()
      return
    }
    const el = panel.current
    if (!el) return
    const origin = document.activeElement, blocked = []
    for (let node=el;node && node.parentElement && !node.classList.contains('app');node=node.parentElement) {
      for (const other of node.parentElement.children) {
        if (node===other || other.inert || other.matches('.backdrop,dialog')) continue
        blocked.push(other); other.inert=true
      }
    }
    const items=()=>[...el.querySelectorAll('button:enabled,a[href],input:enabled,textarea:enabled,select:enabled')].filter(b=>b.getClientRects().length)
    const keys=e=>{
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if (e.key==='Escape') { e.preventDefault(); dismiss.current(); return }
      if (e.key!=='Tab') return
      const list=items(), first=list[0], last=list.at(-1)
      if (!el.contains(document.activeElement) || document.activeElement===(e.shiftKey?first:last)) {
        e.preventDefault(); (e.shiftKey?last:first)?.focus()
      }
    }
    const resize=()=>{if (!media.matches) dismiss.current()}
    media.addEventListener('change',resize)
    document.addEventListener('keydown',keys,true)
    const closeButton = el.querySelector('.icon-btn') || items()[0]
    closeButton?.focus({preventScroll:true})
    return ()=>{
      media.removeEventListener('change',resize)
      document.removeEventListener('keydown',keys,true)
      blocked.forEach(n=>{n.inert=false})
      if (origin?.isConnected) origin.focus({preventScroll:true})
    }
  },[open,breakpoint])
  return panel
}
