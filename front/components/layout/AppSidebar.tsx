"use client";

import Link from "next/link";
import { ReadingSidebar } from "@/components/reading/ReadingSidebar";
import { sessionBook } from "@/lib/reading";
import { Activity, BookOpen } from "lucide-react";
import { PerformanceMonitorMenu } from "@/components/performance-monitor/PerformanceMonitorMenu";
import { performanceMonitorPath } from "@/lib/performance-monitor-navigation";
import { PenTool } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Archive, Check, CheckSquare, ChevronDown, Code2, Edit3, Ellipsis, FolderGit2, GitBranch, LayoutDashboard, Library, ListTodo, LogOut, MessageSquare, MessageSquarePlus, Palette, PanelLeftClose, Pin, PinOff, Plus, Search, Settings, Share2, Wrench, X, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { getActiveChatSessions } from "@/lib/chat-api";
import { logout } from "@/lib/auth-api";
import type { AuthStatus } from "@/lib/auth-api";
import { getCodeProjects } from "@/lib/code-repository-api";
import type { CodeProject } from "@/lib/code-repository-types";
import { archiveSession, getChatSidebarPreference, listProjectSessionPreferences, listSessions, renameSession, updateChatSidebarPreference, updateProjectSessionPreference, updateSessionMetadata, type ChatSidebarPreference, type ProjectListSortMode, type ProjectSessionPreference, type ProjectSessionSortMode, type SessionSummary } from "@/lib/session-api";
import { SidebarSessionLink } from "./SidebarSessionLink";
import { BotSidebar } from "@/components/bots/BotSidebar";
import { SessionShareDialog } from "@/components/chat/SessionShareDialog";
import { CodexQuotaButton } from "@/components/layout/CodexQuotaButton";
import { EnterpriseIssuePicker } from "@/components/tasks/EnterpriseIssuePicker";
import { createProjectTaskChatHandoff } from "@/lib/project-task-api";
import { useChatStreams, type ChatStreamStatus } from "@/components/chat/ChatStreamProvider";

type NavItem = { href: string; label: string; icon: LucideIcon };
type SessionGroup = { key: string; label: string; project?: CodeProject; preference?: ProjectSessionPreference; sessions: SessionSummary[]; lastActivityAt?: number };
type ProjectMenuState = { groupKey: string; top: number; left: number };
type ProjectListMenuState = { top: number; left: number };
type SessionMenuState = { session: SessionSummary; top: number; left: number };

const mainItems: NavItem[] = [
  { href: "/chat", label: "聊天", icon: MessageSquare },
  { href: "/reading", label: "阅读", icon: BookOpen },
  { href: "/image-studio", label: "图像设计", icon: PenTool },
];

const workbenchItems: NavItem[] = [
  { href: "/knowledge", label: "知识中心", icon: Library },
  { href: "/task-center", label: "任务中心", icon: ListTodo },
  { href: "/change-atlas", label: "变化地图", icon: FolderGit2 },
  { href: "/prototype-studio", label: "原型设计", icon: Palette },
  { href: "/work-canvas", label: "工作画布", icon: LayoutDashboard },
  { href: "/repository-maintenance", label: "代码库养护", icon: Wrench },
  { href: "/tasks", label: "任务面板", icon: CheckSquare },
];

const toolItems: NavItem[] = [
  { href: "/settings/code-repositories", label: "代码库", icon: Code2 },
  { href: "/settings/git", label: "Git 管理", icon: GitBranch },
  { href: "/settings", label: "设置", icon: Settings },
];

