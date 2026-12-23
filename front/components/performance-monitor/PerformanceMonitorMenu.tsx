"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Activity, ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { monitorViewIndex, monitorViewPath, performanceMonitorPath, performanceMonitorViews } from "@/lib/performance-monitor-navigation";

const monitorGroups = [
  { label: "监测配置", views: [5, 8], admin: true },
  { label: "实时观测", views: [0, 1, 2, 3] },
  { label: "回放与诊断", views: [4, 7, 9, 6] },
];

export function PerformanceMonitorMenu({ admin }: { admin: boolean }) {
  const active = usePathname() === performanceMonitorPath;
  const search = useSearchParams();
  const current = monitorViewIndex(search.get("view"));
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const menu = (
    <nav id={id} aria-label="性能监测菜单" hidden={!active && !expanded}
      className={`workspace-scroll divide-y divide-slate-200/80 overflow-y-auto ${active ? "min-h-0 flex-1 px-2 pb-3" : "ml-4 max-h-[40dvh] border-l border-slate-200 pl-2 pt-1"}`}>
      {monitorGroups.filter(group => !group.admin || admin).map(group => (
        <section key={group.label} aria-label={group.label} className="space-y-0.5 py-2 first:pt-0">
          <h3 className="px-2 pb-1 pt-1 text-[11px] font-medium text-slate-500">{group.label}</h3>
          {group.views.map(index => {
            const item = performanceMonitorViews[index];
            const selected = active && current === index;
            return (
              <Link key={item.id} aria-current={selected ? "page" : undefined} href={monitorViewPath(item.id)}
                className={"flex min-h-8 items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition " +
                  (selected ? "bg-blue-50 font-medium text-blue-700" : "text-slate-600 hover:bg-slate-100")}>
                <item.icon size={14} />{item.label}
              </Link>
            );
          })}
        </section>
      ))}
    </nav>
  );
  if (active) return menu;

  return (
    <section className="mx-1 shrink-0 border-t border-slate-200 pt-2">
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}
        className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700">
        <Activity size={16} />性能监测<ChevronDown size={14} className={`ml-auto transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>
      {menu}
    </section>
  );
}
