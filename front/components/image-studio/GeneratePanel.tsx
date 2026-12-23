import { useEffect, useRef, useState } from "react";
import { ImagePlus, Layers, Sparkles, X } from "lucide-react";
import { blank, blocked, patchLayer, type Artwork, type Sheet } from "./document";
import { ImageSteps, stepLabel } from "./ImageSteps";
import type { ImageProgress } from "./generation";
import { expoArtwork } from "./expo";
import { aspect, checkComposition, compose, defaultPrompt, makePictures, readReference, type Mode, type Picture, type Size } from "./generation";

export function GeneratePanel({ s, project, chooseProject, disabled, insert, create }: {
  s: Sheet;
  project: number;
  chooseProject: () => void;
  disabled: boolean;
  insert: (art: Artwork, id: string) => void;
  create: (name: string, art: Artwork) => void;
}) {
  const [prompt, setPrompt] = useState(""), [mode, setMode] = useState<Mode>("layers");
  const [size, setSize] = useState<Size>(() => aspect(s.art.width, s.art.height));
  const [reference, setReference] = useState<HTMLImageElement>();
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [step, setStep] = useState<ImageProgress>();
  const [progress, setProgress] = useState(""), [error, setError] = useState("");
  const lastProject = useRef(project);
  useEffect(() => {
    if (lastProject.current && lastProject.current !== project) {
      operation.current?.abort();
      setPictures([]);
      setReference(undefined);
      setPrompt("");
      setError("");
    }
    lastProject.current = project;
  }, [project]);
  const operation = useRef<AbortController | null>(null);
  const preview = useRef<HTMLDialogElement>(null);
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const selected = s.art.layers.find(l => l.id === s.selected && l.kind === "image");
  const busy = !!progress;

  useEffect(() => () => operation.current?.abort(), []);
  async function run(message: string, action: (signal: AbortSignal) => Promise<void>) {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setStep(undefined);
    setProgress(message);
    setError("");
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "未能完成图片处理");
    } finally {
      if (controller === operation.current) {
        operation.current = null;
        setProgress("");
      }
    }
  }
  function loadReference(source: File | string) {
    void run("读取参考图…", async signal => {
      const image = await readReference(source);
      if (signal.aborted) return;
      setReference(image);
      setMode("layers");
      setSize(aspect(image.width, image.height));
      setPrompt(previous => previous || defaultPrompt);
      setPictures([]);
    });
  }
  function generate() {
    setPictures([]);
    void run("准备生图…", async signal => {
      for await (const picture of makePictures({
        project, prompt, mode, size, reference, signal, sheet: s,
        progress: event => { if (!signal.aborted) { setProgress(stepLabel(event)); setStep(event); } },
      })) {
        if (!signal.aborted) setPictures(old => [...old, picture]);
      }
    });
  }

  function showComposite() {
    const board = previewCanvas.current!;
    board.width = pictures[0].image.width;
    board.height = pictures[0].image.height;
    const ctx = board.getContext("2d")!;
    const art = compose(blank(board.width, board.height, ""), pictures);
    art.layers.forEach((l, i) => ctx.drawImage(pictures[i].image, l.x, l.y, l.w, l.h));
    preview.current?.showModal();
  }

  function apply(action: "insert" | "replace" | "new") {
    try {
      const first = pictures[0].image;
      const next = action === "replace" && selected
        ? patchLayer(s.art, selected.id, { src: first.src })
        : compose(action === "new" ? blank(first.width, first.height, "") : s.art, pictures);
      checkComposition(next, pictures);
      if (action === "new") create("AI 分层设计", next);
      else {
        const previous = new Set(s.art.layers.map(l => l.id));
        const lastAdded = next.layers.filter(l => !previous.has(l.id)).at(-1);
        insert(next, lastAdded?.id || s.selected);
      }
      setPictures([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法应用图片");
    }
  }

  return (
    <div className="is-generate">
      <div className="is-row">
        <strong className="is-fill">参考图与创意</strong>
        <small>Codex CLI · 内置生图</small>
      </div>
      <input hidden ref={upload} aria-label="上传参考图" type="file" accept="image/png,image/jpeg,image/webp"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) loadReference(file);
          e.target.value = "";
        }} />
      <div className="is-gen-reference">
        <button onClick={() => upload.current?.click()} disabled={busy}>
          {reference ? <img src={reference.src} alt="参考图" /> : <ImagePlus />}
          {reference ? "更换参考图" : "上传参考图"}
        </button>
        {reference ? <button title="移除参考图" disabled={busy} onClick={() => { setReference(undefined); setPictures([]); }}><X /></button>
          : selected?.src && <button disabled={busy} onClick={() => loadReference(selected.src)}>用选中图层</button>}
      </div>
      <textarea aria-label="生图提示词" maxLength={3600} placeholder="描述主体、场景和光线，例如云海上的蓝色玻璃城市，清晨逆光…"
        disabled={busy} value={prompt} onChange={e => setPrompt(e.target.value)} />
      <div className="is-row">
        <select aria-label="生图模式" value={mode} disabled={busy} onChange={e => setMode(e.target.value as Mode)}>
          <option value="layers">智能分层</option>
          <option value="single">单张图片</option>
          <option value="cutout">透明素材</option>
        </select>
        <select aria-label="生图尺寸" value={size} disabled={busy} onChange={e => setSize(e.target.value as Size)}>
          <option value="1024x1536">竖版 2∶3</option>
          <option value="1024x1024">方形 1∶1</option>
          <option value="1536x1024">横版 3∶2</option>
        </select>
      </div>
      <small>{mode === "layers" ? "Codex 规划图层数量，再逐层生成。" : "调用一次 Codex。"}
        {reference && "参考图会随请求发送给 Codex。"}使用后端 ChatGPT 账号的 Codex 额度，确认后才会加入画布。</small>
      {busy ? <div className="is-row"><span className="is-fill" role="status">{progress}</span>
        <button onClick={() => operation.current?.abort()}>取消</button></div>
        : project ? <button className="primary" disabled={!prompt.trim()} onClick={generate}><Sparkles />生成预览</button>
          : <button className="primary" onClick={chooseProject}>选择项目后生图</button>}
      {step && (busy || pictures.length > 0 || error) &&
        <ImageSteps step={busy || step.stage !== "compose" ? step : undefined} report={step.report}
          compact={!busy && step.stage === "compose"} stopped={!busy && step.stage !== "compose" ? error ? "生成失败" : "已停止" : undefined} />}
      {error && <div role="alert">{error}</div>}
      {!!pictures.length && <>
        <div className="is-row">
          <strong className="is-fill">{busy ? "已生成素材" : step?.stage !== "compose" ? "部分素材 · 未合成" : "待确认素材"}</strong>
          <button onClick={showComposite}>{pictures.length > 1 ? "查看合成效果" : "查看大图"}</button>
        </div>
        <dialog ref={preview} className="is-gen-dialog" onClick={() => preview.current?.close()}>
          <canvas ref={previewCanvas} aria-label="生图合成预览" />
          <button autoFocus>关闭预览</button>
        </dialog>
        <div className="is-gen-grid">
          {pictures.map((p, i) => <figure key={i}><img src={p.image.src} alt={p.name} /><figcaption>{p.name}</figcaption></figure>)}
        </div>
        {!busy && <>
          {pictures[0].background && <small>整组加入时放在已有图片上方，保留上方文字。</small>}
          <button className="primary" disabled={disabled} onClick={() => apply("insert")}>加入当前画布 · {pictures.length} 层</button>
          <button disabled={disabled} onClick={() => apply("new")}>按生成尺寸新建设计</button>
          {pictures.length === 1 && selected && <button disabled={disabled || blocked(s.art, selected)}
            onClick={() => apply("replace")}>替换选中图片 · {selected.name}</button>}
          {disabled && <small>请先结束对比或处理待确认提案。</small>}
        </>}
      </>}
      <div className="is-gen-example">
        <img alt="" src="/image-studio/expo/island.png" loading="lazy" />
        <div>
          <strong>智算夯基 · 时代之擎</strong>
          <small>6 张独立图片 · 5 个文字层</small>
          <button disabled={busy} onClick={() => void run("正在载入分层海报…", async signal => {
            const art = await expoArtwork(signal);
            if (!signal.aborted) create("智算夯基", art);
          })}><Layers />打开分层海报</button>
        </div>
      </div>
    </div>
  );
}
