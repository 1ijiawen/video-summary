import { useMemo, useState } from 'react'
import { ExternalLink, Search } from 'lucide-react'
import type { Platform, TranscriptSegment } from '../types'

interface TranscriptViewProps {
  segments: TranscriptSegment[]
  platform: Platform
  canonicalUrl: string
  pageNum: number
}

function formatTs(sec: number): string {
  const total = Math.max(0, Math.floor(sec))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function buildJumpLink(platform: Platform, url: string, pageNum: number, seconds: number): string {
  const base = (url || '').split('?')[0]
  if (!base) return '#'
  const sec = Math.max(0, Math.floor(seconds))
  if (platform === 'bilibili') {
    return pageNum > 1 ? `${base}?p=${pageNum}&t=${sec}` : `${base}?t=${sec}`
  }
  return base
}

export function TranscriptView({
  segments,
  platform,
  canonicalUrl,
  pageNum,
}: TranscriptViewProps) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return segments
    return segments.filter((seg) => seg.text.toLowerCase().includes(q))
  }, [segments, query])

  if (!segments.length) {
    return (
      <div className="py-12 text-center text-xs text-zinc-400 dark:text-zinc-500">
        当前任务暂无转写原文数据
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`在 ${segments.length} 条转写文本中搜索关键词...`}
          className="w-full rounded-lg border border-zinc-200 bg-zinc-50/70 py-2 pr-3 pl-9 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100 dark:focus:border-zinc-600 dark:focus:bg-[#141416]"
        />
      </div>

      <div className="divide-y divide-zinc-100 rounded-lg border border-zinc-200/80 dark:divide-zinc-800/70 dark:border-zinc-800">
        {filtered.map((seg, idx) => {
          const href = buildJumpLink(platform, canonicalUrl, pageNum, seg.start)
          return (
            <div
              key={`${seg.start}-${idx}`}
              className="flex items-start gap-3 px-3.5 py-2.5 text-sm transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
            >
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 transition-colors hover:bg-zinc-200 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
                title={platform === 'bilibili' ? '点击跳转到 B站对应时间点' : '点击打开原视频'}
              >
                <span>{formatTs(seg.start)}</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </a>
              <p className="leading-relaxed text-zinc-700 dark:text-zinc-300">{seg.text}</p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
