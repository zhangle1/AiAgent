"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Brush,
  Check,
  ChevronDown,
  Circle,
  Crop,
  Download,
  Eraser,
  FolderOpen,
  FolderTree,
  GitBranch,
  Hand,
  History,
  House,
  ImageIcon,
  Layers,
  MousePointer2,
  PanelLeft,
  PanelRight,
  PenTool,
  Pipette,
  Plus,
  Redo2,
  Save,
  ScanLine,
  Sparkles,
  Square,
  Type,
  Undo2,
  X,
  ZoomIn,
} from "lucide-react";
import { getAuthStatus } from "@/lib/auth-api";
import { getCodeProjects } from "@/lib/code-repository-api";
import type { CodeProject } from "@/lib/code-repository-types";
import { readDesign, tree, watchDesign } from "@/lib/image-studio-api";
import {
  blank,
  blocked,
  clamp,
  edited,
  folder,
  historyStep,
  join,
  layer,
  patchLayer,
  placed,
  safeName,
  safePath,
  sameRepo,
  sheet,
  short,
  suffix,
  uid,
  validate,
  type Artwork,
  type Binding,
  type Proposal,
  type Sheet,
  type Tool,
} from "./document";
import { downloadArt, loadFile, ready, release, render } from "./render";
import { persist, restore, type Workspace } from "./storage";
import { Stage } from "./Stage";
import { Inspector } from "./Inspector";
import { Files, type Panel } from "./Files";
import { Bind, Publish } from "./Repository";
import { GeneratePanel } from "./GeneratePanel";
import { DesignChat } from "./DesignChat";

