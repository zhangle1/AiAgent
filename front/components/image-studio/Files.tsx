import { useEffect, useState } from "react";
import { ArrowUp, FilePlus2, Folder, FolderPlus, GitBranch, ImageIcon, RefreshCw, Upload } from "lucide-react";
import { tree, type Entry } from "@/lib/image-studio-api";
import { folder, join, sameRepo, short, type Artwork, type Sheet } from "./document";
import { Thumb } from "./Stage";
import type { Workspace } from "./storage";
export type Panel = "项目" | "素材" | "变更" | "Git";
export function Files({
  w,
  s,
  art,
  panel,
  repo,
  dir,
  setDir,
  dialog,
  openRepo,
  open,
  addFolder,
  importFile,
  action,
  compare,
  refresh,
}: {
  w: Workspace;
  s: Sheet;
  art: Artwork;
  panel: Panel;
  repo: string;
  dir: string;
  setDir: (v: string) => void;
  dialog: (v: "project" | "new" | "git" | "bind") => void;
  openRepo: (path: string, asLayer: boolean, refresh?: boolean) => void;
  open: (id: string) => void;
  addFolder: () => void;
  importFile: () => void;
  action: (cmd: string) => void;
  compare: () => void;
  refresh: () => void;
}) {
  const [rows, setRows] = useState<Entry[]>([]),
    [error, setError] = useState("");
  const b = w.binding,
    local = w.files.filter((f) => sameRepo(f.binding, b)),
    // The same directory can be opened as a root or beneath a different design root.
    // Navigation can surface either draft. Git actions keep the exact binding above.
    visible = b ? w.files.filter(f => f.binding?.project === b.project && f.binding.repo === b.repo &&
      f.binding.branch === b.branch && (!b.root || f.path.startsWith(b.root + "/"))) : local,
    current = visible.filter((f) => folder(f.path) === dir && !f.removed);
  useEffect(() => {
    setRows([]);
    setError("");
    if (!b) return;
    const controller = new AbortController();
    tree(b, dir, false, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setRows(r.entries);
      })
      .catch((e) => {
        if (!controller.signal.aborted && !w.folders.some((f) => sameRepo(f.binding, b) && f.path === dir))
          setError(e.message);
      });
    return () => controller.abort();
  }, [b, dir, w.folders]);
  const folders = new Set(rows.filter((x) => x.folder).map((x) => x.name));
  for (const path of [
    ...w.folders.filter((f) => sameRepo(f.binding, b)).map((f) => f.path),
    ...visible.map((f) => folder(f.path)),
  ]) {
    const prefix = dir ? dir + "/" : "";
    if (path.startsWith(prefix) && path !== dir) folders.add(path.slice(prefix.length).split("/")[0]);
  }
  const items = rows.filter(
    (x) => !x.folder && !visible.some((f) => f.original === join(dir, x.name) || f.path === join(dir, x.name)),
  );
  const only = panel === "素材";
  return (
    <div className="is-files">
      <div className="is-row is-head">
        <strong className="is-fill">{panel === "Git" ? "源代码管理" : panel === "项目" ? "项目文件" : panel}</strong>
        <button title="新建设计文件" onClick={() => dialog("new")}>
          <FilePlus2 />
        </button>
        <button title="新建文件夹" onClick={addFolder}>
          <FolderPlus />
        </button>
        {b && (
          <button title="更新远端基线" onClick={refresh}>
            <RefreshCw />
          </button>
        )}
      </div>
      <button className="is-repo" onClick={() => dialog("bind")}>
        <GitBranch />
        <span className="is-fill">{repo || "选择项目与代码库"}</span>
      </button>
      {panel === "项目" && (
        <div className="is-row is-workspaces">
          <select aria-label="切换设计文件" value={s.id} onChange={(e) => open(e.target.value)}>
            {w.files
              .filter((f) => !f.removed)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.binding ? f.binding.branch : "个人草稿"} · {f.path}
                </option>
              ))}
          </select>
          <button title="新建设计工程" onClick={() => dialog("project")}>
            <FolderPlus />
            工程
          </button>
        </div>
      )}
      {b && (
        <code>
          {b.branch} · {b.head.slice(0, 7)}
        </code>
      )}
      {panel === "Git" || panel === "变更" ? (
        <>
          <div className="is-filelist">
            {!local.some((f) => f.dirty) && <p>当前目录暂无修改</p>}
            {local
              .filter((x) => x.dirty)
              .map((f) => (
                <button className="is-change" key={f.id} disabled={!!f.removed} onClick={() => open(f.id)}>
                  <span>
                    {f.removed ? "删除" : f.base ? "修改" : "新增"}　{f.path}
                  </span>
                  <div className="is-row">
                    {f.base && <Thumb art={f.base} width={140} />}
                    {!f.removed && <Thumb art={f.art} width={140} />}
                  </div>
                </button>
              ))}
          </div>
          <button className="primary" onClick={() => dialog("git")}>
            {w.pending ? "继续推送" : b ? "提交所选…" : "绑定设计目录"}
          </button>
        </>
      ) : (
        <>
          <div className="is-row is-head">
            <button title="上级目录" disabled={dir === (b?.root || "")} onClick={() => setDir(folder(dir))}>
              <ArrowUp />
            </button>
            <small className="is-fill" title={dir}>
              /{dir || "个人草稿"}
            </small>
          </div>
          <div className="is-filelist">
            {error && <p className="is-error">{error}</p>}
            {[...folders].map((v) => (
              <button key={v} onClick={() => setDir(join(dir, v))}>
                <Folder />
                {v}
              </button>
            ))}
            {!only &&
              current.map((f) => (
                <button title={f.path} className={f.id === s.id ? "active" : ""} key={f.id} onClick={() => open(f.id)}>
                  <Thumb art={f.id === s.id ? art : f.art} width={60} />
                  <span className="is-fill">{short(f.path)}</span>
                  {f.pendingDesign && <small>待确认</small>}
                  {f.dirty && <i />}
                </button>
              ))}
            {items
              .filter((x) => !only || !x.name.endsWith(".json"))
              .map((x) => (
                <button title={x.name} key={x.name} onClick={() => openRepo(join(dir, x.name), only)}>
                  <ImageIcon />
                  <span className="is-fill">{x.name}</span>
                </button>
              ))}
            {!folders.size && !items.length && !current.length && <p>暂无文件。可新建画布或导入本地图像。</p>}
            {only && (
              <>
                <button onClick={importFile}>
                  <Upload />
                  本地图片置入图层
                </button>
                {s.art.layers
                  .filter((l) => l.src)
                  .map((l) => (
                    <button key={l.id} onClick={() => action("image:" + l.id)}>
                      <img src={l.src} alt="" />
                      {l.name} · 复制
                    </button>
                  ))}
              </>
            )}
          </div>
          {!only && (
            <div className="is-row is-wrap is-actions">
              {["重命名", "移动", "复制", "删除"].map((v) => (
                <button key={v} onClick={() => action(v)}>
                  {v}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <div className="is-section is-mini">
        <div className="is-row">
          <strong className="is-fill">当前稿</strong>
          <button disabled={!s.base} onClick={compare}>
            对比
          </button>
        </div>
        <Thumb art={art} />
      </div>
    </div>
  );
}
