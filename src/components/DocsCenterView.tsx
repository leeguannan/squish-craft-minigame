import { useMemo, useState } from 'react';
import { Check, Copy, Download, Search } from 'lucide-react';
import { parseInlineMarkdown, parseMarkdownDocument, type MarkdownBlock } from '../lib/markdownUtils';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportUtils';

export interface DocEntry {
  id: string;
  shortLabel: string;
  filename: string;
  repoPath: string;
  owner: string;
  content: string;
}

interface DocsCenterViewProps {
  docs: DocEntry[];
}

function renderInline(text: string) {
  const segments = parseInlineMarkdown(text);
  return segments.map((seg, idx) => {
    if (seg.type === 'bold') {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {seg.value}
        </strong>
      );
    }
    if (seg.type === 'code') {
      return (
        <code
          key={idx}
          className="font-mono text-[12px] bg-slate-100 text-slate-800 px-1.5 py-0.5 rounded"
        >
          {seg.value}
        </code>
      );
    }
    return <span key={idx}>{seg.value}</span>;
  });
}

function blockMatchesQuery(block: MarkdownBlock, query: string): boolean {
  const q = query.toLowerCase();
  if (block.type === 'heading' || block.type === 'paragraph') {
    return block.text.toLowerCase().includes(q);
  }
  if (block.type === 'blockquote') {
    return block.lines.some((l) => l.toLowerCase().includes(q));
  }
  if (block.type === 'list') {
    return block.items.some((item) => item.toLowerCase().includes(q));
  }
  if (block.type === 'code') {
    return block.content.toLowerCase().includes(q);
  }
  if (block.type === 'table') {
    return (
      block.headers.some((h) => h.toLowerCase().includes(q)) ||
      block.rows.some((r) => r.some((c) => c.toLowerCase().includes(q)))
    );
  }
  return false;
}

