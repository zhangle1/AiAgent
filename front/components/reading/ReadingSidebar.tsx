"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Library, MessageSquarePlus } from "lucide-react";
import { sessionBook } from "@/lib/reading";
import type { SessionSummary } from "@/lib/session-api";

export function ReadingSidebar({ sessions }: { sessions: SessionSummary[] }) {
  const query = useSearchParams();
  const active = query.get("session");
  const book = sessionBook(active) || query.get("book");
  const reading = sessions.filter(item => sessionBook(item.id)).sort((a,b) => b.updated_at.localeCompare(a.updated_at));
  return <section aria-label="阅读会话" className="workspace-scroll min-h-0 flex-1 overflow-auto px-3 text-sm text-slate-700">
    <Link className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-slate-100" href="/reading"><Library size={16}/>我的书架</Link>
    {book && <Link className="flex items-center gap-2 rounded-lg px-2 py-2 text-blue-700 hover:bg-blue-50" href={"/reading?book=" + book + "&new=1"}><MessageSquarePlus size={16}/>新建本书会话</Link>}
    {[true, false].map(current => {
      const rows = reading.filter(item => (sessionBook(item.id) === book) === current);
      if (!current && !rows.length || current && !book) return null;
      return <div key={String(current)} className="mt-5">
        <h3 className="mb-2 px-2 text-xs text-slate-500">{current ? "这本书" : "近期阅读会话"}</h3>
        {!rows.length && <p className="px-2 text-xs leading-5 text-slate-400">发送第一条消息后，会话会保留在这里。</p>}
        {rows.map(item => <Link key={item.id} href={"/reading?session=" + item.id} aria-current={active === item.id ? "page" : undefined}
          className="mb-1 block rounded-lg px-2 py-2 hover:bg-slate-100 aria-[current=page]:bg-blue-50 aria-[current=page]:text-blue-700">
          <span className="block truncate">{item.title}</span>
          <span className="mt-1 block truncate text-[11px] text-slate-500">{item.project_name || "未关联项目"} · {item.updated_at.slice(0,10)}</span>
        </Link>)}
      </div>;
    })}
    {!book && !reading.length && <p className="px-2 py-6 text-xs text-slate-500">打开书籍后，在这里切换阅读会话。</p>}
  </section>;
}
