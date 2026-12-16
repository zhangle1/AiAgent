const designs: Record<string, [string, string]> = {
  "investigate-v1": ["🦊", "bg-orange-100"],
  "review-v1": ["🐱", "bg-sky-100"],
  "tasks-v1": ["🐼", "bg-emerald-100"],
  "blank-v1": ["🐳", "bg-indigo-100"],
  "bug-v1": ["🐧", "bg-sky-100"],
  "developer-v1": ["🐕", "bg-orange-100"],
  "workspace-v1": ["🦀", "bg-orange-100"],
  "safety-v1": ["🦔", "bg-teal-100"],
  "deploy-v1": ["🦒", "bg-emerald-100"],
  "pr-v1": ["🦉", "bg-teal-100"],
  "dependency-v1": ["🐙", "bg-pink-100"],
  "testing-v1": ["🐹", "bg-amber-100"],
  "manufacturing-v1": ["🐯", "bg-orange-100"],
  "acceptance-v1": ["🐰", "bg-pink-100"],
  "reconcile-v1": ["🐿️", "bg-yellow-100"],
  "release-v1": ["🐣", "bg-sky-100"],
  "notes-v1": ["🐻", "bg-orange-100"],
  "ci-v1": ["🐡", "bg-teal-100"],
  "gitee-v1": ["🦝", "bg-stone-200"],
  "support-v1": ["🐨", "bg-violet-100"],
  "ticket-v1": ["🐝", "bg-amber-100"],
  "plan-v1": ["🦜", "bg-emerald-100"],
  "docs-v1": ["🐢", "bg-lime-100"],
  "architecture-v1": ["🦫", "bg-yellow-100"],
  "handoff-v1": ["🐬", "bg-blue-100"],
  "incident-v1": ["🐶", "bg-amber-100"],
  "startup-v1": ["🦦", "bg-blue-100"],
  "standup-v1": ["🐥", "bg-yellow-100"],
  "weekly-v1": ["🐻‍❄️", "bg-sky-100"],
};

export function BotAvatar({ template, members = [] }: { template: string; members?: string[] }) {
  const [face, color] = designs[template] || designs["blank-v1"];
  if (template === "group" && (members.length < 2 || !designs[members[0]]))
    return <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-100 text-sm font-semibold text-blue-700">群</span>;
  if (template === "group") return <span aria-hidden className="relative block h-9 w-9 shrink-0">
    {members.slice(0, 2).map((id, i) => <span key={i} className={"absolute grid h-6 w-6 place-items-center rounded-lg text-sm ring-1 ring-white " + (i ? "bottom-0 right-0 " : "left-0 top-0 ") + designs[id]?.[1]}>{designs[id]?.[0]}</span>)}
  </span>;
  return <span aria-hidden className={"grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[23px] " + color}>{face}</span>;
}