export function DocsCenterView({ docs }: DocsCenterViewProps) {
  const [activeDocId, setActiveDocId] = useState<string>(docs[0].id);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);

  const activeDoc = docs.find((d) => d.id === activeDocId) ?? docs[0];

  const { blocks, toc } = useMemo(
    () => parseMarkdownDocument(activeDoc.content),
    [activeDoc.content]
  );

  const visibleBlocks = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return blocks;
    return blocks.filter((b) => b.type !== 'hr' && blockMatchesQuery(b, q));
  }, [blocks, searchQuery]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(activeDoc.content);
    if (ok) {
      setCopiedDocId(activeDoc.id);
      window.setTimeout(() => setCopiedDocId(null), 2000);
    }
  };

  const handleDownload = () => {
    downloadTextFile(activeDoc.filename, activeDoc.content);
  };

  const handleScrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Document Segmented Bar & Actions */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="规范文档切换"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md"
        >
          {docs.map((doc) => {
            const isSelected = doc.id === activeDoc.id;
            return (
              <button
                key={doc.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => {
                  setActiveDocId(doc.id);
                  setSearchQuery('');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSelected
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {doc.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedDocId === activeDoc.id ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                已复制 Markdown
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                复制文档
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 rounded-md hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            下载 {activeDoc.filename}
          </button>
        </div>
      </div>

      {/* Main Content + Right TOC */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <article className="lg:col-span-9 bg-white border border-slate-200 rounded-lg p-6 md:p-8">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200">
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
              <span className="font-mono text-slate-700">{activeDoc.repoPath}</span>
              <span aria-hidden="true">·</span>
              <span>{activeDoc.owner}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeDoc.content.length} 字</span>
            </div>

            <div className="relative w-full sm:w-64">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选当前文档内容..."
                aria-label="筛选当前文档内容"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:bg-white"
              />
            </div>
          </div>

          {visibleBlocks.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm text-slate-600">
                当前文档中未匹配到 “{searchQuery}” 相关段落。
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-3 px-3 py-1.5 text-xs font-medium text-teal-700 border border-teal-200 rounded-md hover:bg-teal-50 cursor-pointer"
              >
                清除筛选条件
              </button>
            </div>
          ) : (
            <div className="mt-6 space-y-4 text-sm text-slate-700 leading-relaxed">
              {visibleBlocks.map((block, index) => {
                if (block.type === 'hr') {
                  return <hr key={index} className="my-6 border-slate-200" />;
                }

                if (block.type === 'heading') {
                  if (block.level === 1) {
                    return (
                      <h1
                        key={block.id}
                        id={block.id}
                        className="text-2xl font-bold text-slate-900 tracking-tight scroll-mt-20"
                      >
                        {block.text}
                      </h1>
                    );
                  }
                  if (block.level === 2) {
                    return (
                      <h2
                        key={block.id}
                        id={block.id}
                        className="text-lg font-semibold text-slate-900 pt-5 pb-2 border-b border-slate-100 scroll-mt-20"
                      >
                        {block.text}
                      </h2>
                    );
                  }
                  if (block.level === 3) {
                    return (
                      <h3
                        key={block.id}
                        id={block.id}
                        className="text-base font-semibold text-slate-900 pt-3 scroll-mt-20"
                      >
                        {block.text}
                      </h3>
                    );
                  }
                  return (
                    <h4
                      key={block.id}
                      id={block.id}
                      className="text-sm font-semibold text-slate-900 pt-2 scroll-mt-20"
                    >
                      {block.text}
                    </h4>
                  );
                }

                if (block.type === 'blockquote') {
                  return (
                    <div
                      key={index}
                      className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs text-slate-600 space-y-1"
                    >
                      {block.lines.map((line, i) => (
                        <p key={i}>{renderInline(line)}</p>
                      ))}
                    </div>
                  );
                }

                if (block.type === 'list') {
                  if (block.ordered) {
                    return (
                      <ol key={index} className="list-decimal pl-5 space-y-1.5 text-slate-700">
                        {block.items.map((item, i) => (
                          <li key={i}>{renderInline(item)}</li>
                        ))}
                      </ol>
                    );
                  }
                  return (
                    <ul key={index} className="list-disc pl-5 space-y-1.5 text-slate-700">
                      {block.items.map((item, i) => (
                        <li key={i}>{renderInline(item)}</li>
                      ))}
                    </ul>
                  );
                }

                if (block.type === 'code') {
                  return (
                    <pre
                      key={index}
                      className="bg-slate-900 text-slate-100 rounded-md p-4 overflow-x-auto text-xs font-mono leading-relaxed"
                    >
                      <code>{block.content}</code>
                    </pre>
                  );
                }

                if (block.type === 'table') {
                  return (
                    <div key={index} className="overflow-x-auto border border-slate-200 rounded-md">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            {block.headers.map((header, i) => (
                              <th key={i} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                                {renderInline(header)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {block.rows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-slate-50/70">
                              {row.map((cell, cIdx) => (
                                <td key={cIdx} className="py-2.5 px-3 align-top text-slate-700">
                                  {renderInline(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                }

                return (
                  <p key={index} className="text-slate-700 leading-7">
                    {renderInline(block.text)}
                  </p>
                );
              })}
            </div>
          )}
        </article>

        {/* Right TOC */}
        <aside className="lg:col-span-3 bg-white border border-slate-200 rounded-lg p-5 lg:sticky lg:top-20">
          <div className="text-xs font-semibold text-slate-900 pb-3 border-b border-slate-100">
            章节目录
          </div>
          <nav aria-label="文档目录" className="mt-3 space-y-1.5">
            {toc.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleScrollToSection(item.id)}
                className={`block w-full text-left text-xs transition-colors cursor-pointer py-1 ${
                  item.level === 3
                    ? 'pl-3 text-slate-500 hover:text-teal-700'
                    : 'font-medium text-slate-700 hover:text-teal-700'
                }`}
              >
                {item.text}
              </button>
            ))}
          </nav>
        </aside>
      </div>
    </div>
  );
}
