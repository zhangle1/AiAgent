export const chatSurface = {
  main: "flex h-full min-h-0 flex-col overflow-hidden bg-[radial-gradient(circle_at_50%_-20%,#eff6ff_0,transparent_38%),#f8fafc]",
  header: "relative z-[80] flex h-14 shrink-0 items-center justify-between border-b border-slate-200/80 bg-white/75 px-3 backdrop-blur-xl lg:h-16 lg:px-5",
  panel: "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-4 py-5 sm:px-7",
  column: "mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col",
  history: "workspace-scroll min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto pb-6 pl-10 pt-4",
  composer: "relative shrink-0 rounded-[24px] border border-slate-200 bg-white/95 px-2 py-2 shadow-[0_18px_46px_rgba(15,23,42,0.12)] backdrop-blur-xl transition focus-within:border-blue-300 focus-within:shadow-[0_20px_52px_rgba(37,99,235,0.15)] lg:mb-4 lg:rounded-2xl lg:px-4 lg:py-3",
  send: "inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-200 transition hover:bg-blue-700 disabled:bg-slate-300",
};

export function nearChatBottom(container: HTMLElement) {
  return container.scrollHeight - container.scrollTop - container.clientHeight < 96;
}

export function submitChatOnEnter(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.currentTarget.closest("form")?.requestSubmit();
}
