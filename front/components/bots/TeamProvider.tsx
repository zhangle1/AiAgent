"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { bots } from "@/lib/bot-api";
import type { BotDirectory, BotRoom, TeamEvent } from "@/lib/bot-types";

const empty: BotDirectory = { contacts: [], projects: [], rooms: [] };
const TeamContext = createContext({
  open: false, customer: false, setOpen: (_open: boolean) => {},
  directory: empty, connected: false, loaded: false, error: "",
  refresh: () => {}, upsert: (_room: BotRoom) => {}, markRead: (_room: BotRoom) => {},
});
export const useTeam = () => useContext(TeamContext);
export const teamFrame = "aiagent:team-frame";

// Presence belongs to the authenticated workspace, including tabs with no chat UI.
const sections: Record<string, string> = {
  chat: "chat", team: "team", settings: "settings", knowledge: "knowledge", tasks: "tasks",
  "task-center": "tasks", "repository-maintenance": "repository", "work-canvas": "canvas",
  "prototype-studio": "prototype", deliveries: "deliveries", "prompt-templates": "templates",
  feedback: "feedback", "change-atlas": "changes",
};

function useTeamHeartbeat(open: boolean, customer: boolean) {
  const pathname = usePathname();
  const section = customer ? undefined : open ? "team" : sections[pathname.split("/")[1]];
  const lastAction = useRef(0);
  useEffect(() => {
    const interval = 30_000;
    if (!lastAction.current) lastAction.current = Date.now();
    let request: AbortController | undefined;
    const beat = () => {
      request?.abort();
      request = new AbortController();
      const idleSeconds = Math.max(0, Math.floor((Date.now() - lastAction.current) / 1000));
      void bots.heartbeat(idleSeconds, request.signal, section).catch(() => { /* Retry on the next tick or reconnect. */ });
    };
    const activity = () => {
      if (document.hidden) return;
      const now = Date.now();
      const resumed = now - lastAction.current >= interval;
      lastAction.current = now;
      if (resumed) beat();
    };
    const inputs = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "input", "focus"] as const;
    for (const input of inputs) window.addEventListener(input, activity, { passive: true });
    document.addEventListener("visibilitychange", activity);
    window.addEventListener("online", beat);
    window.addEventListener("pageshow", beat);
    beat();
    const timer = window.setInterval(beat, interval);
    return () => {
      window.clearInterval(timer);
      request?.abort();
      for (const input of inputs) window.removeEventListener(input, activity);
      document.removeEventListener("visibilitychange", activity);
      window.removeEventListener("online", beat);
      window.removeEventListener("pageshow", beat);
    };
  }, [section]);
}

// Exactly one subscription for the signed-in workspace, including when project chat is in the foreground.
export function TeamProvider({ children, customer = false }: { children: ReactNode; customer?: boolean }) {
  const [open, setOpen] = useState(customer);
  useTeamHeartbeat(open, customer);
  const [connected, setConnected] = useState(false);
  const [directory, setDirectory] = useState(empty);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(new Map<string, number>());
  const schedule = useRef<(delay?: number) => void>(() => {});
  const generation = useRef(0);
  const upsert = useCallback((room: BotRoom) => {
    generation.current++;
    setDirectory(d => {
      const old = d.rooms.find(r => r.id === room.id);
      if (old && old.version > room.version && old.revision >= room.revision) return d;
      return { ...d, rooms: [room, ...d.rooms.filter(r => r.id !== room.id)] };
    });
  }, []);
  const refresh = useCallback(() => schedule.current(0), []);
  const clearRead = useCallback((id: string, version: number) => {
    generation.current++;
    setDirectory(d => {
      if (!d.rooms.some(r => r.id === id && r.version === version && r.unread)) return d;
      return { ...d, rooms: d.rooms.map(r => r.id === id ? { ...r, unread: false } : r) };
    });
  }, []);
  const markRead = useCallback((room: BotRoom) => {
    if (!room.unread || !room.version || pending.current.get(room.id) === room.version) return;
    pending.current.set(room.id, room.version);
    void bots.read(room.id, room.version).then(result => {
      if (!result.ok) return refresh();
      clearRead(room.id, room.version);
    }).catch(refresh).finally(() => {
      if (pending.current.get(room.id) === room.version) pending.current.delete(room.id);
    });
  }, [refresh, clearRead]);

  useEffect(() => {
    let disposed = false, busy = false, again = false, full = true;
    let timer = 0;
    async function sync() {
      timer = 0;
      if (busy) { again = true; return; }
      busy = true;
      const version = generation.current;
      const contactsOnly = open && !full;
      full = false;
      try {
        if (contactsOnly) {
          const contacts = await bots.contacts();
          if (!disposed && Array.isArray(contacts)) setDirectory(d => ({ ...d, contacts }));
          return;
        }
        const value = open ? await bots.directory() : { ...empty, rooms: await bots.inbox() };
        if (disposed || !Array.isArray(value.rooms)) return;
        if (version !== generation.current) { again = true; full = true; return; }
        setDirectory(value);
        setLoaded(open);
        setError("");
      } catch (e) {
        if (!disposed) { full = true; setError((e as Error).message); timer = window.setTimeout(sync, 6000); }
      } finally {
        busy = false;
        if (!disposed && again) { again = false; schedule.current(160); }
      }
    }
    schedule.current = (delay = 150) => {
      if (!delay) full = true;
      if (!timer || !delay) {
        window.clearTimeout(timer);
        timer = window.setTimeout(sync, delay);
      }
    };
    setLoaded(false);
    if (open) refresh();
    return () => { disposed = true; window.clearTimeout(timer); schedule.current = () => {}; };
  }, [open, refresh]);

  const watching = useRef(open);
  watching.current = open;
  useEffect(() => {
    let source: EventSource;
    let retry = 0, fallback = 0, delay = 1500;
    function beginFallback() {
      if (fallback) return;
      refresh();
      fallback = window.setInterval(() => { if (!document.hidden) refresh(); }, 12000);
    }
    // Some proxies leave SSE pending without delivering either ready or an error.
    const initialTimeout = window.setTimeout(beginFallback, 12000);
    function connect() {
      source = bots.events();
      source.onmessage = event => {
        const message: TeamEvent = JSON.parse(event.data);
        if (message.kind === "ready") {
          window.clearTimeout(initialTimeout);
          window.clearInterval(fallback); fallback = 0; delay = 1500;
          setConnected(true);
          refresh();
        } else if (message.kind === "activity") {
          if (watching.current) schedule.current();
        } else if (message.kind === "read" && message.id && message.version) {
          clearRead(message.id, message.version);
        } else if (message.kind === "room") {
          if (customer) schedule.current();
          if (message.room) upsert(message.room);
          else {
            generation.current++;
            setDirectory(d => ({ ...d, rooms: d.rooms.filter(r => r.id !== message.id) }));
          }
        }
        window.dispatchEvent(new CustomEvent(teamFrame, { detail: message }));
      };
      source.onerror = () => {
        source.close();
        setConnected(false);
        beginFallback();
        retry = window.setTimeout(connect, delay);
        delay = Math.min(30000, delay * 2);
      };
    }
    connect();
    return () => {
      source.close();
      window.clearTimeout(initialTimeout);
      window.clearTimeout(retry);
      window.clearInterval(fallback);
    };
  }, [refresh, upsert, clearRead, customer]);

  return <TeamContext.Provider value={{ open, setOpen, directory, loaded, error, connected, refresh, upsert, markRead, customer }}>
    {children}
  </TeamContext.Provider>;
}
