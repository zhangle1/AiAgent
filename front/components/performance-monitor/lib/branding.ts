import { useSyncExternalStore } from "react";

let name = "";
let revision = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function usePlatformName() {
  return useSyncExternalStore(
    subscribe,
    () => name,
    () => "",
  );
}
export function setPlatformName(value: string) {
  revision++;
  name = value;
  listeners.forEach((listener) => listener());
}
export async function refreshBranding() {
  const request = ++revision;
  try {
    const res = await fetch("/api/v1/performance-monitor/branding", { cache: "no-store" });
    if (!res.ok) throw new Error();
    const result = await res.json();
    if (request === revision) setPlatformName(result.name);
  } catch {
    if (!name && request === revision) setPlatformName("观脉");
  }
}
export function exportName(file: string) {
  return name ? name + "-" + file : file;
}
