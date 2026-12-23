import type { BotContact } from "@/lib/bot-types";

const offline = { label: "离线", dot: "bg-slate-300", text: "text-slate-500" };
const idle = { label: "待机", dot: "bg-amber-400", text: "text-amber-700" };
const active = { label: "在线", dot: "bg-emerald-500", text: "text-emerald-700" };

export function contactPresence(contact: Pick<BotContact, "online" | "idle">) {
  return !contact.online ? offline : contact.idle ? idle : active;
}
