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
      <div className="py-12 text-center text-xs text-[#8A877F]">
        当前任务暂无转写原文数据
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#8A877F]" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`在 ${segments.length} 条转写文本中搜索关键词...`}
          className="w-full rounded-xl border border-[#E3E1DA] bg-white py-2 pr-3 pl-9 text-xs text-[#1F1E1C] placeholder:text-[#9A978F] focus:border-[#CFCBC1] focus:outline-none dark:border-[#383836] dark:bg-[#2A2A29] dark:text-[#ECEBE4] dark:focus:border-[#4F4F4C]"
        />
      </div>

      <div className="divide-y divide-[#EFECE5] rounded-xl border border-[#E6E4DD] bg-white/75 dark:divide-[#323230] dark:border-[#343432] dark:bg-[#272726]">
        {filtered.map((seg, idx) => {
          const href = buildJumpLink(platform, canonicalUrl, pageNum, seg.start)
          return (
            <div
              key={`${seg.start}-${idx}`}
              className="flex items-start gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-[#F4F3EE]/80 dark:hover:bg-[#2E2E2C]"
            >
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md bg-[#EFECE5] px-1.5 py-0.5 font-mono text-[11px] text-[#595750] transition-colors hover:bg-[#D97757]/15 hover:text-[#B8593B] dark:bg-[#343432] dark:text-[#D5D3CB] dark:hover:bg-[#D97757]/20 dark:hover:text-[#F1A388]"
                title={platform === 'bilibili' ? '点击跳转到 B站对应时间点' : '点击打开原视频'}
              >
                <span>{formatTs(seg.start)}</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </a>
              <p className="leading-relaxed text-[#383632] dark:text-[#D9D7D0]">{seg.text}</p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
