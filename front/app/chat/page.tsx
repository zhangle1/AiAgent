"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { BotWorkspace } from "@/components/bots/BotWorkspace";
import { KnowledgeChatHome } from "@/components/chat/KnowledgeChatHome";
export default function ChatPage() {
  const room = useSearchParams().get("botRoom");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  if (!room) return <KnowledgeChatHome />;
  const key = "bot:" + room;
  return <BotWorkspace key={room} id={room} draft={drafts[key] ?? ""}
    setDraft={value => setDrafts(previous => ({ ...previous, [key]: value }))}/>;
}
