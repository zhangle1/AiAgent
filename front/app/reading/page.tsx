"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { KnowledgeChatHome } from "@/components/chat/KnowledgeChatHome";
import { Bookshelf } from "@/components/reading/Bookshelf";
import { getBook } from "@/lib/reading-api";
import { sessionBook } from "@/lib/reading";
import type { ReadingBook } from "@/lib/reading-types";

export default function ReadingPage() {
  const params = useSearchParams();
  const session = params.get("session");
  const id = session ? sessionBook(session) : params.get("book");
  if (!session && !id) return <Bookshelf />;
  if (!id || !/^[0-9a-f]{32}$/.test(id)) return <Link href="/reading">阅读链接无效，返回书架</Link>;
  return <OpenBook key={id} id={id} />;
}

function OpenBook({ id }: { id: string }) {
  const [book, setBook] = useState<ReadingBook>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    getBook(id, controller.signal).then(value => {
      if (!controller.signal.aborted) setBook(value);
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [id]);
  if (!book) return <div className="grid h-full place-content-center gap-4 text-center text-sm text-slate-500">
    {error || "正在打开书籍…"}<Link className="text-blue-600" href="/reading">返回书架</Link>
  </div>;
  return <KnowledgeChatHome readingBook={book} />;
}
