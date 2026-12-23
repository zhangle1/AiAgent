import { CalendarDays, Database, GitFork, History, LayoutDashboard, Server, Settings2, Sparkles, Gauge, DatabaseZap } from "lucide-react";

export const performanceMonitorPath = "/performance-monitor";

export const performanceMonitorViews = [
  { id: "overview", label: "监测总览", icon: LayoutDashboard },
  { id: "sql", label: "实时 SQL", icon: Database },
  { id: "blocking", label: "阻塞链", icon: GitFork },
  { id: "hosts", label: "主机资源", icon: Server },
  { id: "replay", label: "历史回放", icon: History },
  { id: "instances", label: "实例管理", icon: Settings2, admin: true },
  { id: "diagnostics", label: "日志与 AI 诊断", icon: Sparkles },
  { id: "period", label: "时段分析", icon: CalendarDays },
  { id: "settings", label: "系统设置", icon: Gauge, admin: true },
  { id: "dba", label: "SQL Server 诊断", icon: DatabaseZap },
] as const;

type MonitorView = (typeof performanceMonitorViews)[number]["id"];

export function monitorViewIndex(view: string | null) {
  return Math.max(0, performanceMonitorViews.findIndex(item => item.id === view));
}

export function monitorViewPath(view: MonitorView) {
  return view === "overview" ? performanceMonitorPath : performanceMonitorPath + "?view=" + view;
}
