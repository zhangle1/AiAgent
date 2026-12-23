import { checkSession, performanceMonitorApi, type CompletedSql, type Host } from "@/lib/performance-monitor-api";
import { exportName } from "./branding";
export type Filter = {
  targetId: string;
  hostId: string;
  source: string;
  from: number;
  to: number;
  minSeconds: number;
};
type Source = { id: string; first: number; last: number };
export type Sources = {
  provider: string;
  hosts: Source[];
  logs: Source[];
  ai: boolean;
};
export type Entry = {
  sql?: string | null;
  raw?: string | null;
  at: number;
  source: string;
  message: string;
  level: string;
  durationMs?: number;
  fingerprint?: string;
  sid?: number;
  wait?: string;
  blocker?: number;
};
export type Execution = {
  original?: boolean;
  executions?: number | null;
  peakCpu?: number | null;
  peakMemoryMb?: number | null;
  sqlId?: string | null;
  fingerprint: string;
  first: number;
  last: number;
  sql: string;
  source: string;
  durationMs: number;
  samples: number;
  program: string;
  sid?: number;
  blocker?: number;
  wait: string;
  cpuMs?: number;
  logicalReads?: number;
  waitSeconds?: number;
};
export type SqlGroup = {
  cache?: (Omit<CompletedSql, "sql" | "executions"> & { peakMs: number }) | null;
  id: string;
  source: string;
  sql: string;
  original: boolean;
  executions: number | null;
  observed: number;
  samples: number;
  unidentified: number;
  maxSeconds: number | null;
  avgMs: number | null;
  peakCpu: number | null;
  peakMemoryMb: number | null;
  blocked: number;
  first: number;
  last: number;
  programs: string[];
};
export type Report = {
  brief: string;
  result: {
    filter: Filter;
    frames: number;
    failures: number;
    cacheFailures?: number;
    maxBlocked: number;
    hosts: Host[];
    logs: Entry[];
    slow: Execution[];
    groups: SqlGroup[];
    resources: {
      at: number;
      cpu: number | null;
      totalGb: number | null;
      availableGb: number | null;
      oracleGb: number | null;
      warning: string | null;
    }[];
  };
};
export function localTime(at: number) {
  const d = new Date(at * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
}
export function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = exportName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function fetchEvidence(f: Filter, format: "zip" | "csv" | "md", signal?: AbortSignal) {
  const response = await fetch(performanceMonitorApi + "/diagnostics/export?format=" + format, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(f),
    signal,
  });
  checkSession(response);
  if (!response.ok)
    throw new Error(
      await response.json().catch(() => "导出失败，请检查区间和权限"),
    );
  return response;
}

export async function evidenceMarkdown(f: Filter, signal: AbortSignal) {
  const response = await fetchEvidence(f, "md", signal);
  return { name: "SQL-排查报告-" + f.from + "-" + f.to + ".md", markdown: await response.text() };
}

export async function exportEvidence(f: Filter, format: "zip" | "csv" | "md") {
  const response = await fetchEvidence(f, format);
  save(
    await response.blob(),
    (format === "csv" ? "长SQL" : "诊断日志") +
      "-" +
      f.from +
      "-" +
      f.to +
      "." +
      format,
  );
}
export type Upload = {
  added: number;
  duplicates: number;
  source: string;
  first: number;
  last: number;
};
export async function upload(
  file: File,
  kind: string,
  source: string,
): Promise<Upload> {
  const res = await fetch(
    performanceMonitorApi + "/diagnostics/upload?" + new URLSearchParams({ source, kind }),
    {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream" },
    },
  );
  checkSession(res);
  if (!res.ok)
    throw new Error(
      await res.json().catch(() => "上传失败，请检查文件和访问权限"),
    );
  return res.json();
}
