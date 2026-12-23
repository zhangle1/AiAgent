"use client";

import { LogOut, MessagesSquare } from "lucide-react";
import { useState } from "react";
import { logout } from "@/lib/auth-api";
import { TeamChat } from "./TeamChat";

export function CustomerChat({ account }: { account: string }) {
  const [error, setError] = useState(false);
  return <main className="flex h-dvh min-h-0 flex-col bg-white text-slate-800">
    <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 px-4 sm:px-6">
      <MessagesSquare className="text-blue-600" size={21}/>
      <h1 className="mr-auto shrink-0 font-semibold">团队聊天</h1>
      <span className="truncate text-sm text-slate-600">{account}</span>
      <button type="button" className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-slate-600 hover:bg-slate-100"
        onClick={() => void logout().then(() => location.replace("/login")).catch(() => setError(true))}>
        <LogOut size={16}/>退出登录
      </button>
    </header>
    {error && <p role="alert" className="px-4 py-2 text-sm text-red-600">退出失败，请重试。</p>}
    <TeamChat/>
  </main>;
}
