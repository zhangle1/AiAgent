import { useState, type ReactNode } from "react";
import { ListTodo, MessageSquare } from "lucide-react";

export function CanvasTaskConversation({ details, children }: { details: ReactNode; children: ReactNode }) {
  const [showDetails, setShowDetails] = useState(false);
  return <section aria-label="任务会话" className="flex h-full min-h-0 flex-col bg-white">
    <nav aria-label="任务内容" className="flex shrink-0 gap-3 border-b border-slate-200 px-3 pt-1 text-xs">
      <button type="button" aria-pressed={!showDetails} onClick={() => setShowDetails(false)} className="flex items-center gap-1 border-b-2 border-transparent px-1 py-2 text-slate-600 aria-pressed:border-blue-600 aria-pressed:text-blue-700"><MessageSquare size={14} />会话</button>
      <button type="button" aria-pressed={showDetails} onClick={() => setShowDetails(true)} className="flex items-center gap-1 border-b-2 border-transparent px-1 py-2 text-slate-600 aria-pressed:border-blue-600 aria-pressed:text-blue-700"><ListTodo size={14} />任务详情</button>
    </nav>
    <div className="relative min-h-0 flex-1">
      <div inert={showDetails} className="absolute inset-0 overflow-hidden">{children}</div>
      {showDetails && <div className="absolute inset-0 overflow-y-auto bg-slate-50">{details}</div>}
    </div>
  </section>;
}
