import { Suspense } from "react";
import { PerformanceMonitor } from "@/components/performance-monitor/PerformanceMonitor";
import "@/components/performance-monitor/app/globals.css";
import "@/components/performance-monitor/app/diagnostics.css";

export const metadata = { title: "性能监测 · AiAgent" };

export default function Page() {
  return <Suspense fallback={<div className="p-6">正在加载性能监测…</div>}><PerformanceMonitor /></Suspense>;
}
