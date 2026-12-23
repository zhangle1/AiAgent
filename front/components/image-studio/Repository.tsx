import { useEffect, useState } from "react";
import { ArrowUp, Folder, FolderPlus, GitBranch, RefreshCw } from "lucide-react";
import { getCodeRepositoryGitBranches } from "@/lib/code-repository-api";
import type { CodeProject } from "@/lib/code-repository-types";
import { asBase64, commitDesign, pushDesign, tree, type Change, type Entry } from "@/lib/image-studio-api";
import { folder, join, safeName, safePath, sameRepo, short, type Binding, type Sheet } from "./document";
import { exportArt } from "./render";
import { Thumb } from "./Stage";
import type { Pending, Workspace } from "./storage";

export function Bind({
  projects,
  w,
  submit,
  reopen,
  manage,
}: {
  projects: CodeProject[];
  w: Workspace;
  submit: (p: number, b?: Binding, copy?: boolean) => void;
  reopen: (id: string) => void;
  manage: () => void;
}) {
  const [project, setProject] = useState(w.project || projects[0]?.id || 0),
    [repo, setRepo] = useState(w.binding?.repo || 0);
  const [branches, setBranches] = useState<string[]>([]),
    [branch, setBranch] = useState(w.binding?.branch || "");
  const [dir, setDir] = useState(""),
    [sub, setSub] = useState(w.binding?.root ?? "design"),
    [copy, setCopy] = useState(!w.binding);
  useEffect(() => {
    if (!project && projects.length) setProject(projects[0].id);
  }, [projects, project]);
  const [entries, setEntries] = useState<Entry[]>([]),
    [head, setHead] = useState(""),
    [error, setError] = useState(""),
    [refresh, setRefresh] = useState(0);
  const repositories = projects.find((p) => p.id === project)?.repositories || [],
    active = repositories.find((r) => r.id === repo);
  useEffect(() => {
    let ignore = false;
    if (active)
      getCodeRepositoryGitBranches(active.name)
        .then((b) => {
          if (ignore) return;
          const list = Array.from(
            new Set([
              ...b.remote_branches.filter((v) => v.startsWith("origin/")).map((v) => v.slice(7)),
              ...b.local_branches,
            ]),
          );
          setBranches(list);
          setBranch((old) => (list.includes(old) ? old : b.current_branch || list[0] || ""));
        })
        .catch((e) => {
          if (!ignore) setError(e.message);
        });
    return () => {
      ignore = true;
    };
  }, [active]);
  useEffect(() => {
    setHead("");
    setEntries([]);
    setError("");
    if (!branch || !active) return;
    const ac = new AbortController();
    tree({ project, repo, branch, root: "", head: "" }, dir, refresh > 0, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) {
          setHead(r.head);
          setEntries(r.entries);
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [project, repo, branch, dir, refresh, active]);
  const root = join(dir, sub.trim());
  // Unsynced directories don't appear in the Git tree. Show the owner's files independently.
  const drafts = w.files.filter(f => !f.removed && f.binding?.project === project &&
    f.binding.repo === repo && f.binding.branch === branch)
    .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
  return (
    <div className="is-form">
      <div className="is-row">
        <label className="is-fill">
          坤伴项目
          <select
            value={project}
            onChange={(e) => {
              setProject(+e.target.value);
              setRepo(0);
              setBranch("");
              setDir("");
              setSub("design");
            }}
          >
            {!projects.length && <option>暂无可用项目</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.display_name || p.name}
              </option>
            ))}
          </select>
        </label>
        <button onClick={manage}>新建项目 / 挂载代码库 ↗</button>
      </div>
      <div className="is-row">
        <label className="is-fill">
          代码库
          <select
            value={repo}
            onChange={(e) => {
              setRepo(+e.target.value);
              setBranch("");
              setBranches([]);
              setDir("");
              setSub("design");
              setRefresh(0);
            }}
          >
            <option value={0}>仅关联项目会话</option>
            {repositories.map((r) => (
              <option key={r.id} value={r.id}>
                {r.display_name || r.name}
              </option>
            ))}
          </select>
        </label>
        {active && (
          <label className="is-fill">
            来源分支
            <select
              value={branch}
              onChange={(e) => {
                setBranch(e.target.value);
                setDir("");
                setRefresh(0);
              }}
            >
              {branches.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {active && (
        <>
          {drafts.length > 0 && (
            <div className="is-review" aria-label="本机设计文件">
              <strong>本机设计文件 · {branch}</strong>
              {drafts.map(f => (
                <button key={f.id} onClick={() => reopen(f.id)}>
                  <span className="is-fill">{f.path}</span>
                  {f.pendingDesign ? "提案待确认" : f.dirty ? "未提交" : "打开"}
                </button>
              ))}
            </div>
          )}
          <div className="is-row">
            <button disabled={!dir} onClick={() => setDir(folder(dir))}>
              <ArrowUp />
            </button>
            <code className="is-fill">
              {active.name}/{dir}
            </code>
            <button title="刷新远端分支" onClick={() => setRefresh((n) => n + 1)}>
              <RefreshCw />
            </button>
          </div>
          <div className="is-folders">
            {entries
              .filter((x) => x.folder)
              .map((x) => (
                <button
                  key={x.name}
                  onClick={() => {
                    setDir(join(dir, x.name));
                    setSub("");
                  }}
                >
                  <Folder />
                  {x.name}
                </button>
              ))}
            {!entries.some((x) => x.folder) && <small>{head ? "没有子目录，可直接新建" : "选择分支读取目录"}</small>}
          </div>
          <div className="is-row">
            <button onClick={() => setSub("")}>使用当前目录</button>
            <button onClick={() => setSub(dir.split("/").pop() === "design" ? "" : "design")}>
              <FolderPlus />
              在这里新建 design
            </button>
          </div>
          <label>
            设计目录 / 工程名（已有同名目录时复用）
            <input value={sub} placeholder="可输入多级相对目录" onChange={(e) => setSub(e.target.value)} />
          </label>
          <code>
            {active.name} · {branch} / {root}　{head.slice(0, 8)}
          </code>
          <label className="is-row">
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} /> 将当前稿另存到这里
          </label>
        </>
      )}
      {error && <p className="is-error">{error}</p>}
      <button
        className="primary"
        disabled={!project || (!!active && !head)}
        onClick={() => {
          try {
            if (active && root) safePath(root);
            submit(project, active ? { project, repo, branch, root, head } : undefined, !!active && copy);
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        {active ? "确认设计位置" : "进入项目会话"}
      </button>
    </div>
  );
}

export function Publish({
  w,
  repository,
  save,
  close,
}: {
  w: Workspace;
  repository: string;
  save: (p: Pending) => Promise<void>;
  close: (v: string) => void;
}) {
  const b = w.pending?.binding || w.binding!;
  const changes = w.files.filter((f) => sameRepo(f.binding, b) && f.dirty && (!f.removed || f.original));
  const [selected, setSelected] = useState([changes.find((f) => f.id === w.current)?.id || changes[0]?.id]);
  const [target, setTarget] = useState(w.pending?.data.target || "design/" + new Date().toISOString().slice(0, 10));
  const [msg, setMsg] = useState("更新设计稿"),
    [web, setWeb] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [review, setReview] = useState<{ files: Change[]; overwrites: Set<string> }>();
  const items = changes.filter((f) => selected.includes(f.id));
  async function task(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function prepare() {
    const files: Change[] = [],
      overwrites = new Set<string>();
    for (const s of items) {
      if (s.binding?.head !== b.head) throw Error("文件来源版本已变化，请先另存并核对差异");
      if (s.original && (s.removed || s.original !== s.path)) files.push({ path: s.original, content: null });
      if (s.removed) continue;
      files.push({ path: s.path, content: await asBase64(await exportArt(s.art, "kbdesign.json")) });
      if (web)
        files.push({
          path: join(folder(s.path), "exports", safeName(short(s.path)) + ".webp"),
          content: await asBase64(await exportArt(s.art, "webp")),
        });
    }
    const seen = new Set<string>();
    for (const f of files) {
      if (seen.has(f.path.toLowerCase())) throw Error("多个文件使用同一路径，请调整名称");
      seen.add(f.path.toLowerCase());
      const parts = f.path.split("/");
      let path = "";
      for (const part of parts) {
        const row = (await tree(b, path)).entries.find((r) => r.name === part);
        if (!row) break;
        path = join(path, part);
        if (path === f.path) overwrites.add(path);
      }
    }
    setReview({ files, overwrites });
  }
  async function commit() {
    if (!review) return;
    const data = await commitDesign(b, target, msg, review.files);
    await save({
      binding: b,
      data,
      paths: review.files.map((f) => f.path),
      versions: Object.fromEntries(items.map((f) => [f.id, f.revision])),
    });
  }
  return (
    <div className="is-form" aria-busy={busy}>
      <code>
        origin / {repository}　{b.branch} @ {b.head.slice(0, 8)}　/{b.root}
      </code>
      {w.pending ? (
        <>
          <strong>已提交 · 等待推送</strong>
          <code>{w.pending.data.sha}</code>
          {w.pending.paths.map((p) => (
            <div key={p}>{p}</div>
          ))}
          <button
            disabled={busy}
            className="primary"
            onClick={() =>
              task(async () => {
                const result = await pushDesign(b, w.pending!.data);
                if (!result.pushed || result.sha !== w.pending!.data.sha) throw Error("远端未确认");
                close(result.sha);
              })
            }
          >
            推送至 origin/{w.pending.data.target}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (confirm("清除待推送记录？个人草稿保留，远端不变。")) close("");
            }}
          >
            放弃本次提交
          </button>
        </>
      ) : !changes.length ? (
        <p>该目录暂无待提交的设计。请先编辑或将草稿另存到仓库。</p>
      ) : (
        <>
          <label>
            目标分支（可新建或填写已有分支）
            <input disabled={busy || !!review} value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <div className="is-review">
            {changes.map((f) => (
              <label key={f.id} className="is-row">
                <input
                  type="checkbox"
                  checked={selected.includes(f.id)}
                  disabled={busy || !!review}
                  onChange={(e) => setSelected(e.target.checked ? [...selected, f.id] : selected.filter((i) => i !== f.id))}
                />
                {f.base && <Thumb art={f.base} width={96} />}
                {!f.removed && <Thumb art={f.art} width={96} />}
                {f.removed ? "删除 " : f.original ? "更新 " : "新增 "}
                {f.path}
              </label>
            ))}
          </div>
          <label className="is-row">
            <input type="checkbox" checked={web} disabled={busy || !!review} onChange={(e) => setWeb(e.target.checked)} />{" "}
            同时生成 exports/ 下的 WebP 成品
          </label>
          <label>
            提交说明
            <input value={msg} disabled={busy || !!review} onChange={(e) => setMsg(e.target.value)} />
          </label>
          {!review ? (
            <button disabled={busy || !items.length || !msg.trim() || !target} onClick={() => task(prepare)}>
              预览提交清单
            </button>
          ) : (
            <>
              {review.files.map((f) => (
                <code key={f.path}>
                  {!f.content ? "删除" : review.overwrites.has(f.path) ? "覆盖" : "新增"}　{f.path}　
                  {Math.round(((f.content?.length || 0) * 0.75) / 1024)} KB
                </code>
              ))}
              <div className="is-row">
                <button disabled={busy} onClick={() => setReview(undefined)}>
                  返回
                </button>
                <button className="primary" disabled={busy} onClick={() => task(commit)}>
                  <GitBranch />
                  确认提交所选
                </button>
              </div>
            </>
          )}
        </>
      )}
      {busy && <p>正在处理，请稍候…</p>}
      {error && <p className="is-error">{error}</p>}
    </div>
  );
}
