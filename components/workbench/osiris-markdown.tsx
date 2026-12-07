"use client"

import { useMemo, useState } from "react"
import { Check, Copy } from "lucide-react"
import { parseMarkdownBlocks, type InlineSpan, type MarkdownBlock } from "@/lib/osiris/markdown-blocks"

function renderInlineSpans(spans: InlineSpan[], keyPrefix: string) {
  return spans.map((sp, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (sp.kind) {
      case "text":
        return <span key={key}>{sp.text}</span>
      case "code":
        return (
          <code
            key={key}
            className="rounded border border-cyan-500/25 bg-[#0a1220] px-1 py-0.5 font-mono text-[11px] text-cyan-200"
          >
            {sp.text}
          </code>
        )
      case "bold":
        return (
          <strong key={key} className="font-semibold text-slate-100">
            {renderInlineSpans(sp.children, key)}
          </strong>
        )
      case "italic":
        return (
          <em key={key} className="italic text-slate-200">
            {renderInlineSpans(sp.children, key)}
          </em>
        )
      case "link": {
        const external = sp.href.startsWith("http://") || sp.href.startsWith("https://")
        return (
          <a
            key={key}
            href={sp.href}
            target={external ? "_blank" : undefined}
            rel={external ? "noreferrer noopener" : undefined}
            className="text-cyan-300 underline decoration-cyan-500/50 underline-offset-2 hover:text-cyan-200"
          >
            {sp.label}
          </a>
        )
      }
    }
  })
}

function CodeBlockCard({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="overflow-hidden rounded-md border border-[#1d2a40] bg-[#070a10]">
      <div className="flex items-center justify-between border-b border-[#182234] bg-[#0c121e] px-2.5 py-1 font-mono text-[10px] text-slate-400">
        <span className="uppercase tracking-wider text-cyan-300">{language}</span>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${language} code block`}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function OsirisMarkdown({ content, className = "" }: { content: string; className?: string }) {
  const blocks: MarkdownBlock[] = useMemo(() => parseMarkdownBlocks(content), [content])

  return (
    <div className={`space-y-2 text-xs leading-relaxed text-slate-200 ${className}`} data-testid="osiris-markdown">
      {blocks.map((block, bIdx) => {
        const key = `md-${bIdx}`
        switch (block.kind) {
          case "heading": {
            const cls =
              block.level === 1
                ? "text-sm font-bold text-slate-100 pt-1"
                : block.level === 2
                  ? "text-xs font-bold uppercase tracking-wide text-cyan-200 pt-1"
                  : "text-xs font-semibold text-cyan-300 pt-0.5"
            return (
              <div key={key} role="heading" aria-level={block.level} className={cls}>
                {renderInlineSpans(block.spans, key)}
              </div>
            )
          }
          case "paragraph":
            return (
              <p key={key} className="break-words leading-relaxed text-slate-200">
                {renderInlineSpans(block.spans, key)}
              </p>
            )
          case "code":
            return <CodeBlockCard key={key} language={block.language} code={block.code} />
          case "blockquote":
            return (
              <blockquote
                key={key}
                className="border-l-2 border-cyan-400/60 bg-cyan-950/20 px-2.5 py-1.5 text-[11px] text-cyan-100"
              >
                {renderInlineSpans(block.spans, key)}
              </blockquote>
            )
          case "list":
            return block.ordered ? (
              <ol key={key} className="list-decimal space-y-1 pl-4 text-slate-200">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-li-${iIdx}`} className="break-words">
                    {renderInlineSpans(item, `${key}-li-${iIdx}`)}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={key} className="list-disc space-y-1 pl-4 text-slate-200">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-li-${iIdx}`} className="break-words">
                    {renderInlineSpans(item, `${key}-li-${iIdx}`)}
                  </li>
                ))}
              </ul>
            )
          case "table":
            return (
              <div key={key} className="overflow-x-auto rounded border border-[#1d2a40]">
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-[#1d2a40] bg-[#0d1422] text-slate-300">
                      {block.headers.map((hdr, hIdx) => (
                        <th key={`${key}-th-${hIdx}`} className="px-2 py-1.5 font-semibold">
                          {renderInlineSpans(hdr, `${key}-th-${hIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2436]/70">
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td key={`${key}-td-${rIdx}-${cIdx}`} className="px-2 py-1 text-slate-200">
                            {renderInlineSpans(cell, `${key}-td-${rIdx}-${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case "hr":
            return <hr key={key} className="border-[#1d2a40]" />
        }
      })}
    </div>
  )
}
