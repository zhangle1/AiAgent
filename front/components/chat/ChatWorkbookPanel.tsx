"use client";

import { useEffect, useMemo, useState } from "react";
import { DataGrid, type Column } from "react-data-grid";
import "react-data-grid/lib/styles.css";
import { ChevronLeft, ChevronRight, FileSpreadsheet, Loader2 } from "lucide-react";
import { getChatWorkbook, type ChatWorkbook, type WorkbookPage } from "@/lib/chat-api";

function columnName(index: number) {
  let text = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) text = String.fromCharCode(65 + (n - 1) % 26) + text;
  return text;
}

const first = { sheet: 0, row: 0, column: 0 };
const button = "rounded border border-slate-200 bg-white p-1 hover:bg-slate-50 disabled:opacity-35";

export default function ChatWorkbookPanel({ file }: { file: ChatWorkbook }) {
  const [position, setPosition] = useState(first);
  const [page, setPage] = useState<WorkbookPage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    getChatWorkbook(file, position, abort.signal)
      .then(data => { if (!abort.signal.aborted) setPage(data); })
      .catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "预览失败"); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [file, position]);

  const columns = useMemo<Column<string[]>[]>(() => {
    if (!page) return [];
    const width = Math.min(page.pageColumns, page.columnCount - page.column);
    return [
      { key: "row", name: "#", width: 68, frozen: true, cellClass: "bg-slate-50 text-slate-500 text-right",
        renderCell: ({ rowIdx }) => page.row + rowIdx + 1 },
      ...Array.from({ length: Math.max(0, width) }, (_, i): Column<string[]> => ({
        key: String(i), name: columnName(i + page.column), width: 138, resizable: true,
        renderCell: ({ row }) => <span title={row[i]}>{row[i]}</span>,
      })),
    ];
  }, [page]);

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white text-xs text-slate-700" aria-label="Excel 工作簿预览">
    <header className="flex shrink-0 items-center gap-2 border-b border-slate-200 p-3">
      <FileSpreadsheet size={18} className="shrink-0 text-emerald-600" />
      <strong className="min-w-0 flex-1 truncate" title={file.file_name}>{file.file_name}</strong>
      <span className="text-slate-500">只读</span>
    </header>
    {page && <div className="flex flex-wrap items-center justify-between gap-2 p-3">
      <select aria-label="工作表" className="max-w-[65%] rounded border border-slate-200 bg-white px-2 py-1.5 font-medium" value={position.sheet}
        onChange={e => setPosition({ ...first, sheet: Number(e.target.value) })}>
        {page.sheets.map((name, i) => <option key={i} value={i}>{name}</option>)}
      </select>
      {!loading && !error && <span>{page.rowCount.toLocaleString()} 行 × {page.columnCount} 列</span>}
    </div>}
    {loading ? <div role="status" className="flex items-center justify-center gap-2 p-8"><Loader2 className="animate-spin" size={16} />正在读取工作表…</div>
      : error ? <div role="alert" className="m-3 rounded-lg bg-amber-50 p-4 leading-6 text-amber-900">{error}
        <button type="button" className="ml-3 text-blue-700" onClick={() => setPosition({ ...position })}>重试</button></div>
      : page && (page.rows.length && page.columnCount ? <>
        <DataGrid aria-label="工作表数据" className="rdg-light text-xs [&_[role=gridcell]]:border-b [&_[role=gridcell]]:border-r [&_[role=gridcell]]:border-slate-200 [&_[role=columnheader]]:border-r [&_[role=columnheader]]:border-slate-200 [&_[role=columnheader]]:bg-slate-100" style={{flex: 1, minHeight: 0, height: "auto"}}
          columns={columns} rows={page.rows} rowHeight={31} headerRowHeight={32} />
        <footer className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slate-200 p-3 pr-14">
          <div className="flex items-center gap-2">
            <button type="button" aria-label="上一页" className={button} disabled={!page.row} onClick={() => setPosition({...position, row: page.row - page.pageRows})}><ChevronLeft size={14} /></button>
            {page.row + 1}–{page.row + page.rows.length} 行
            <button type="button" aria-label="下一页" className={button} disabled={page.row + page.pageRows >= page.rowCount} onClick={() => setPosition({...position, row: page.row + page.pageRows})}><ChevronRight size={14} /></button>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="上一组列" className={button} disabled={!page.column} onClick={() => setPosition({...position, column: page.column - page.pageColumns})}><ChevronLeft size={14} /></button>
            {columnName(page.column)}–{columnName(page.column + columns.length - 2)} 列
            <button type="button" aria-label="下一组列" className={button} disabled={page.column + page.pageColumns >= page.columnCount} onClick={() => setPosition({...position, column: page.column + page.pageColumns})}><ChevronRight size={14} /></button>
          </div>
          <div className="w-full text-[11px] text-slate-500">显示单元格值，公式使用已保存的结果。{page.clipped && "超长内容已截断。"}</div>
        </footer>
      </> : <p className="p-6 text-center text-slate-500">工作表为空</p>)}
  </section>;
}