function newChatPath(projectId?: number) {
  const params = new URLSearchParams({ new: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}` });
  if (projectId) params.set("project", String(projectId));
  return `/chat?${params.toString()}`;
}

export function AppSidebar({ compact = false, authStatus, resizeHandle }: { compact?: boolean; authStatus: AuthStatus | null; resizeHandle?: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useI18n();
  const { streams } = useChatStreams();
  const [runningSessions, setRunningSessions] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setRunningSessions([]);
    async function refresh() {
      let delay = 30000;
      try {
        const ids = await getActiveChatSessions(controller.signal);
        if (!controller.signal.aborted) setRunningSessions(ids);
        if (ids.length) delay = 5000;
      } catch { /* The local stream indicators remain available while offline. */ }
      if (!controller.signal.aborted) timer = setTimeout(refresh, delay);
    }
    timer = setTimeout(refresh, 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [authStatus?.username]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<CodeProject[]>([]);
  const [projectPreferences, setProjectPreferences] = useState<ProjectSessionPreference[]>([]);
  const [sidebarPreference, setSidebarPreference] = useState<ChatSidebarPreference>({ project_sort_mode: "recent" });
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const [projectListMenu, setProjectListMenu] = useState<ProjectListMenuState | null>(null);
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [shareTarget, setShareTarget] = useState<{ session: SessionSummary; anchor: HTMLElement | null } | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [issuePickerOpen, setIssuePickerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState("");
  const projectMenuAnchorRef = useRef<HTMLElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const projectListMenuAnchorRef = useRef<HTMLElement | null>(null);
  const projectListMenuRef = useRef<HTMLDivElement | null>(null);
  const sessionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let loadingSessions = false;
    let refreshAgain = false;
    let timer: number | undefined;
    const refreshSessions = () => {
      if (loadingSessions) {
        refreshAgain = true;
        return;
      }
      loadingSessions = true;
      void listSessions(controller.signal, pathname === "/reading")
        .then(next => { if (!controller.signal.aborted) setSessions(next); })
        .catch(() => { /* Keep the current sidebar through a transient refresh failure. */ })
        .finally(() => {
          loadingSessions = false;
          if (!refreshAgain || controller.signal.aborted) return;
          refreshAgain = false;
          refreshSessions();
        });
    };
    const scheduleSessionsRefresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refreshSessions, 200);
    };
    const loadWorkspace = () => {
      refreshSessions();
      void getCodeProjects().then(next => { if (!controller.signal.aborted) setProjects(next); }).catch(() => {});
      void listProjectSessionPreferences().then(next => { if (!controller.signal.aborted) setProjectPreferences(next); }).catch(() => {});
      void getChatSidebarPreference().then(next => { if (!controller.signal.aborted) setSidebarPreference(next); }).catch(() => {});
    };
    loadWorkspace();
    window.addEventListener("aiagent:sessions-updated", loadWorkspace);
    window.addEventListener("aiagent:chat-session-messages-updated", scheduleSessionsRefresh);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("aiagent:sessions-updated", loadWorkspace);
      window.removeEventListener("aiagent:chat-session-messages-updated", scheduleSessionsRefresh);
    };
  }, [pathname]);

  useEffect(() => {
    if (!projectMenu && !projectListMenu && !sessionMenu) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      const target = event.target as Node;
      if (projectMenuAnchorRef.current?.contains(target) || projectMenuRef.current?.contains(target) || projectListMenuAnchorRef.current?.contains(target) || projectListMenuRef.current?.contains(target) || sessionMenuAnchorRef.current?.contains(target) || sessionMenuRef.current?.contains(target)) return;
      projectMenuAnchorRef.current = null;
      projectListMenuAnchorRef.current = null;
      sessionMenuAnchorRef.current = null;
      setProjectMenu(null);
      setProjectListMenu(null);
      setSessionMenu(null);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [projectMenu, projectListMenu, sessionMenu]);

  useEffect(() => {
    const toggleMobileDrawer = () => setMobileOpen((current) => !current);
    const closeMobileDrawer = () => setMobileOpen(false);
    window.addEventListener("aiagent:mobile-drawer-toggle", toggleMobileDrawer);
    window.addEventListener("aiagent:mobile-drawer-close", closeMobileDrawer);
    return () => {
      window.removeEventListener("aiagent:mobile-drawer-toggle", toggleMobileDrawer);
      window.removeEventListener("aiagent:mobile-drawer-close", closeMobileDrawer);
    };
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [mobileOpen]);

  useEffect(() => {
    const openWorkspaceSearch = (event: KeyboardEvent) => {
      if (!((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")) return;
      event.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", openWorkspaceSearch);
    return () => window.removeEventListener("keydown", openWorkspaceSearch);
  }, []);

  const groups = useMemo<SessionGroup[]>(() => {
    const query = projectSearch.trim().toLocaleLowerCase();
    const preferences = new Map(projectPreferences.map((item) => [item.project_id, item]));
    const projectGroups = projects.map((project) => {
      const preference = preferences.get(project.id);
      const projectSessions = sortSessions(sessions.filter((session) => !sessionBook(session.id) && session.project_id === project.id), preference?.sort_mode ?? "updated");
      return { key: `project-${project.id}`, label: project.display_name, project, preference, sessions: projectSessions, lastActivityAt: latestSessionTime(projectSessions) };
    }).filter((group) => group.sessions.length > 0 && !group.preference?.is_archived && group.label.toLocaleLowerCase().includes(projectSearch.trim().toLocaleLowerCase()));
    projectGroups.sort((left, right) => compareProjectGroups(left, right, sidebarPreference.project_sort_mode));
    const unassigned = sessions.filter((session) => !sessionBook(session.id) && !session.project_id);
    return unassigned.length && (!query || "未归属项目".includes(query)) ? [...projectGroups, { key: "unassigned", label: "未归属项目", sessions: sortSessions(unassigned, "updated") }] : projectGroups;
  }, [projectPreferences, projects, sessions, sidebarPreference.project_sort_mode, projectSearch]);
  const pinnedGroups = useMemo(() => groups.filter((group) => group.project && group.preference?.is_pinned), [groups]);
  const archivedProjects = useMemo(() => {
    const preferences = new Map(projectPreferences.map((item) => [item.project_id, item]));
    return projects.filter((project) => preferences.get(project.id)?.is_archived).sort((left, right) => left.display_name.localeCompare(right.display_name));
  }, [projectPreferences, projects]);
  const sessionActivity = useMemo(() => {
    const next: Record<string, ChatStreamStatus | "unread"> = {};
    runningSessions.forEach(id => { next[id] = "streaming"; });
    Object.values(streams).forEach((stream) => {
      if (stream.status === "streaming") next[stream.sessionId] = "streaming";
      else if (stream.unread && next[stream.sessionId] !== "streaming") next[stream.sessionId] = stream.status === "error" ? "error" : "unread";
    });
    return next;
  }, [streams, runningSessions]);
  const workbenchActive = workbenchItems.some((item) => isActive(pathname, item.href));
  const userDisplayName = authStatus?.alias?.trim() || authStatus?.username || "当前用户";
  const userSubtitle = `${authStatus?.username ? `@${authStatus.username} · ` : ""}${authStatus?.is_admin ? "管理员" : "普通用户"}`;
  const userInitial = userDisplayName.slice(0, 1).toLocaleUpperCase();

  const chatActive = isActive(pathname, "/chat");
  const performanceMonitorActive = isActive(pathname, performanceMonitorPath);
  const monitorAdmin = authStatus?.role === "admin" || Boolean(authStatus?.is_admin);
  const readingActive = pathname === "/reading";
  const panelTitle = readingActive ? "阅读会话" : performanceMonitorActive ? "性能监测" : chatActive ? t("app.name") : workbenchActive ? "研发工作台" : "工具与设置";
  const panelItems = workbenchActive ? workbenchItems : toolItems;

  function revealPanel() {
    if (compact) window.dispatchEvent(new Event("aiagent:sidebar-toggle"));
  }

  async function archiveSessionItem(session: SessionSummary) {
    try {
      await archiveSession(session.id);
      setSessions((items) => items.filter((item) => item.id !== session.id));
      if (searchParams.get("session") === session.id) router.replace(session.project_id ? `/chat?project=${session.project_id}` : "/chat");
    } catch (value) {
      window.alert(value instanceof Error ? value.message : "归档会话失败，请稍后重试。");
      window.dispatchEvent(new Event("aiagent:sessions-updated"));
    }
  }

  async function toggleSessionPin(session: SessionSummary) {
    const next = !session.is_pinned;
    setSessions((items) => items.map((item) => item.id === session.id ? { ...item, is_pinned: next } : item));
    try { await updateSessionMetadata(session.id, { is_pinned: next }); }
    catch { window.dispatchEvent(new Event("aiagent:sessions-updated")); }
  }

  async function toggleProjectPin(project: CodeProject, preference?: ProjectSessionPreference) {
    await updateProjectPreference(project, { is_pinned: !preference?.is_pinned });
  }

  async function toggleProjectArchive(project: CodeProject, preference?: ProjectSessionPreference) {
    await updateProjectPreference(project, { is_archived: !preference?.is_archived });
  }

  async function updateProjectPreference(project: CodeProject, change: { is_pinned?: boolean; is_archived?: boolean; sort_mode?: ProjectSessionSortMode }) {
    setProjectPreferences((items) => {
      const current = items.find((item) => item.project_id === project.id) ?? { project_id: project.id, is_pinned: false, is_archived: false, sort_mode: "updated" as ProjectSessionSortMode };
      return [...items.filter((item) => item.project_id !== project.id), { ...current, ...change }];
    });
    try { await updateProjectSessionPreference(project.id, change); }
    catch { window.dispatchEvent(new Event("aiagent:sessions-updated")); }
  }

  async function updateProjectListSortMode(projectSortMode: ProjectListSortMode) {
    setSidebarPreference({ project_sort_mode: projectSortMode });
    try { await updateChatSidebarPreference({ project_sort_mode: projectSortMode }); }
    catch { window.dispatchEvent(new Event("aiagent:sessions-updated")); }
  }

  function openProjectMenu(group: SessionGroup, anchor: HTMLElement) {
    if (!group.project) return;
    if (projectMenu?.groupKey === group.key) {
      projectMenuAnchorRef.current = null;
      setProjectMenu(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    projectMenuAnchorRef.current = anchor;
    projectListMenuAnchorRef.current = null;
    setSessionMenu(null);
    setProjectListMenu(null);
    setProjectMenu({ groupKey: group.key, top: rect.bottom + 4, left: Math.max(8, rect.right - 184) });
  }

  function openProjectListMenu(anchor: HTMLElement) {
    if (projectListMenu) {
      projectListMenuAnchorRef.current = null;
      setProjectListMenu(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    projectListMenuAnchorRef.current = anchor;
    projectMenuAnchorRef.current = null;
    setProjectMenu(null);
    setSessionMenu(null);
    setProjectListMenu({ top: rect.bottom + 4, left: Math.max(8, rect.right - 216) });
  }

  function openSessionMenu(session: SessionSummary, anchor: HTMLElement) {
    if (sessionMenu?.session.id === session.id) {
      sessionMenuAnchorRef.current = null;
      setSessionMenu(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    sessionMenuAnchorRef.current = anchor;
    setProjectMenu(null);
    setProjectListMenu(null);
    setSessionMenu({ session, top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 180)), left: Math.max(8, rect.right - 176) });
  }

  return <>
    {mobileOpen && <button type="button" aria-label="关闭工作台抽屉" onClick={() => setMobileOpen(false)} className="fixed inset-0 z-40 bg-slate-950/35 lg:hidden" />}
    <aside onClickCapture={(event) => { if ((event.target as HTMLElement).closest("a")) setMobileOpen(false); }} className={`fixed inset-y-0 left-0 z-50 flex w-[min(90vw,296px)] -translate-x-full border-r border-slate-200 bg-[#fbfcff] transition-transform duration-200 motion-reduce:transition-none ${mobileOpen ? "translate-x-0" : ""} lg:z-30 lg:translate-x-0 ${compact ? "lg:w-14" : "lg:w-[var(--workspace-sidebar-width)]"}`}>
      <div className="flex min-h-0 w-14 shrink-0 flex-col items-center border-r border-slate-200/80 bg-slate-100/70 px-2 py-3">
        <button type="button" onClick={() => window.dispatchEvent(new Event("aiagent:sidebar-toggle"))} className="mb-3 hidden h-10 w-10 place-items-center rounded-xl transition hover:bg-white lg:grid" aria-label={compact ? "展开侧边栏" : "收起侧边栏"} title={compact ? "展开侧边栏" : "收起侧边栏"}><img src="/kunbuddy-mark.png" alt="" className="h-7 w-7 object-contain"/></button>
        <button type="button" onClick={() => setMobileOpen(false)} className="mb-3 grid h-10 w-10 place-items-center rounded-xl text-slate-500 hover:bg-white lg:hidden" aria-label="关闭工作台抽屉"><X size={18}/></button>
        <nav aria-label="工作台导航" className="workspace-scroll min-h-0 w-full flex-1 space-y-2 overflow-y-auto">
          {mainItems.map((item) => <div key={item.href} onClick={revealPanel}><SidebarLink item={item} active={isActive(pathname, item.href)} compact/></div>)}
          <div onClick={revealPanel}><SidebarLink item={{ href: performanceMonitorPath, label: "性能监测", icon: Activity }} active={performanceMonitorActive} compact/></div>
          <div onClick={revealPanel}><SidebarLink item={{ href: workbenchActive ? pathname : "/work-canvas", label: "研发工作台", icon: LayoutDashboard }} active={workbenchActive} compact/></div>
          <button type="button" onClick={() => setSearchOpen(true)} className="grid h-10 w-full place-items-center rounded-xl text-slate-600 transition hover:bg-white hover:text-slate-950" title="搜索项目和会话（Ctrl / ⌘ + K）" aria-label="搜索项目和会话" aria-keyshortcuts="Control+k Meta+k"><Search size={17}/></button>
          <button type="button" onClick={() => { revealPanel(); router.push(newChatPath()); setMobileOpen(false); }} className="grid h-10 w-full place-items-center rounded-xl text-slate-600 transition hover:bg-white hover:text-slate-950" title="新建会话" aria-label="新建会话"><Plus size={18}/></button>
        </nav>
        {chatActive && compact && <button type="button" onClick={() => setIssuePickerOpen(true)} className="grid h-10 w-full place-items-center rounded-xl text-blue-700 transition hover:bg-blue-50" title="处理码云任务" aria-label="处理码云任务"><CheckSquare size={17}/></button>}
        <div className="mt-3 w-full shrink-0 space-y-1 border-t border-slate-200 pt-2">
          <CodexQuotaButton />
          <SidebarLink item={{ href: "/feedback", label: "反馈", icon: MessageSquarePlus }} active={isActive(pathname, "/feedback")} compact />
          <button type="button" onClick={() => setToolsOpen(true)} className="grid h-10 w-full place-items-center rounded-xl text-slate-600 transition hover:bg-white" title="工具与设置" aria-label="工具与设置"><Settings size={17}/></button>
          <div className="grid h-10 w-full place-items-center" tabIndex={0} title={`${userDisplayName}（${userSubtitle}）`} aria-label={`当前登录用户：${userDisplayName}，${userSubtitle}`}><span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-100 text-xs font-semibold text-blue-700">{userInitial}</span></div>
          <button type="button" onClick={() => void logout().finally(() => window.location.assign("/login"))} className="grid h-9 w-full place-items-center rounded-xl text-slate-500 transition hover:bg-red-50 hover:text-red-600" title="退出登录" aria-label="退出登录"><LogOut size={16}/></button>
        </div>
      </div>
      <div id="workspace-sidebar-panel" className={`min-h-0 min-w-0 flex-1 flex-col ${compact ? "flex lg:hidden" : "flex"}`}>
        <header className="flex h-14 shrink-0 items-center gap-2 px-3">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{panelTitle}</h2>
          {!performanceMonitorActive && <button type="button" onClick={() => setSearchOpen(true)} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100" title="搜索项目和会话（Ctrl / ⌘ + K）" aria-label="搜索项目和会话"><Search size={16}/></button>}
          <button type="button" onClick={() => window.dispatchEvent(new Event("aiagent:sidebar-toggle"))} className="hidden h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 lg:grid" title="收起侧边栏" aria-label="收起侧边栏"><PanelLeftClose size={16}/></button>
        </header>
        {readingActive ? <ReadingSidebar sessions={sessions} /> : performanceMonitorActive ? <PerformanceMonitorMenu admin={monitorAdmin} /> : chatActive ? <section aria-label="会话记录" className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          <button type="button" onClick={() => { router.push(newChatPath()); setMobileOpen(false); }} className="mx-1 flex h-9 shrink-0 items-center gap-2 rounded-lg px-2 text-sm font-medium text-slate-700 transition hover:bg-blue-50 hover:text-blue-700"><Edit3 size={15}/>新聊天</button>
          <button type="button" onClick={() => setIssuePickerOpen(true)} className="mx-1 flex h-9 shrink-0 items-center gap-2 rounded-lg px-2 text-sm font-medium text-blue-700 transition hover:bg-blue-50"><CheckSquare size={15}/>处理码云任务</button>
      <div className="workspace-scroll mt-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        <BotSidebar projects={projects} onNavigate={() => setMobileOpen(false)} />
        <label className="relative mx-1 block">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={projectSearch} onChange={(event) => setProjectSearch(event.target.value)} placeholder="搜索项目" aria-label="搜索项目" className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2 text-xs text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-blue-300 focus:ring-2 focus:ring-blue-100" />
        </label>
        {pinnedGroups.length > 0 && <PinnedProjectList groups={pinnedGroups} activeSessionId={searchParams.get("session")} sessionActivity={sessionActivity} onUnpin={(group) => group.project && void toggleProjectPin(group.project, group.preference)}/>}
        <div><div className="flex items-center justify-between px-2 pb-1"><p className="text-[10px] font-semibold tracking-[.12em] text-slate-400">项目</p><button type="button" onClick={(event) => openProjectListMenu(event.currentTarget)} className={`grid h-6 w-6 place-items-center rounded-md transition ${projectListMenu ? "bg-slate-100 text-slate-700" : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"}`} aria-label="项目栏菜单" aria-expanded={Boolean(projectListMenu)} title="项目排序与归档"><Ellipsis size={14}/></button></div>{groups.map((group) => <SessionGroupList key={group.key} group={group} isCollapsed={Boolean(collapsedGroups[group.key])} activeSessionId={searchParams.get("session")} sessionActivity={sessionActivity} projectMenuOpen={projectMenu?.groupKey === group.key} sessionMenuId={sessionMenu?.session.id ?? null} onToggleCollapsed={() => setCollapsedGroups((items) => ({ ...items, [group.key]: !items[group.key] }))} onNewSession={(project) => router.push(newChatPath(project.id))} onOpenProjectMenu={(anchor) => openProjectMenu(group, anchor)} onOpenSessionMenu={openSessionMenu}/>)}</div>
         {groups.length === 0 && <p className="px-2 py-4 text-xs leading-5 text-slate-400">{projectSearch.trim() ? "没有符合条件的项目" : "暂无历史会话"}</p>}
      </div>
          <PerformanceMonitorMenu admin={monitorAdmin} />
        </section> : <nav aria-label={panelTitle} className="workspace-scroll min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
          {panelItems.map((item) => <SidebarLink key={item.href} item={item} active={workbenchActive ? isActive(pathname, item.href) : isToolActive(pathname, item.href)} compact={false}/>)}
        </nav>}
      </div>
    {issuePickerOpen && createPortal(<EnterpriseIssuePicker projects={projects} initialProjectId={Number(searchParams.get("project")) || sessions.find((session) => session.id === searchParams.get("session"))?.project_id} onClose={() => setIssuePickerOpen(false)} onLinked={() => {}} onProcess={async (task) => {
      const handoff = await createProjectTaskChatHandoff(task.id);
      sessionStorage.setItem("aiagent:process-task-handoff", handoff.handoff_id);
      setIssuePickerOpen(false); setMobileOpen(false);
      router.push(`/chat?${new URLSearchParams({ template_handoff: handoff.handoff_id, new: handoff.handoff_id, project: String(task.project_id) })}`);
    }}/>, document.body)}
    {toolsOpen && <ToolDialog pathname={pathname} onClose={() => setToolsOpen(false)}/>}
    {searchOpen && (
      <WorkspaceSearchDialog projects={projects} sessions={sessions} onClose={() => setSearchOpen(false)} onSelectProject={(project) => { setSearchOpen(false); setMobileOpen(false); router.push(newChatPath(project.id)); }} onSelectSession={(session) => { setSearchOpen(false); setMobileOpen(false); router.push(`${sessionBook(session.id) ? "/reading" : "/chat"}?session=${encodeURIComponent(session.id)}`); }}/>
    )}
    {projectMenu && (() => {
      const group = groups.find((item) => item.key === projectMenu.groupKey);
      return group?.project ? <ProjectMenu position={projectMenu} menuRef={projectMenuRef} project={group.project} preference={group.preference} onClose={() => { projectMenuAnchorRef.current = null; setProjectMenu(null); }} onTogglePin={() => void toggleProjectPin(group.project!, group.preference)} onToggleArchive={() => void toggleProjectArchive(group.project!, group.preference)} onSortMode={(sortMode) => void updateProjectPreference(group.project!, { sort_mode: sortMode })}/> : null;
    })()}
    {projectListMenu && <ProjectListMenu position={projectListMenu} menuRef={projectListMenuRef} sortMode={sidebarPreference.project_sort_mode} archivedProjects={archivedProjects} onClose={() => { projectListMenuAnchorRef.current = null; setProjectListMenu(null); }} onSortMode={(sortMode) => void updateProjectListSortMode(sortMode)} onRestore={(project) => void updateProjectPreference(project, { is_archived: false })}/>}
    {sessionMenu && <SessionMenu position={sessionMenu} menuRef={sessionMenuRef} onClose={() => { sessionMenuAnchorRef.current = null; setSessionMenu(null); }} onTogglePin={() => void toggleSessionPin(sessionMenu.session)} onRename={() => { setRenameTarget(sessionMenu.session); setSessionMenu(null); }} onArchive={() => { void archiveSessionItem(sessionMenu.session); setSessionMenu(null); }}
      onShare={() => {
        setShareTarget({ session: sessionMenu.session, anchor: sessionMenuAnchorRef.current });
        setSessionMenu(null);
      }} />}
    {renameTarget && <RenameSessionDialog session={renameTarget} onClose={() => setRenameTarget(null)} onSave={async (title) => { await renameSession(renameTarget.id, title); setSessions((items) => items.map((item) => item.id === renameTarget.id ? { ...item, title } : item)); setRenameTarget(null); }} />}
    {shareTarget && <SessionShareDialog key={shareTarget.session.id} session={shareTarget.session} onClose={() => {
      const { anchor } = shareTarget;
      setShareTarget(null);
      sessionMenuAnchorRef.current = null;
      requestAnimationFrame(() => anchor?.focus());
    }} />}
      {resizeHandle}
    </aside>
  </>;
}

function WorkspaceSearchDialog({ projects, sessions, onClose, onSelectProject, onSelectSession }: { projects: CodeProject[]; sessions: SessionSummary[]; onClose: () => void; onSelectProject: (project: CodeProject) => void; onSelectSession: (session: SessionSummary) => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matchingProjects = useMemo(() => projects.filter((project) => matchesWorkspaceSearch(normalizedQuery, [project.display_name, project.name, project.description, project.root_path])).sort((left, right) => left.display_name.localeCompare(right.display_name)), [normalizedQuery, projects]);
  const matchingSessions = useMemo(() => sessions.filter((session) => matchesWorkspaceSearch(normalizedQuery, [session.title, session.project_name, session.last_message])).sort((left, right) => new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime()).slice(0, 10), [normalizedQuery, sessions]);

  useEffect(() => {
    inputRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return createPortal(<div className="fixed inset-0 z-[100] flex items-start justify-center bg-slate-950/35 p-3 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-[12vh]" role="dialog" aria-modal="true" aria-label="搜索项目和会话" onMouseDown={onClose}>
    <div className="flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
        <Search size={19} className="shrink-0 text-slate-400"/>
        <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索项目或会话" className="h-9 min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400" aria-label="搜索项目或会话"/>
        <kbd className="hidden rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[10px] text-slate-400 sm:inline">ESC</kbd>
        <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" aria-label="关闭搜索"><X size={17}/></button>
      </div>
      <div className="workspace-scroll min-h-0 flex-1 overflow-y-auto p-2 sm:max-h-[min(60dvh,560px)]">
        {!normalizedQuery && <p className="px-3 pb-2 pt-1 text-xs text-slate-400">输入关键词过滤项目和会话；点击项目会以该项目开启新会话。</p>}
        {matchingProjects.length > 0 && <section className="pb-2"><p className="px-3 py-1.5 text-[10px] font-semibold tracking-[.14em] text-slate-400">项目 · 点击开启新会话</p><div className="space-y-1">{matchingProjects.map((project) => <button key={project.id} type="button" onClick={() => onSelectProject(project)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-blue-50"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600"><FolderGit2 size={16}/></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-slate-800">{project.display_name}</span><span className="block truncate pt-0.5 text-xs text-slate-400">{project.description || project.root_path}</span></span><span className="shrink-0 text-xs text-blue-600">新建会话</span></button>)}</div></section>}
        {matchingSessions.length > 0 && <section><p className="px-3 py-1.5 text-[10px] font-semibold tracking-[.14em] text-slate-400">会话 · 点击进入会话</p><div className="space-y-1">{matchingSessions.map((session) => <button key={session.id} type="button" onClick={() => onSelectSession(session)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-slate-100"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500"><MessageSquare size={16}/></span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-slate-800">{session.title}</span><span className="block truncate pt-0.5 text-xs text-slate-400">{session.project_name || "未归属项目"}{session.last_message ? ` · ${session.last_message}` : ""}</span></span><span className="shrink-0 text-xs text-slate-400">进入</span></button>)}</div></section>}
        {normalizedQuery && matchingProjects.length === 0 && matchingSessions.length === 0 && <div className="px-3 py-10 text-center"><Search size={20} className="mx-auto text-slate-300"/><p className="mt-3 text-sm font-medium text-slate-600">没有匹配的项目或会话</p><p className="mt-1 text-xs text-slate-400">换个关键词再试试。</p></div>}
      </div>
      <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400"><span>项目 {matchingProjects.length} 个 · 会话 {matchingSessions.length} 个</span><span className="hidden sm:inline">Ctrl / ⌘ + K 随时唤起</span></div>
    </div>
  </div>, document.body);
}

function SidebarLink({ item, active, compact }: { item: NavItem; active: boolean; compact: boolean }) {
  const Icon = item.icon;
  return <Link href={item.href} aria-label={item.label} aria-current={active ? "page" : undefined} title={compact ? item.label : undefined} className={`flex h-10 items-center rounded-xl transition ${compact ? "justify-center" : "gap-3 px-3 text-sm"} ${active ? "bg-blue-600 text-white shadow-sm shadow-blue-200" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"}`}><Icon size={17}/>{!compact && <span className="truncate">{item.label}</span>}</Link>;
}

function PinnedProjectList({ groups, activeSessionId, sessionActivity, onUnpin }: { groups: SessionGroup[]; activeSessionId: string | null; sessionActivity: Record<string, ChatStreamStatus | "unread">; onUnpin: (group: SessionGroup) => void }) {
  return <section><p className="px-2 pb-1 text-[10px] font-semibold tracking-[.12em] text-amber-600">置顶项目</p><div className="space-y-1 rounded-xl border border-amber-100 bg-amber-50/50 p-1.5">{groups.map((group) => <div key={group.key}><div className="flex items-center gap-1.5 px-1.5 py-1 text-xs font-semibold text-slate-700"><Pin size={12} className="text-amber-600"/><span className="min-w-0 flex-1 truncate">{group.label}</span><button type="button" onClick={() => onUnpin(group)} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-amber-600 transition hover:bg-amber-100" aria-label={`取消置顶项目：${group.label}`} title="取消置顶项目"><PinOff size={13}/></button></div>{group.sessions.map((session) => <SidebarSessionLink key={session.id} session={session} projectName={group.label} active={activeSessionId === session.id} className={`ml-3 flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs ${activeSessionId === session.id ? "bg-white text-blue-700 shadow-sm" : "text-slate-600 hover:bg-white/80"}`}><MessageSquare size={11}/><span className="truncate">{session.title}</span><SessionActivityIndicator status={sessionActivity[session.id]} hidden={activeSessionId === session.id && sessionActivity[session.id] !== "streaming"}/></SidebarSessionLink>)}</div>)}</div></section>;
}

function SessionGroupList({ group, isCollapsed, activeSessionId, sessionActivity, projectMenuOpen, sessionMenuId, onToggleCollapsed, onNewSession, onOpenProjectMenu, onOpenSessionMenu }: { group: SessionGroup; isCollapsed: boolean; activeSessionId: string | null; sessionActivity: Record<string, ChatStreamStatus | "unread">; projectMenuOpen: boolean; sessionMenuId: string | null; onToggleCollapsed: () => void; onNewSession: (project: CodeProject) => void; onOpenProjectMenu: (anchor: HTMLElement) => void; onOpenSessionMenu: (session: SessionSummary, anchor: HTMLElement) => void }) {
  const projectPinned = Boolean(group.preference?.is_pinned);
  return <div className="py-1">
    <div className="flex h-8 items-center gap-1">
      <button type="button" onClick={onToggleCollapsed} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100"><ChevronDown size={14} className={`shrink-0 text-slate-400 transition ${isCollapsed ? "-rotate-90" : ""}`}/><FolderGit2 size={14} className={projectPinned ? "shrink-0 text-amber-500" : "shrink-0 text-blue-500"}/><span className="truncate">{group.label}</span><span className="ml-auto text-[10px] font-normal text-slate-400">{group.sessions.length}</span></button>
      {group.project && <button type="button" onClick={() => onNewSession(group.project!)} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-slate-400 transition hover:bg-blue-50 hover:text-blue-600" aria-label={`以项目“${group.label}”新建会话`} title="以当前项目新建会话"><Plus size={14}/></button>}
      {group.project && <button type="button" onClick={(event) => onOpenProjectMenu(event.currentTarget)} className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition ${projectMenuOpen ? "bg-slate-100 text-slate-700" : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"}`} aria-label="项目菜单" aria-expanded={projectMenuOpen}><Ellipsis size={14}/></button>}
    </div>
    {!isCollapsed && <div className="ml-2">{group.sessions.map((session) => <div key={session.id} className={`group flex items-center gap-0.5 rounded-lg py-0.5 ${activeSessionId === session.id ? "bg-blue-50" : "hover:bg-slate-100"}`}><SidebarSessionLink session={session} projectName={group.label} active={activeSessionId === session.id} className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs ${activeSessionId === session.id ? "text-blue-700" : "text-slate-600"}`}><MessageSquare size={12} className="shrink-0"/><span className="truncate">{session.title}</span><SessionActivityIndicator status={sessionActivity[session.id]} hidden={activeSessionId === session.id && sessionActivity[session.id] !== "streaming"}/></SidebarSessionLink><button type="button" onClick={(event) => onOpenSessionMenu(session, event.currentTarget)} className={`grid h-6 w-6 shrink-0 place-items-center rounded-md transition ${sessionMenuId === session.id ? "bg-white text-slate-700 shadow-sm" : "text-slate-300 hover:bg-white hover:text-slate-600"}`} aria-label={`会话菜单：${session.title}`} aria-expanded={sessionMenuId === session.id}><Ellipsis size={14}/></button></div>)}</div>}
  </div>;
}

function SessionActivityIndicator({ status, hidden }: { status?: ChatStreamStatus | "unread"; hidden: boolean }) {
  if (!status || hidden) return null;
  if (status === "streaming") return <span className="h-2 w-2 shrink-0 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" title="正在生成" aria-label="正在生成"/>;
  if (status === "error") return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" title="本会话生成失败" aria-label="本会话生成失败"/>;
  return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="本会话有新回复" aria-label="本会话有新回复"/>;
}

function SessionMenu({ position, menuRef, onClose, onTogglePin, onRename, onArchive, onShare }: {
  position: SessionMenuState; menuRef: { current: HTMLDivElement | null };
  onClose: () => void; onTogglePin: () => void; onRename: () => void; onArchive: () => void; onShare: () => void;
}) {
  const pinned = position.session.is_pinned;
  const item = "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50";
  return createPortal(
    <div ref={menuRef} style={{ top: position.top, left: position.left }} className="fixed z-[70] w-44 rounded-xl border border-slate-200 bg-white p-1.5 text-xs text-slate-700 shadow-xl">
      <p className="truncate px-2.5 py-1.5 text-[10px] font-semibold tracking-[.12em] text-slate-400" title={position.session.title}>会话操作</p>
      <button type="button" onClick={() => { onTogglePin(); onClose(); }} className={item}>{pinned ? <PinOff size={14} /> : <Pin size={14} />} {pinned ? "取消置顶" : "置顶"}</button>
      <button type="button" onClick={onRename} className={item}><Edit3 size={14} />重命名</button>
      <button type="button" onClick={onShare} className={item}><Share2 size={14} />分享</button>
      <div className="my-1 border-t border-slate-100" />
      <button type="button" onClick={onArchive} className={`${item} text-slate-600 hover:bg-amber-50 hover:text-amber-700`}><Archive size={14} />归档</button>
    </div>, document.body,
  );
}

function RenameSessionDialog({ session, onClose, onSave }: { session: SessionSummary; onClose: () => void; onSave: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState(session.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/35 p-4" role="dialog" aria-modal="true" aria-label="重命名会话"><form onSubmit={(event) => { event.preventDefault(); const next = title.trim(); if (!next) return setError("请输入会话名称。"); setSaving(true); setError(""); void onSave(next).catch((value) => setError(value instanceof Error ? value.message : "重命名失败，请稍后重试。")).finally(() => setSaving(false)); }} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><h2 className="text-base font-semibold text-slate-900">重命名会话</h2><p className="mt-1 text-xs leading-5 text-slate-500">名称会立即显示在左侧会话记录中。</p></div><button type="button" onClick={onClose} disabled={saving} className="grid h-7 w-7 place-items-center rounded-md text-slate-400 hover:bg-slate-100" aria-label="关闭"><X size={16}/></button></div><input autoFocus maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-4 h-10 w-full rounded-lg border border-slate-200 px-3 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-50"/><p className="mt-1.5 text-right text-[11px] text-slate-400">{title.length}/160</p>{error && <p className="mt-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}<div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" onClick={onClose} disabled={saving} className="secondary-button">取消</button><button disabled={saving} className="primary-button">{saving ? "保存中…" : "保存"}</button></div></form></div>;
}

function ProjectMenu({ position, menuRef, project, preference, onClose, onTogglePin, onToggleArchive, onSortMode }: { position: ProjectMenuState; menuRef: { current: HTMLDivElement | null }; project: CodeProject; preference?: ProjectSessionPreference; onClose: () => void; onTogglePin: () => void; onToggleArchive: () => void; onSortMode: (mode: ProjectSessionSortMode) => void }) {
  const mode = preference?.sort_mode ?? "updated";
  return createPortal(<div ref={menuRef} style={{ top: position.top, left: position.left }} className="fixed z-[70] w-48 rounded-xl border border-slate-200 bg-white p-1.5 text-xs text-slate-700 shadow-xl"><p className="truncate px-2.5 py-1.5 text-[10px] font-semibold tracking-[.12em] text-slate-400" title={project.display_name}>整理 · {project.display_name}</p><button type="button" onClick={() => { onTogglePin(); onClose(); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50">{preference?.is_pinned ? <PinOff size={14}/> : <Pin size={14}/>} {preference?.is_pinned ? "取消置顶项目" : "置顶项目"}</button><button type="button" onClick={() => { onToggleArchive(); onClose(); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-slate-600 hover:bg-amber-50 hover:text-amber-700"><Archive size={14}/>归档项目</button><div className="my-1 border-t border-slate-100"/><p className="px-2.5 py-1.5 text-[10px] font-semibold tracking-[.12em] text-slate-400">会话排序</p>{([['priority', '优先级'], ['updated', '最近更新'], ['manual', '手动排序']] as const).map(([sortMode, label]) => <button key={sortMode} type="button" onClick={() => { onSortMode(sortMode); onClose(); }} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left ${mode === sortMode ? "bg-blue-50 text-blue-700" : "hover:bg-slate-50"}`}>{mode === sortMode ? <Check size={14}/> : <span className="w-3.5"/>}{label}</button>)}</div>, document.body);
}

function ProjectListMenu({ position, menuRef, sortMode, archivedProjects, onClose, onSortMode, onRestore }: { position: ProjectListMenuState; menuRef: { current: HTMLDivElement | null }; sortMode: ProjectListSortMode; archivedProjects: CodeProject[]; onClose: () => void; onSortMode: (mode: ProjectListSortMode) => void; onRestore: (project: CodeProject) => void }) {
  return createPortal(<div ref={menuRef} style={{ top: position.top, left: position.left }} className="fixed z-[70] w-56 rounded-xl border border-slate-200 bg-white p-1.5 text-xs text-slate-700 shadow-xl"><p className="px-2.5 py-1.5 text-[10px] font-semibold tracking-[.12em] text-slate-400">项目栏排序</p>{([['recent', '最近会话优先'], ['name', '按项目名称']] as const).map(([mode, label]) => <button key={mode} type="button" onClick={() => { onSortMode(mode); onClose(); }} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left ${sortMode === mode ? "bg-blue-50 text-blue-700" : "hover:bg-slate-50"}`}>{sortMode === mode ? <Check size={14}/> : <span className="w-3.5"/>}{label}</button>)}<div className="my-1 border-t border-slate-100"/><div className="flex items-center justify-between px-2.5 py-1.5"><span className="text-[10px] font-semibold tracking-[.12em] text-slate-400">已归档项目</span><span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{archivedProjects.length}</span></div>{archivedProjects.length ? <div className="max-h-36 overflow-y-auto px-0.5">{archivedProjects.map((project) => <button key={project.id} type="button" onClick={() => onRestore(project)} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-amber-50 hover:text-amber-700"><Archive size={13}/><span className="min-w-0 flex-1 truncate">{project.display_name}</span><span className="text-[10px]">恢复</span></button>)}</div> : <p className="px-2.5 py-2 text-[11px] leading-5 text-slate-400">暂无已归档项目。</p>}</div>, document.body);
}

function ToolDialog({ pathname, onClose }: { pathname: string; onClose: () => void }) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return createPortal(<div className="fixed inset-0 z-[80] bg-slate-950/30" onMouseDown={onClose}><div role="dialog" aria-modal="true" aria-label="工具与设置" className="absolute bottom-4 left-2 w-72 max-w-[calc(100vw-1rem)] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl sm:left-16" onClick={(event) => { if ((event.target as HTMLElement).closest("a")) { onClose(); window.dispatchEvent(new Event("aiagent:mobile-drawer-close")); } }} onMouseDown={(event) => event.stopPropagation()}><div className="flex items-center justify-between px-2 pb-2"><span className="text-sm font-semibold text-slate-900">工具与设置</span><button type="button" onClick={onClose} className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100" aria-label="关闭"><X size={15}/></button></div><div className="space-y-1">{toolItems.map((item) => <SidebarLink key={item.href} item={item} active={isToolActive(pathname, item.href)} compact={false}/>)}</div></div></div>, document.body);
}

function isActive(pathname: string, href: string) {
  return href === "/chat" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

function isToolActive(pathname: string, href: string) {
  if (href !== "/settings") return pathname === href || pathname.startsWith(`${href}/`);
  const dedicatedToolActive = toolItems.some((item) => item.href !== "/settings" && (pathname === item.href || pathname.startsWith(`${item.href}/`)));
  return !dedicatedToolActive && (pathname === "/settings" || pathname.startsWith("/settings/"));
}

function sortSessions(sessions: SessionSummary[], mode: ProjectSessionSortMode) {
  return sessions.slice().sort((left, right) => {
    const pinned = Number(right.is_pinned) - Number(left.is_pinned);
    if (pinned) return pinned;
    if (mode === "priority") return priorityWeight(right.priority) - priorityWeight(left.priority) || compareUpdated(right, left);
    if (mode === "manual") return right.sort_order - left.sort_order || compareUpdated(right, left);
    return compareUpdated(right, left);
  });
}

function compareUpdated(left: SessionSummary, right: SessionSummary) {
  return new Date(left.updated_at ?? 0).getTime() - new Date(right.updated_at ?? 0).getTime();
}

function latestSessionTime(sessions: SessionSummary[]) {
  return sessions.reduce((latest, session) => {
    const timestamp = new Date(session.updated_at ?? 0).getTime();
    return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
  }, 0);
}

function compareProjectGroups(left: SessionGroup, right: SessionGroup, mode: ProjectListSortMode) {
  const pinned = Number(Boolean(right.preference?.is_pinned)) - Number(Boolean(left.preference?.is_pinned));
  if (pinned) return pinned;
  if (mode === "name") return left.label.localeCompare(right.label);
  return (right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0) || left.label.localeCompare(right.label);
}

function priorityWeight(priority: SessionSummary["priority"]) {
  return priority === "high" ? 3 : priority === "normal" ? 2 : 1;
}

function matchesWorkspaceSearch(query: string, values: Array<string | null | undefined>) {
  if (!query) return true;
  return values.some((value) => value?.toLocaleLowerCase().includes(query));
}