const tools = [
  ["move", "移动与变换", "V", MousePointer2],
  ["crop", "裁切", "C", Crop],
  ["pick", "吸管", "I", Pipette],
  ["brush", "画笔", "B", Brush],
  ["erase", "橡皮擦", "E", Eraser],
  ["text", "文字", "T", Type],
  ["rect", "矩形", "U", Square],
  ["ellipse", "椭圆", "O", Circle],
  ["pan", "抓手", "H", Hand],
  ["zoom", "缩放", "Z", ZoomIn],
] as const;
const panels = [
  ["项目", FolderTree],
  ["素材", ImageIcon],
  ["变更", History],
  ["Git", GitBranch],
] as const;
const titles = {
  new: "新建设计文件",
  resize: "画布尺寸",
  bind: "选择设计位置",
  project: "新建设计工程",
  git: "Git 提交与推送",
  export: "导出到本地",
  help: "快捷键",
  folder: "新建文件夹",
};
type Modal = keyof typeof titles;
function fresh(): Workspace {
  const initial = sheet("未命名-1" + suffix, blank());
  initial.dirty = false;
  return { files: [initial], current: initial.id, folders: [], project: 0 };
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : "操作未完成");
export function ImageStudio() {
  const [state, setState] = useState<{ w: Workspace; projects: CodeProject[]; owner: string; write: (next: Workspace) => Promise<void> }>(),
    [error, setError] = useState("");
  useEffect(() => {
    let dead = false;
    void (async () => {
      const user = await getAuthStatus(),
        owner = user.user_id || user.username;
      if (!user.authenticated || !owner) throw Error("请登录后使用图像设计");
      const [projects, saved] = await Promise.all([getCodeProjects(), restore(owner)]);
      let w = saved || fresh();
      if (w.project && !projects.some((p) => p.id === w.project)) w = { ...w, project: 0, binding: undefined };
      const accessible = w.files.filter(
        (f) =>
          !f.binding ||
          projects.some((p) => p.id === f.binding!.project && p.repositories.some((r) => r.id === f.binding!.repo)),
      );
      if (
        w.pending &&
        !projects.some(
          (p) => p.id === w.pending!.binding.project && p.repositories.some((r) => r.id === w.pending!.binding.repo),
        )
      )
        w.pending = undefined;
      const initial = accessible.find((f) => f.id === w.current && !f.removed) || accessible.find((f) => !f.removed);
      if (initial) {
        w = {
          ...w,
          files: accessible.map((f) => (f === initial ? { ...f, closed: false } : f)),
          current: initial.id,
          binding: initial.binding,
          project: initial.binding?.project || w.project,
        };
        await ready(initial.art);
        for (const art of [...initial.undo, ...initial.redo]) await ready(art);
        if (initial.base) await ready(initial.base);
        if (initial.pendingDesign?.project === w.project) await ready(initial.pendingDesign.proposal.art);
      } else w = fresh();
      // Never erase a local draft just because this project's repository isn't listed this time.
      // Keep inaccessible files out of Studio and only merge them back on disk for the same owner.
      const hidden = saved?.files.filter(file => !accessible.includes(file)) ?? [];
      const write = (next: Workspace) => persist(owner,
        hidden.length ? { ...next, files: [...next.files, ...hidden] } : next);
      if (!dead) setState({ w, projects, owner, write });
    })().catch((e) => {
      if (!dead) setError(errorText(e));
    });
    return () => {
      dead = true;
    };
  }, []);
  return state ? (
    <Studio initial={state.w} projects={state.projects} owner={state.owner} write={state.write} />
  ) : (
    <main className="studio is-loading">
      {error || "正在打开图像工作台…"}
      {error && <Link href="/chat">返回聊天</Link>}
    </main>
  );
}
function Studio({ initial, owner, projects, write }: {
  initial: Workspace; owner: string; projects: CodeProject[]; write: (next: Workspace) => Promise<void>;
}) {
  const [w, setW] = useState(initial),
    [panel, setPanel] = useState<Panel | null>("项目"),
    [right, setRight] = useState<"编辑" | "聊天" | "生图" | null>("编辑"),
    [minimal, setMinimal] = useState(false);
  const [redraw, setRedraw] = useState<{ sheet: string; layer: string }>();
  const [catalog, setCatalog] = useState(projects);
  useEffect(() => {
    function reload() {
      void getCodeProjects()
        .then(setCatalog)
        .catch(() => {});
    }
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);
  const [layout] = useState(() => {
    try { return JSON.parse(localStorage.getItem("is-layout:" + owner) || "null"); }
    catch { return null; }
  });
  const [tool, setTool] = useState<Tool>("move"),
    [ink, setInk] = useState("#215cdb"),
    [brush, setBrush] = useState(28),
    [compare, setCompare] = useState(false);
  const [dialog, setDialog] = useState<Modal>(),
    [menu, setMenu] = useState(""),
    [notice, setNotice] = useState(""),
    [status, setStatus] = useState("已载入");
  const [live, setLive] = useState<Artwork>(),
    [offer, setOffer] = useState<Proposal | null>(null),
    [unread, setUnread] = useState(false);
  const [widths, setWidths] = useState([238, 306, 374]),
    [narrow, setNarrow] = useState(false);
  const upload = useRef<HTMLInputElement>(null),
    asLayer = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const s = w.files.find((f) => f.id === w.current)!,
    b = w.binding;
  const [dir, setDir] = useState(folder(s.path)),
    [baseline, setBaseline] = useState<Artwork>();
  const project = catalog.find((x) => x.id === w.project),
    repo = project?.repositories.find((x) => x.id === b?.repo);
  const [external, setExternal] = useState<(Proposal & { reviewedFile: Sheet["reviewedFile"] }) | null>(null);
  const proposal =
    offer?.sheet === s.id && offer.revision === s.revision
      ? offer
      : external?.sheet === s.id && external.revision === s.revision
        ? external
        : null;
  const art = proposal?.art || s.art;
  const latest = useRef(w);
  latest.current = w;

  const operation = useRef(0);
  const notify = useCallback((msg: string) => {
    setNotice(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(""), 4200);
  }, []);
  const highlight = useCallback(() => setUnread(true), []);
  const update = (p: Partial<Sheet>) =>
    setW((old) => ({ ...old, files: old.files.map((f) => (f.id === s.id ? { ...f, ...p } : f)) }));
  const edit = (next: Artwork, id?: string) => {
    if (proposal || compare) return notify("请先结束预览或对比");
    try {
      validate(next);
      setBaseline((old) => old || s.art);
      setW((old) => ({
        ...old,
        files: old.files.map((f) => (f.id === s.id && f.revision === s.revision ? edited(f, next, id) : f)),
      }));
    } catch (e) {
      notify(errorText(e));
    }
  };
  const remember = useCallback((id: string, session: string, proposal?: Proposal | null) => {
    const project = w.project;
    setW(old => {
      if (old.project !== project) return old;
      const files = old.files.map(f => {
        if (f.id !== id || f.removed) return f;
        const pendingDesign = proposal === undefined ? f.pendingDesign :
          proposal ? { project, session, proposal } : undefined;
        return { ...f, chat: { project, session }, pendingDesign };
      });
      return { ...old, files };
    });
  }, [w.project]);
  const save = async (work = w) => {
    const n = ++operation.current;
    setStatus("正在保存…");
    try {
      await write(work);
      if (operation.current === n) setStatus("草稿已保存");
    } catch (e) {
      setStatus("保存失败，请导出工程");
      notify(errorText(e));
      throw e;
    }
  };
  const lastWorkspace = useRef(initial);
  useEffect(() => {
    const old = lastWorkspace.current;
    lastWorkspace.current = w;
    // A user can reload immediately after reopening a file or receiving an AI reply.
    const immediate = old.current !== w.current || old.project !== w.project ||
      old.files.length !== w.files.length || w.files.some((file, index) =>
        file.chat !== old.files[index]?.chat || file.pendingDesign !== old.files[index]?.pendingDesign ||
        file.closed !== old.files[index]?.closed);
    setStatus("正在保存…");
    const saveDraft = () => void save(w).catch(() => {});
    const id = immediate ? undefined : setTimeout(saveDraft, 420);
    if (immediate) saveDraft();
    function flush() {
      void write(latest.current).catch(() => {});
    }
    function onVisibility() {
      if (document.hidden) flush();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [w]);
  useEffect(
    () => () => {
      void write(latest.current).catch(() => {});
      clearTimeout(timer.current);
    },
    [write],
  );
  useEffect(() => {
    setCompare(false);
    setBaseline(undefined);
    setLive(undefined);
    setDir(folder(s.path));
    release(w.files.flatMap((f) => [f.art, ...(f.base ? [f.base] : []),
      ...(f.pendingDesign ? [f.pendingDesign.proposal.art] : []), ...f.undo, ...f.redo]));
    void Promise.all([ready(s.art), s.pendingDesign && ready(s.pendingDesign.proposal.art),
      (async () => { for (const art of [...s.undo, ...s.redo]) await ready(art); })()])
      .then(() => {
        if (latest.current.files.find((x) => x.id === latest.current.current)?.art === s.art) update({ art: { ...s.art } });
      })
      .catch((e) => notify(errorText(e)));
  }, [s.id]);
  useEffect(() => {
    const resize = () => {
      const small = window.innerWidth < 990;
      setNarrow(small);
      if (small) {
        setPanel(null);
        setRight(null);
      }
    };
    window.addEventListener("resize", resize);
    if (layout) {
      setWidths(layout.widths);
      setPanel(layout.panel);
      setRight(layout.right);
    }
    resize();
    return () => window.removeEventListener("resize", resize);
  }, [layout]);
  useEffect(() => {
    try {
      localStorage.setItem("is-layout:" + owner, JSON.stringify({ widths, panel, right }));
    } catch {}
  }, [widths, panel, right, owner]);
  function modal(v: Modal) {
    setMenu("");
    if (v === "git" && !w.pending && !b) v = "bind";
    if (proposal && ["resize", "export", "git"].includes(v)) return notify("请先应用或取消 AI 提案");
    setDialog(v);
  }
  function input(image: boolean) {
    asLayer.current = image;
    upload.current?.click();
  }
  function open(id: string) {
    const f = w.files.find((x) => x.id === id && !x.removed);
    if (!f) {
      notify("文件已关闭或移除");
      return false;
    }
    if (w.project && f.binding?.project && f.binding.project !== w.project && !confirm("切换项目会离开当前会话，继续吗？")) return false;
    setW({
      ...w,
      binding: f.binding,
      project: f.binding?.project || w.project,
      current: id,
      files: w.files.map((x) => (x.id === id ? { ...x, lastOpened: Date.now(), closed: false } : x)),
    });
    setDir(folder(f.path));
    if (narrow) setPanel(null);
    return true;
  }
  function add(f: Sheet, workspace = w) {
    if (workspace.files.some((x) => sameRepo(x.binding, f.binding) && x.path.toLowerCase() === f.path.toLowerCase()))
      throw Error("文件名已存在，请另取名称");
    setW({ ...workspace, files: [...workspace.files, f], current: f.id, binding: f.binding });
    if (narrow) setPanel(null);
  }
  function close(id: string, remove = false) {
    const f = w.files.find((x) => x.id === id)!;
    if (remove && !confirm("删除 " + f.path + "？已有仓库文件需提交后才会删除。")) return;
    if (!remove && f.dirty && !confirm("保留当前草稿并关闭标签？")) return;
    const files = w.files
      .map((x) =>
        x.id === id ? { ...x, closed: true, removed: remove, dirty: remove || x.dirty, revision: remove ? x.revision + 1 : x.revision } : x,
      )
      .filter((x) => !x.removed || x.original);
    if (id !== s.id) return setW({ ...w, files });
    let next = files.find((x) => !x.closed && sameRepo(x.binding, b));
    if (!next) {
      next = sheet(join(b?.root || "", "未命名-" + Date.now().toString().slice(-6) + suffix), blank(), b);
      next.dirty = false;
      files.push(next);
    }
    setW({ ...w, files, current: next.id });
  }
  function handleFile(cmd: string) {
    try {
      if (cmd === "删除") return close(s.id, true);
      if (cmd.startsWith("image:")) {
        const l = s.art.layers.find((x) => x.id === cmd.slice(6));
        if (!l) return;
        const item = { ...l, id: uid(), locked: false, parent: "", name: l.name + " 副本" };
        return edit(placed(s.art, item, s.selected), item.id);
      }
      const root = b?.root || "";
      const name = prompt(
        cmd === "移动" ? "输入设计根目录内的目标子目录（留空为根）" : cmd + "设计文件",
        cmd === "移动"
          ? folder(s.path).slice(root.length).replace(/^\//, "")
          : short(s.path) + (cmd === "复制" ? " 副本" : ""),
      );
      if (name === null) return;
      const path =
        cmd === "移动"
          ? join(root, name ? safePath(name) : "", short(s.path) + suffix)
          : join(folder(s.path), safeName(name) + suffix);
      if (cmd === "复制") return add(sheet(path, s.art, b));
      if (w.files.some((x) => x.id !== s.id && sameRepo(x.binding, b) && x.path.toLowerCase() === path.toLowerCase()))
        throw Error("同名文件已存在");
      if (path === s.path) return;
      update({ path, dirty: true, revision: s.revision + 1 });
      setDir(folder(path));
      if (cmd === "移动") setW((old) => ({ ...old, folders: [...old.folders, { binding: b, path: folder(path) }] }));
    } catch (e) {
      notify(errorText(e));
    }
  }
  function layerFrom(a: Artwork, name: string) {
    const ratio = Math.min(1, s.art.width / a.width, s.art.height / a.height),
      lw = Math.round(a.width * ratio),
      lh = Math.round(a.height * ratio);
    const item = layer("image", {
      name,
      w: lw,
      h: lh,
      x: Math.round((s.art.width - lw) / 2),
      y: Math.round((s.art.height - lh) / 2),
      src: render(a).toDataURL(),
    });
    const next = placed(s.art, item, s.selected);
    void ready(next)
      .then(() => {
        if (latest.current.current === s.id) edit(next, item.id);
      })
      .catch((e) => notify(errorText(e)));
  }
  async function load(f: File, image: boolean, path?: string) {
    try {
      const a = await loadFile(f);
      if (latest.current.current !== s.id) return;
      if (image) return layerFrom(a, f.name);
      if (/\.psd$/i.test(f.name)) notify("以像素层导入 PSD，复杂效果可能有差异");
      const original = path?.toLowerCase().endsWith(suffix);
      const base = short(f.name).replace(/\.(png|jpe?g|webp|psd)$/i, "");
      let title = join(path ? folder(path) : dir, safeName(base) + suffix);
      if (original) title = path!;
      else {
        let i = 1;
        while (w.files.some((x) => sameRepo(x.binding, b) && x.path === title))
          title = join(path ? folder(path) : dir, base + "-" + ++i + suffix);
      }
      const file = sheet(title, a, b, !!original);
      if (!original) {
        file.base = a;
        file.source = path;
        if (path && a.layers.length === 1) file.art = { ...a, layers: [{ ...a.layers[0], locked: true }] };
      }
      if (latest.current === w) add(file);
      else notify("画布已变化，请重新导入");
    } catch (e) {
      notify(errorText(e));
    }
  }
  async function openRepo(path: string, image: boolean) {
    if (!b) return;
    try {
      const data = await readDesign(b, path);
      if (latest.current.current === s.id) await load(data, image, path);
    } catch (e) {
      notify(errorText(e));
    }
  }
  function bind(p: number, dest?: Binding, copy = false) {
    if (
      w.project &&
      w.project !== p &&
      !confirm("切换后将打开目标项目的会话，当前会话与草稿保留，未发送的内容不会带入。继续吗？")
    )
      return;
    const next = {
      ...w,
      project: p,
      binding: dest,
      folders: dest?.root ? [...w.folders, { binding: dest, path: dest.root }] : w.folders,
    };
    if (dest && copy) {
      const file = sheet(join(dest.root, short(s.path) + suffix), s.art, dest);
      if (sameRepo(b, dest) && s.path === file.path) {
        setDialog(undefined);
        return;
      }
      add(file, next);
    } else if (!sameRepo(b, dest) || p !== w.project) {
      const existing = w.files
        .filter((x) => !x.removed && sameRepo(x.binding, dest))
        .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0) || Number(!!a.closed) - Number(!!b.closed))[0];
      if (existing)
        setW({ ...next, current: existing.id, files: w.files.map((x) => (x === existing ? { ...x, lastOpened: Date.now(), closed: false } : x)) });
      else {
        const f = sheet(join(dest?.root || "", "未命名-1" + suffix), blank(), dest);
        f.dirty = false;
        add(f, next);
      }
    } else setW({ ...next, binding: b || dest });
    setPanel("项目");
    setDir(dest?.root || "");
    setDialog(undefined);
  }
  function pushResult(sha: string) {
    const pending = w.pending!;
    if (!sha) {
      setW({ ...w, pending: undefined });
      setDialog(undefined);
      return;
    }
    const target = { ...pending.binding, head: sha, branch: pending.data.target };
    const files = w.files
      .filter((x) => !(x.removed && pending.versions[x.id] === x.revision))
      .map((f) => {
        if (!sameRepo(f.binding, pending.binding)) return f;
        if (pending.versions[f.id] === f.revision)
          return { ...f, binding: target, original: f.path, base: f.art, dirty: false };
        return { ...f, binding: target };
      });
    const next = {
      ...w,
      files,
      pending: undefined,
      binding: sameRepo(b, pending.binding) ? target : b,
      folders: w.folders.map((f) => (sameRepo(f.binding, pending.binding) ? { ...f, binding: target } : f)),
    };
    setW(next);
    void save(next);
    setDialog(undefined);
    notify("已确认远端 " + target.branch + " · " + sha.slice(0, 9));
  }

  async function refresh(remote = true) {
    if (!b) return;
    try {
      const result = await tree({ ...b, head: "" }, "", remote);
      if (result.head === b.head) {
        if (remote) notify("已是最新版本");
        return;
      }
      const dest = { ...b, head: result.head };
      const next = await Promise.all(
        w.files.map(async (f) => {
          if (!sameRepo(f.binding, b)) return f;
          if (!f.original) return { ...f, binding: dest };
          const data = await readDesign(dest, f.original),
            newArt = await loadFile(data);
          if (f.dirty && JSON.stringify(f.base) !== JSON.stringify(newArt))
            throw Error("上游和草稿均有修改，请先另存个人工程");
          return {
            ...f,
            binding: dest,
            base: newArt,
            ...(!f.dirty && JSON.stringify(f.art) !== JSON.stringify(newArt)
              ? { art: newArt, revision: f.revision + 1, undo: [], redo: [] } : {}),
          };
        }),
      );
      if (latest.current !== w || proposal) return;
      setW({ ...w, files: next, binding: dest });
      notify("已重新载入仓库版本 " + dest.head.slice(0, 8));
    } catch (e) {
      if (remote) notify(errorText(e));
    }
  }
  useEffect(() => {
    if (!b || w.pending || proposal || dialog) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh(false);
    }, 15000);
    return () => clearInterval(timer);
  }, [w, proposal, dialog]);
  useEffect(() => {
    setExternal(null);
    const path = s.original || s.source;
    if (!b || !path || w.pending) return;
    const controller = new AbortController();
    let stamp = s.reviewedFile?.head === b.head && s.reviewedFile.path === path ? s.reviewedFile.stamp : "",
      running = false;
    async function poll() {
      if (document.hidden || running || controller.signal.aborted) return;
      running = true;
      try {
        const result = await watchDesign(b!, path!, stamp, controller.signal);
        if (controller.signal.aborted) return;
        if (!result.file) {
          stamp = result.stamp;
          return;
        }
        const next = await loadFile(result.file);
        if (controller.signal.aborted) return;
        stamp = result.stamp;
        const file = latest.current.files.find((f) => f.id === s.id);
        if (!file || JSON.stringify(next) === JSON.stringify(file.base) || JSON.stringify(next) === JSON.stringify(file.art))
          return;
        setExternal({
          reviewedFile: { head: b!.head, path: path!, stamp },
          sheet: file.id,
          revision: file.revision,
          art: next,
          selected: next.layers.at(-1)?.id || "",
          count: next.layers.length,
          done: true,
        });
      } catch (e) {
        if (!controller.signal.aborted && stamp !== "error") {
          stamp = "error";
          notify("外部文件暂时无法预览 · " + errorText(e));
        }
      } finally {
        running = false;
      }
    }
    void poll();
    const watch = setInterval(poll, 4000);
    return () => {
      controller.abort();
      clearInterval(watch);
    };
  }, [s.id, s.original, s.source, b, w.pending, notify]);
  function menuAction(cmd: string) {
    setMenu("");
    switch (cmd) {
      case "新建":
        return modal("new");
      case "打开本地文件":
        return input(false);
      case "置入图片":
        return input(true);
      case "保存草稿":
        saveCurrent();
        return;
      case "另存到代码库":
        return modal("bind");
      case "导出":
        return modal("export");
      case "画布尺寸":
        return modal("resize");
      case "对比":
        if (s.base || baseline || proposal) setCompare((x) => !x);
        else notify("还没有修改");
        return;
      case "撤销":
      case "重做":
        if (!proposal && !compare) update(historyStep(s, cmd === "重做"));
        return;
      case "适应窗口":
        return update({ zoom: 0, pan: { x: 0, y: 0 } });
      case "实际像素":
        return update({ zoom: 1, pan: { x: 0, y: 0 } });
      case "隐藏面板":
        return setMinimal((v) => !v);
      case "快捷键":
        return modal("help");
      case "裁切":
        return setTool("crop");
      case "文字工具":
        return setTool("text");
      case "新建图层":
        setRight("编辑");
        setMinimal(false);
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.studio [title="新建图层"]')?.click());
        return;
      case "复制图层":
      case "删除图层":
        document.querySelector<HTMLButtonElement>('.studio [title="' + cmd + '"]')?.click();
        return;
      case "取消选择":
        return update({ selected: "" });
      case "黑白":
      case "增强对比":
      case "高斯模糊": {
        const l = s.art.layers.find((x) => x.id === s.selected);
        if (!l || blocked(s.art, l) || l.kind === "group") return notify("请选择未锁定的图层");
        return edit(
          patchLayer(s.art, l.id, cmd === "黑白" ? { saturation: 0 } : cmd === "增强对比" ? { contrast: 125 } : { blur: 6 }),
        );
      }
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || dialog) return;
      if (e.key === "Escape") {
        setMenu("");
        setCompare(false);
        setMinimal(false);
        if (narrow) {
          setRight(null);
          setPanel(null);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        menuAction("保存草稿");
        return;
      }
      if ((e.target as HTMLElement).closest("input,textarea,select,[contenteditable]")) return;
      if (e.ctrlKey || e.metaKey) {
        const cmd = (
          {
            n: "新建",
            o: "打开本地文件",
            z: e.shiftKey ? "重做" : "撤销",
            y: "重做",
            "0": "适应窗口",
            "1": "实际像素",
            d: "取消选择",
          } as Record<string, string>
        )[e.key.toLowerCase()];
        if (cmd) {
          e.preventDefault();
          menuAction(cmd);
        }
        return;
      }
      if (e.key === "Tab" && (e.target as HTMLElement).tagName === "BODY") {
        e.preventDefault();
        setMinimal((v) => !v);
        return;
      }
      const t = tools.find((i) => i[2] === e.key.toUpperCase());
      if (t) setTool(t[0]);
      const l = s.art.layers.find((x) => x.id === s.selected);
      if (!l || blocked(s.art, l)) return;
      if (e.key === "Delete") menuAction("删除图层");
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        edit(
          patchLayer(s.art, l.id, {
            x: l.x + (e.key === "ArrowRight" ? d : e.key === "ArrowLeft" ? -d : 0),
            y: l.y + (e.key === "ArrowDown" ? d : e.key === "ArrowUp" ? -d : 0),
          }),
        );
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const menus = {
    文件: ["新建", "打开本地文件", "置入图片", "保存草稿", "另存到代码库", "导出"],
    编辑: ["撤销", "重做"],
    图像: ["画布尺寸", "裁切"],
    图层: ["新建图层", "复制图层", "删除图层"],
    文字: ["文字工具"],
    选择: ["取消选择"],
    滤镜: ["黑白", "增强对比", "高斯模糊"],
    视图: ["适应窗口", "实际像素", "对比", "隐藏面板"],
    帮助: ["快捷键"],
  };
  const toolInfo = tools.find((t) => t[0] === tool)!;
  const saveCopy = (p: Proposal) => {
    if (!p.done || p.sheet !== s.id) return;
    const stem = short(s.path).slice(0, 74) + " AI 提案";
    let index = 1, path = join(folder(s.path), stem + suffix);
    while (w.files.some(f => sameRepo(f.binding, b) && f.path.toLowerCase() === path.toLowerCase()))
      path = join(folder(s.path), stem + "-" + ++index + suffix);
    const copy = { ...sheet(path, p.art, b), selected: p.selected, chat: s.chat };
    const next = { ...w, current: copy.id, files: [
      ...w.files.map(f => f.id === s.id ? { ...f, pendingDesign: undefined } : f), copy,
    ] };
    setW(next);
    setOffer(null);
    void save(next).catch(() => {});
    notify("已另存为 " + path + "，原稿未改动");
  };
  const apply = (p: Proposal) => {
    if (!p.done || p.sheet !== s.id || p.revision !== s.revision) return;
    const draft = edited(s, p.art, p.selected);
    if (p.imagePrompt) {
      draft.imageTurns = [...(s.imageTurns || []).slice(-9), {
        project: w.project, session: s.pendingDesign?.session || "", prompt: p.imagePrompt,
        count: p.count, revision: draft.revision, report: p.imageReport,
      }];
    }
    if (p === external) draft.reviewedFile = external.reviewedFile;
    else {
      draft.pendingDesign = undefined;
      setUnread(false);
    }
    const next = { ...w, files: w.files.map((f) => (f.id === s.id ? draft : f)) };
    setBaseline((v) => v || s.art);
    setW(next);
    void save(next).then(() => notify("已保存到本机草稿 " + s.path + "，可撤销")).catch(() => {});
    setOffer(null);
    setExternal(null);
    setCompare(false);
  };
  function saveCurrent() {
    if (proposal && proposal !== external) {
      if (!proposal.done) return notify("AI 仍在生成，完成后再保存提案");
      apply(proposal);
      return;
    }
    void save().then(() => notify(s.pendingDesign?.project === w.project
      ? "已分别保存当前稿和待确认提案，请在聊天中查看" : "已保存本机草稿 " + s.path)).catch(() => {});
  }
  function separator(i: number) {
    return (
      <div
        className="is-resizer"
        role="separator"
        aria-label="调整面板宽度"
        onDoubleClick={() => setWidths([238, 306, 374])}
        onPointerDown={(e) => {
          const x = e.clientX,
            original = widths[i];
          const drag = (ev: PointerEvent) =>
            setWidths((old) =>
              old.map((v, j) =>
                j === i ? clamp(original + (i ? x - ev.clientX : ev.clientX - x), i ? 270 : 190, i ? 560 : 390) : v,
              ),
            );
          window.addEventListener("pointermove", drag);
          window.addEventListener("pointerup", () => window.removeEventListener("pointermove", drag), { once: true });
        }}
      />
    );
  }
  const showRight = (v: "编辑" | "聊天" | "生图") => {
    setRight(v);
    setMinimal(false);
    if (narrow) setPanel(null);
    if (v === "聊天") setUnread(false);
  };
  const showProject = () => modal("bind");
  const isCompare = compare && !!(proposal || s.base || baseline);
  const compareSheet = proposal ? { ...s, base: s.art } : s.base ? s : { ...s, base: baseline };
  const currentFiles = w.files.filter((f) => !f.closed && !f.removed && sameRepo(f.binding, b));
  const lastTab = right === "编辑" ? 1 : 2;
  return (
    <main
      className="studio"
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest(".is-menu")) setMenu("");
      }}
    >
      <header className="is-top">
        <Link href="/chat" title="返回坤伴聊天">
          <PenTool />
        </Link>
        <div className="is-menubar">
          {Object.entries(menus).map(([name, list]) => (
            <div key={name} className="is-menu">
              <button className={menu === name ? "active" : ""} onClick={() => setMenu(menu === name ? "" : name)}>
                {name}
              </button>
              {menu === name && (
                <div className="is-popup">
                  {list.map((cmd) => (
                    <button key={cmd} onClick={() => menuAction(cmd)}>
                      {cmd}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        <span className="is-fill" />
        <button title="选择项目与设计位置" className="is-project" onClick={showProject}>
          <FolderOpen />
          {project?.display_name || project?.name || "选择项目"}
          <ChevronDown />
        </button>
        <button title="保存草稿" aria-label="保存草稿" onClick={saveCurrent}>
          <Save />
          <span>保存</span>
        </button>
        <button title="导出" onClick={() => modal("export")}>
          <Download />
          <span>导出</span>
        </button>
        <button className="primary" title="Git 提交与推送" onClick={() => modal("git")}>
          <GitBranch />
          {w.pending ? "推送" : "Git"}
        </button>
      </header>
      <div className="is-options is-row">
        <Link className="is-desktop" href="/chat" title="返回聊天">
          <House />
        </Link>
        <button
          onClick={() => {
            setMinimal(false);
            setPanel(panel ? null : "项目");
            if (narrow) setRight(null);
          }}
          title="项目面板"
        >
          <PanelLeft />
        </button>
        <span className="is-divider" />
        <strong>{toolInfo[1]}</strong>
        {["brush", "erase"].includes(tool) ? (
          <label>
            大小
            <input type="range" min="1" max="260" value={brush} onChange={(e) => setBrush(+e.target.value)} />
            {brush} px
          </label>
        ) : (
          <small className="is-desktop">
            {
              (
                {
                  move: "自动选择图层　·　拖动右下角调整大小",
                  crop: "拖出裁切区域，松开应用",
                  pick: "点击画布取色",
                  text: "点击画布添加文字",
                  rect: "拖动绘制矩形",
                  ellipse: "拖动绘制椭圆",
                  pan: "拖动平移画布",
                  zoom: "单击放大，Alt + 单击缩小",
                } as Record<string, string>
              )[tool]
            }
          </small>
        )}
        <span className="is-fill" />
        <button title="撤销" disabled={!!proposal || !s.undo.length} onClick={() => menuAction("撤销")}>
          <Undo2 />
        </button>
        <button title="重做" disabled={!!proposal || !s.redo.length} onClick={() => menuAction("重做")}>
          <Redo2 />
        </button>
        <button className={compare ? "active" : ""} title="前后对比" onClick={() => menuAction("对比")}>
          <ScanLine />
        </button>
        <button title="图层与属性" onClick={() => showRight("编辑")}>
          <Layers />
        </button>
        <button title="AI 设计助手" className={unread ? "active" : ""} onClick={() => showRight("聊天")}>
          <Sparkles />
          AI
        </button>
        <button title="右侧面板" onClick={() => (right ? setRight(null) : showRight("编辑"))}>
          <PanelRight />
        </button>
      </div>
      <div className="is-body">
        {!minimal && (
          <nav className="is-rail">
            {panels.map(([p, Icon]) => (
              <button
                key={p}
                className={p === panel ? "active" : ""}
                title={p}
                onClick={() => {
                  setPanel(p === panel ? null : p);
                  if (narrow) setRight(null);
                }}
              >
                <Icon />
              </button>
            ))}
            <span className="is-fill" />
            <button title="打开本地文件" onClick={() => input(false)}>
              <FolderOpen />
            </button>
          </nav>
        )}
        {panel && !minimal && (
          <>
            <aside className="is-left" style={{ width: widths[0] }}>
              <Files
                w={w}
                s={compareSheet}
                art={live || art}
                panel={panel}
                repo={repo?.display_name || repo?.name || ""}
                dir={dir}
                setDir={setDir}
                dialog={modal}
                openRepo={openRepo}
                open={open}
                addFolder={() => modal("folder")}
                importFile={() => input(true)}
                action={handleFile}
                compare={() => menuAction("对比")}
                refresh={() => void refresh()}
              />
              {narrow && <button onClick={() => setPanel(null)}>关闭</button>}
            </aside>
            {separator(0)}
          </>
        )}
        {!minimal && (
          <div className="is-tools">
            {tools.map(([id, label, key, Icon]) => (
              <button
                key={id}
                title={label + " (" + key + ")"}
                aria-label={label}
                className={tool === id ? "active" : ""}
                onClick={() => {
                  setTool(id);
                  if (narrow) {
                    setPanel(null);
                    setRight(null);
                  }
                }}
              >
                <Icon />
              </button>
            ))}
            <input
              type="color"
              aria-label="绘图颜色"
              title="绘图颜色"
              value={ink}
              onChange={(e) => setInk(e.target.value)}
            />
          </div>
        )}
        <section
          className="is-center"
          onPointerDown={() => {
            if (narrow) {
              setRight(null);
              setPanel(null);
            }
          }}
        >
          <div className="is-tabs">
            {currentFiles.map((f) => (
              <div className={s.id === f.id ? "active" : ""} key={f.id}>
                <button onClick={() => open(f.id)} title={f.path}>
                  {short(f.path)} {f.dirty ? "•" : ""}
                </button>
                <button title="关闭标签" onClick={() => close(f.id)}>
                  <X />
                </button>
              </div>
            ))}
            <button aria-label="新建画布" onClick={() => modal("new")}>
              <Plus />
            </button>
          </div>
          <Stage
            key={s.id}
            s={compareSheet}
            art={art}
            tool={tool}
            ink={ink}
            brush={brush}
            compare={isCompare}
            preview={!!proposal}
            update={update}
            edit={edit}
            sample={setInk}
            choose={setTool}
            notice={notify}
            load={(f) => void load(f, true)}
            live={setLive}
            editText={() => {
              showRight("编辑");
              requestAnimationFrame(() =>
                document.querySelector<HTMLTextAreaElement>('.studio [aria-label="文字内容"]')?.select(),
              );
            }}
          />
          {proposal && (
            <div className="is-preview is-row">
              <Sparkles />
              {proposal === external ? "外部文件变更" : proposal.merged ? "AI 提案已合并手动修改" : proposal.done ? "AI 提案" : "生成预览中"} · {proposal.count} 项
              <button className="primary" disabled={!proposal.done} onClick={() => apply(proposal)}>
                应用修改
              </button>
              {proposal.done && proposal !== external && <small>保存即应用到当前稿</small>}
              {proposal === external ? (
                <button onClick={() => {
                  update({ reviewedFile: external.reviewedFile });
                  setExternal(null);
                }}>保留原稿</button>
              ) : (
                <button onClick={() => showRight("聊天")}>查看会话</button>
              )}
            </div>
          )}
        </section>
        {!minimal && right && separator(lastTab)}
        <aside className="is-right" style={{ width: widths[lastTab] }} hidden={!right || minimal}>
          <div className="is-row is-switch">
            <button className={right === "编辑" ? "active" : ""} onClick={() => showRight("编辑")}>
              编辑
            </button>
            <button className={right === "生图" ? "active" : ""} onClick={() => showRight("生图")}>
              <ImageIcon />AI 生图
            </button>
            <button className={right === "聊天" ? "active" : ""} onClick={() => showRight("聊天")}>
              <Sparkles />
              聊天{unread && <span aria-hidden="true"> •</span>}
            </button>
            <span className="is-fill" />
            <button onClick={() => setRight(null)}>
              <X />
            </button>
          </div>
          <div className="is-pane" hidden={right !== "编辑"}>
            <Inspector
              key={s.id}
              s={s}
              edit={edit}
              select={(id) => update({ selected: id })}
              ink={ink}
              setInk={setInk}
              notice={notify}
              redraw={() => {
                if (proposal || compare) return notify("请先结束当前预览或对比");
                setRedraw({ sheet: s.id, layer: s.selected });
                showRight("聊天");
              }}
              resize={() => modal("resize")}
            />
          </div>
          <div className="is-pane" hidden={right !== "生图"}>
            <GeneratePanel
              key={s.id}
              s={s}
              project={project?.id || 0}
              chooseProject={showProject}
              disabled={!!proposal || compare}
              insert={(next, id) => { edit(next, id); showRight("编辑"); }}
              create={(name, artwork) => {
                const current = latest.current;
                if (current.current !== s.id || current.project !== w.project) return;
                let path = join(dir, name + suffix);
                for (let i = 2; current.files.some(f => sameRepo(f.binding, b) && f.path === path); i++)
                  path = join(dir, name + "-" + i + suffix);
                const next = sheet(path, artwork, b);
                next.selected = artwork.layers.find(l => l.name.startsWith("主体"))?.id || next.selected;
                add(next, current);
                showRight("编辑");
              }}
            />
          </div>
          <div className="is-pane" hidden={right !== "聊天"}>
            <DesignChat
              redraw={redraw}
              clearRedraw={() => setRedraw(undefined)}
              owner={owner}
              project={w.project}
              name={project?.display_name || project?.name || ""}
              key={w.project}
              s={s}
              open={right === "聊天" && !minimal}
              onPreview={setOffer}
              remember={remember}
              saveCopy={saveCopy}
              chooseProject={showProject}
              apply={apply}
              locate={open}
              notice={notify}
              onUnread={highlight}
            />
          </div>
        </aside>
      </div>
      <footer className="is-row">
        <span>
          {art.width} × {art.height} px　 RGB / 8
        </span>
        <span className="is-fill">
          {b ? repo?.name + " / " : ""}
          {s.path}
        </span>
        <span>
          {status}
          {s.pendingDesign?.project === w.project ? " · AI 提案待确认" : ""}
          {s.dirty ? " · 未提交" : ""}
        </span>
      </footer>
      <input
        type="file"
        ref={upload}
        hidden
        accept=".kbdesign.json,.psd,image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void load(f, asLayer.current);
          e.target.value = "";
        }}
      />
      {dialog && (
        <ModalShell title={titles[dialog]} close={() => setDialog(undefined)}>
          {(dialog === "bind" || dialog === "project") && (
            <Bind
              projects={catalog}
              w={w}
              submit={bind}
              reopen={id => {
                if (!open(id)) return;
                if (!narrow) setPanel("项目");
                setDialog(undefined);
              }}
              manage={() => window.open("/settings/code-repositories/manage", "_blank", "noopener")}
            />
          )}
          {dialog === "git" && (
            <Publish
              w={w}
              repository={
                projects.flatMap((p) => p.repositories).find((r) => r.id === (w.pending?.binding.repo || b?.repo))?.name ||
                ""
              }
              save={async (pending) => {
                const next = { ...w, pending };
                setW(next);
                await save(next);
              }}
              close={pushResult}
            />
          )}
          {dialog === "export" && (
            <div className="is-form">
              <p>
                {short(s.path)}　{art.width} × {art.height} px
              </p>
              {["png", "jpeg", "webp", "svg", "kbdesign.json", "psd"].map((v, i) => (
                <button
                  key={v}
                  onClick={() => {
                    setDialog(undefined);
                    void downloadArt(s.art, short(s.path), v).catch((e) => notify(errorText(e)));
                  }}
                >
                  <b>{v.toUpperCase()}</b>
                  <span className="is-fill">
                    {
                      [
                        "透明位图",
                        "白色底图",
                        "网页图片",
                        "矢量与内嵌图片",
                        "工程 · 保留图层和文字",
                        "可见像素图层 · 实验性",
                      ][i]
                    }
                  </span>
                  <Download />
                </button>
              ))}
            </div>
          )}
          {dialog === "help" && (
            <p>
              Ctrl + S 保存个人草稿　Ctrl + O 打开　Ctrl + Z 撤销　Ctrl + Shift + Z 重做　空格拖动平移　滚轮缩放　Shift
              拖动右下角等比缩放　方向键微调。双击文字可编辑。图层可拖入组。
              <br />
              所有草稿保存在当前浏览器，清理站点数据前请导出工程或推送。
            </p>
          )}
          {["new", "folder", "resize"].includes(dialog) && (
            <CreateForm
              mode={dialog}
              dir={dir}
              s={s}
              number={w.files.length + 1}
              submit={(name, width, height, color) => {
                if (dialog === "folder") {
                  const path = join(dir, safeName(name));
                  if (w.folders.some((f) => sameRepo(f.binding, b) && f.path === path)) throw Error("目录已存在");
                  setW({ ...w, folders: [...w.folders, { path, binding: b }] });
                  setDir(path);
                } else if (dialog === "resize") {
                  blank(width, height, "");
                  edit({ ...s.art, width, height });
                } else add(sheet(join(dir, safeName(name) + suffix), blank(width, height, color), b));
                setDialog(undefined);
              }}
            />
          )}
        </ModalShell>
      )}
      {notice && (
        <div className="is-toast" role="status" onClick={() => setNotice("")}>
          {notice}
        </div>
      )}
    </main>
  );
}

function ModalShell({ children, title, close }: { children: ReactNode; title: string; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.isConnected) return;
    // A restored non-modal dialog must be closed before entering the top layer.
    if (dialog.open && !dialog.matches(":modal")) dialog.close();
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="is-modal"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!ref.current?.querySelector("[aria-busy=true]")) close();
      }}
    >
      <div className="is-row is-head">
        <strong className="is-fill">{title}</strong>
        <button
          aria-label="关闭"
          onClick={() => {
            if (!ref.current?.querySelector("[aria-busy=true]")) close();
          }}
        >
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function CreateForm({
  s,
  number,
  dir,
  mode,
  submit,
}: {
  s: Sheet;
  number: number;
  dir: string;
  mode: Modal;
  submit: (name: string, w: number, h: number, color: string) => void;
}) {
  const [w, width] = useState(mode === "resize" ? s.art.width : 1920),
    [h, height] = useState(mode === "resize" ? s.art.height : 1080);
  const [name, setName] = useState(mode === "folder" ? "新建文件夹" : "未命名-" + number),
    [color, setColor] = useState("#ffffff"),
    [error, setError] = useState("");
  return (
    <form
      className="is-form"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          submit(name, w, h, color);
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      {mode !== "resize" && (
        <>
          <small>{dir || "当前工作区"}</small>
          <label>
            名称
            <input
              autoFocus
              onFocus={(e) => e.target.select()}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
        </>
      )}
      {mode !== "folder" && (
        <>
          <div className="is-row is-wrap">
            {[
              [1920, 1080],
              [1080, 1080],
              [1080, 1920],
              [1280, 720],
            ].map(([x, y]) => (
              <button
                key={x + "_" + y}
                type="button"
                className={w === x && h === y ? "active" : ""}
                onClick={() => {
                  width(x);
                  height(y);
                }}
              >
                {x} × {y}
              </button>
            ))}
          </div>
          <div className="is-row">
            <label className="is-fill">
              宽度 px
              <input type="number" min={1} max={8192} value={w} onChange={(e) => width(+e.target.value)} />
            </label>
            <label className="is-fill">
              高度 px
              <input type="number" min={1} max={8192} value={h} onChange={(e) => height(+e.target.value)} />
            </label>
          </div>
          {mode === "new" ? (
            <div className="is-row">
              <label>
                背景色 <input type="color" value={color || "#ffffff"} onChange={(e) => setColor(e.target.value)} />
              </label>
              <button type="button" className={!color ? "active" : ""} onClick={() => setColor(color ? "" : "#ffffff")}>
                透明背景
              </button>
            </div>
          ) : (
            <small>左上角固定，保留图层原始大小。</small>
          )}
        </>
      )}
      {error && <p className="is-error">{error}</p>}
      <button className="primary">
        <Check />
        {mode === "resize" ? "应用尺寸" : "创建"}
      </button>
    </form>
  );
}
