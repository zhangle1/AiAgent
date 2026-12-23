import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, Paperclip, Plus, Square, X } from "lucide-react";
import { useChatStreams } from "@/components/chat/ChatStreamProvider";
import { createSession, getSession, listSessions, type SessionSummary, type SessionMessage } from "@/lib/session-api";
import { getCodexModelPolicy, type CodexModelPolicy } from "@/lib/agent-provider-api";
import { getKnowledgeBases } from "@/lib/knowledge-api";
import { uploadChatImage } from "@/lib/chat-api";
import type { KnowledgeBase } from "@/lib/knowledge-types";
import { blocked, DesignError, designPrompt, priorDesignSource, previewOnSheet, projectReply, short, type Sheet, type Proposal } from "./document";
import { canvas, downloadArt, paint, toBlob } from "./render";
import { aspect, defaultPrompt, hasTransparency, imageProposal, makePictures, readReference, redrawProposal, splitDesignCopy, type Picture } from "./generation";
import { ImageSteps, stepLabel } from "./ImageSteps";
import type { ImageProgress } from "./generation";
import { Thumb } from "./Stage";

type Run = { id: string; session: string; source: Sheet; question: string; ref: boolean; savedAnswer?: string; editSummary?: string };
function clean(v: string) {
  return v
    .replace(/^【坤伴图像设计】[\s\S]*?\n用户需求：/, "")
    .replace(/\x60{3}[ \t]*(kbdesign|jsonl?)[\s\S]*?(\x60{3}|$)/gi, "")
    .trim();
}
export function DesignChat({
  redraw,
  clearRedraw,
  owner,
  project,
  name,
  s,
  open,
  chooseProject,
  onPreview,
  remember,
  saveCopy,
  apply,
  locate,
  notice,
  onUnread,
}: {
  redraw?: { sheet: string; layer: string };
  clearRedraw: () => void;
  owner: string;
  project: number;
  name: string;
  s: Sheet;
  open: boolean;
  chooseProject: () => void;
  onPreview: (p: Proposal | null) => void;
  remember: (sheet: string, session: string, proposal?: Proposal | null) => void;
  saveCopy: (p: Proposal) => void;
  apply: (p: Proposal) => void;
  locate: (id: string) => void;
  notice: (msg: string) => void;
  onUnread: () => void;
}) {
  const { streams, startStream, cancelStream, markSessionViewed } = useChatStreams();
  const pending = s.pendingDesign?.project === project && s.pendingDesign.proposal.sheet === s.id
    ? s.pendingDesign : undefined;
  const savedSession = s.chat?.project === project ? s.chat.session : pending?.session;
  const [sessions, setSessions] = useState<SessionSummary[]>([]),
    [id, setId] = useState(savedSession || ""),
    [messages, setMessages] = useState<SessionMessage[]>([]);
  const imageTurns = s.imageTurns?.filter(turn => turn.project === project && turn.session === id);
  const [query, setQuery] = useState(""),
    [text, setText] = useState(""),
    [run, setRun] = useState<Run>(),
    [busy, setBusy] = useState(false);
  const [policy, setPolicy] = useState<CodexModelPolicy>(),
    [model, setModel] = useState(""),
    [effort, setEffort] = useState("");
  const [knowledge, setKnowledge] = useState<KnowledgeBase[]>([]),
    [kb, setKb] = useState("");
  const [pic, setPic] = useState(false),
    [file, setFile] = useState<File>(),
    [ref, setRef] = useState(true),
    [origin, setOrigin] = useState("");
  const [decision, setDecision] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [imageMode, setImageMode] = useState<"" | "auto" | "layers" | "single" | "redraw">("auto");
  const auto = imageMode === "auto";
  const forceImage = !!imageMode && !auto;
  const [step, setStep] = useState<ImageProgress>();
  const [stopped, setStopped] = useState("");
  const [progress, setProgress] = useState("");
  const imageJob = useRef<AbortController | null>(null);
  const latestSheet = useRef(s);
  latestSheet.current = s;
  useEffect(() => {
    setStep(undefined);
    setStopped("");
    return () => imageJob.current?.abort();
  }, [s.id, project, id]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null),
    alive = useRef(true),
    notified = useRef("");
  const pointerKey = "kunbuddy:design-command:" + owner + ":" + project;
  const activeSheet = useRef(s.id);
  // The app-level stream provider owns recovery. Reconnect only to an existing matching turn.
  useEffect(() => {
    if (!project || run || pending) return;
    try {
      const ptr = JSON.parse(sessionStorage.getItem(pointerKey) || "null");
      if (!ptr || ptr.sheet !== s.id || ptr.revision !== s.revision || ptr.session !== streams[ptr.id]?.sessionId) return;
      setId(ptr.session);
      setRun({ id: ptr.id, source: s, ref: true, session: ptr.session, question: "已恢复设计请求" });
    } catch {}
  }, [streams, run, project, pointerKey, s, pending]);
  useEffect(() => {
    if (run && decision)
      try {
        sessionStorage.removeItem(pointerKey);
      } catch {}
  }, [run, decision, pointerKey]);
  const previous = useMemo(() => {
    const reply = messages.at(-1),
      request = messages.at(-2);
    if (
      run ||
      pending?.session === id ||
      loading ||
      !id ||
      reply?.role !== "assistant" ||
      request?.role !== "user" ||
      !/\x60{3}[ \t]*(kbdesign|jsonl?)\s/i.test(reply.content)
    )
      return;
    const source = priorDesignSource(s, request.content);
    if (!source) return;
    return {
      id: "history-" + reply.id,
      session: id,
      source,
      question: clean(request.content),
      ref: true,
      savedAnswer: reply.content,
    };
  }, [id, messages, s, run, loading, pending]);
  const stream = run && !run.savedAnswer ? streams[run.id] : undefined;
  const answer = useMemo(
    () =>
      run?.savedAnswer ||
      stream?.events
        .slice()
        .reverse()
        .find((e) => (e.type === "done" || e.type === "completed") && e.content?.trim())?.content ||
      stream?.events
        .filter((e) => e.type === "content")
        .map((e) => e.content)
        .join("") ||
      "",
    [stream, run?.savedAnswer],
  );
  const done = !!run?.savedAnswer || stream?.status === "done",
    streaming = stream?.status === "streaming";
  const applied = useRef<Proposal | null>(null);
  useEffect(() => {
    if (activeSheet.current === s.id || streaming || busy) return;
    activeSheet.current = s.id;
    if (run && run.source.id !== s.id) setRun(undefined);
    setDecision("");
    applied.current = null;
    if (savedSession !== undefined && savedSession !== id) {
      setId(savedSession);
      setMessages([]);
      setLoading(false);
    }
  }, [s.id, savedSession, streaming, busy, run, id]);
  const parsed = useMemo(() => {
    if (!run || !run.ref || decision || (!streaming && !done)) return null;
    try {
      return { result: projectReply(run.source.art, answer, done) };
    } catch (e) {
      return done ? { error: e instanceof DesignError ? e.message : "无法校验设计提案" } : null;
    }
  }, [answer, run, streaming, done, decision]);
  const generated = useMemo(() => run && parsed?.result
    ? { ...parsed.result, sheet: run.source.id, revision: run.source.revision, done,
        base: run.savedAnswer ? undefined : run.source.art }
    : null, [run, parsed, done]);
  const stored = useRef("");
  useEffect(() => {
    if (!run || !generated?.done || stored.current === run.id) return;
    stored.current = run.id;
    remember(generated.sheet, run.session, generated);
    try { sessionStorage.removeItem(pointerKey); } catch {}
  }, [generated, run, remember, pointerKey]);
  const candidate: Proposal | null = run ? generated : !decision && pending?.session === id ? pending.proposal : null;
  const proposal = useMemo(() => candidate ? previewOnSheet(s, candidate) : null, [candidate, s]);
  const stale = candidate?.sheet === s.id && !proposal;
  function discard() {
    remember(s.id, id, null);
    setDecision("已取消提案");
    onPreview(null);
  }
  useEffect(() => {
    if (applied.current?.sheet === s.id && applied.current.art === s.art && !decision) {
      setDecision("已应用到设计文件，可撤销");
      applied.current = null;
      onPreview(null);
      return;
    }
    if (proposal) applied.current = proposal;
    onPreview(proposal);
  }, [proposal, onPreview, s.id, s.art, decision]);
  useEffect(() => {
    if (open && id) markSessionViewed(id);
  }, [open, id, markSessionViewed]);
  useEffect(() => {
    if (run && done && notified.current !== run.id) {
      notified.current = run.id;
      if (!open) onUnread();
    }
  }, [done, open, run, onUnread]);
  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    if (project) {
      listSessions(abort.signal)
        .then((rows) => setSessions(rows.filter((x) => x.project_id === project)))
        .catch(() => {});
      getCodexModelPolicy()
        .then((p) => {
          setPolicy(p);
          setModel(p.default_model_id);
          setEffort(p.default_reasoning_effort);
        })
        .catch(() => {});
      getKnowledgeBases()
        .then(setKnowledge)
        .catch(() => {});
    }
    return () => {
      alive.current = false;
      abort.abort();
    };
  }, [project]);
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    setLoading(true);
    getSession(id, { signal: abort.signal })
      .then((x) => {
        if (!abort.signal.aborted && x.project_id === project) setMessages(x.messages);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("会话加载失败");
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [id, project]);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [answer, messages, open, run, progress, candidate, decision, s.imageTurns]);
  function switchTo(v: string) {
    if (text && !confirm("切换会话将清空未发送的内容，继续吗？")) return;
    if (v === id && v) return;
    try {
      sessionStorage.removeItem(pointerKey);
    } catch {}
    applied.current = null;
    stored.current = "";
    remember(s.id, v);
    setId(v);
    setRun(undefined);
    setMessages([]);
    setText("");
    setOrigin("");
    setFile(undefined);
    setImageMode("auto");
    setPic(false);
    setDecision("");
    setError("");
    onPreview(null);
  }
  const current = policy?.models.find((m) => m.id === model);
  const target = s.art.layers.find(l => l.id === s.selected && l.kind === "image" && l.src);
  const canRedraw = !!target && !blocked(s.art, target);
  const isRedraw = imageMode === "redraw";
  useEffect(() => {
    if (!redraw || !project) return;
    clearRedraw();
    if (redraw.sheet !== s.id || redraw.layer !== s.selected || !canRedraw || busy || streaming) return;
    setOrigin(s.id);
    setImageMode("redraw");
    setFile(undefined);
    setPic(false);
    setError("");
    composer.current?.focus();
  }, [redraw, project]);
  useEffect(() => {
    if (isRedraw && !canRedraw && !busy) setImageMode("auto");
  }, [isRedraw, canRedraw, busy]);
  async function generateInChat() {
    if (imageJob.current || !imageMode) return;
    if (!auto && (pending || proposal)) return setError("请先保存或取消上一轮提案，再生成新图。");
    if (origin && origin !== s.id) return setError("已切换画布，请先确认文件引用");
    if (isRedraw && !canRedraw) return setError("请选中一个未锁定的图片图层。");
    const prompt = text.trim() || defaultPrompt;
    const original = isRedraw ? target : undefined;
    const codexModelId = current?.is_builtin ? current.id : undefined;
    const controller = new AbortController();
    imageJob.current = controller;
    const { signal } = controller;
    setError("");
    setBusy(true);
    setStep(undefined);
    setStopped("");
    setProgress(file || original || pic ? "正在读取参考图…" : "读取设计要求与画布尺寸…");
    try {
      const reference = original ? await readReference(original.src)
        : file ? await readReference(file) : pic ? await readReference(await canvasFile()) : undefined;
      const size = reference ? aspect(reference.width, reference.height) : aspect(s.art.width, s.art.height);
      const images: Picture[] = [];
      const mode = imageMode === "redraw" ? (reference && hasTransparency(reference) ? "cutout" : "single") : imageMode;
      const { visual, copy } = splitDesignCopy(prompt);
      const keepType = !file && pic && s.art.layers.some(l => l.kind === "text");
      const task = original ? "只重绘所给的图片图层，保持原始宽高比、构图、透明区域和主体位置。" + prompt
        : visual + (keepType ? "当前画布上已有独立文字层，不要把原有文字绘制进图片。" : "");
      let lastStep: ImageProgress | undefined;
      for await (const image of makePictures({
        project, prompt: task, planningPrompt: prompt, mode, size, reference, signal, sheet: s, chat: true, codexModelId,
        separateText: !!copy.length || keepType, extraLayers: copy.length, includeContext: ref,
        progress: event => {
          if (signal.aborted) return;
          lastStep = event;
          setStep(event);
          setProgress(stepLabel(event));
        },
      })) images.push(image);
      signal.throwIfAborted();
      const current = latestSheet.current;
      if (current.id !== s.id || !alive.current) return;
      if (lastStep?.stage === "edit") return { summary: lastStep.report?.summary };
      if (!images.length) throw Error("未收到可用图片，当前稿未修改。");
      const next = original ? redrawProposal(current, original, images[0], prompt) : imageProposal(current, images, prompt, copy);
      next.imageReport = lastStep?.report;
      setStep(undefined);
      if (current.revision !== s.revision) next.merged = true;
      applied.current = null;
      setRun(undefined);
      setDecision("");
      remember(s.id, id, next);
      setText("");
      setOrigin("");
      setFile(undefined);
      setImageMode("auto");
      setPic(false);
      if (!open) onUnread();
    } catch (e) {
      if (latestSheet.current.id === s.id && alive.current) {
        setStopped(signal.aborted ? "已停止，未修改画布" : "未完成，已保留当前稿");
        if (!signal.aborted) setError(e instanceof Error ? e.message : "生成失败，当前稿未修改。");
      }
    } finally {
      if (imageJob.current === controller) {
        imageJob.current = null;
        setProgress("");
        setBusy(false);
      }
    }
  }
  async function canvasFile() {
    const scale = Math.min(1, 1200 / Math.max(s.art.width, s.art.height));
    const c = canvas(Math.max(1, Math.round(s.art.width * scale)), Math.max(1, Math.round(s.art.height * scale)));
    paint(c, s.art);
    return new File([await toBlob(c)], "preview.png", { type: "image/png" });
  }
  async function send() {
    if (!project || busy || streaming || loading) return;
    if (!text.trim() && !(imageMode && file)) return;
    if (origin && origin !== s.id && (ref || pic)) {
      setError("已切换画布，请重新确认文件引用");
      return;
    }
    if (!forceImage && (proposal || pending) && !confirm("放弃此文件当前的未应用提案，继续发送？")) return;
    let editSummary: string | undefined;
    if (imageMode) {
      const edit = await generateInChat();
      if (!edit || !text.trim()) return;
      editSummary = edit.summary;
    }
    setStep(undefined);
    setStopped("");
    setBusy(true);
    setError("");
    try {
      const question = text.trim(),
        source = s;
      let session = id;
      if (!session) {
        const row = await createSession({ project_id: project, title: question.slice(0, 45) });
        if (!alive.current) return;
        session = row.id;
        setSessions((rows) => [row, ...rows.filter((r) => r.id !== row.id)]);
        setId(row.id);
      }
      const attachments: string[] = [];
      if (pic) attachments.push((await uploadChatImage(await canvasFile())).id);
      if (file) attachments.push((await uploadChatImage(file)).id);
      if (!alive.current) return;
      const message = designPrompt(source, ref) + "\n用户需求：" + question;
      const command = startStream({
        session_id: session,
        code_project_id: project,
        message,
        mode: "chat",
        agent: "codex",
        codex_sandbox_mode: "read-only",
        codex_model_id: model || undefined,
        codex_reasoning_effort: current?.supports_reasoning_effort ? effort || undefined : undefined,
        knowledge_base_names: kb ? [kb] : [],
        attachment_ids: attachments,
      });
      if (run && !run.savedAnswer)
        setMessages((m) => [
          ...m,
          ...[
            { role: "user" as const, content: run.question },
            { role: "assistant" as const, content: answer || stream?.errorMessage || "已停止" },
          ].map((x, i) => ({ ...x, id: -Date.now() - i, created_at: new Date().toISOString() })),
        ]);
      try {
        if (ref)
          sessionStorage.setItem(pointerKey, JSON.stringify({ session, id: command, sheet: s.id, revision: s.revision }));
        else sessionStorage.removeItem(pointerKey);
      } catch {}
      applied.current = null;
      remember(source.id, session, null);
      setRun({ id: command, session, source, question, ref, editSummary });
      setDecision("");
      setText("");
      setFile(undefined);
      setPic(false);
      setOrigin("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!project)
    return (
      <div className="is-empty">
        <strong>项目会话</strong>
        <p>选择坤伴项目后，即可引用画布和图层，继续已有会话或开始新设计。</p>
        <button className="primary" onClick={chooseProject}>
          选择项目
        </button>
      </div>
    );
  return (
    <div className="is-conversation">
      <div className="is-row is-head">
        <strong className="is-fill">{name}</strong>
        <button title="新建会话" onClick={() => switchTo("")} disabled={busy || streaming}>
          <Plus />
          新会话
        </button>
      </div>
      <div className="is-row is-search">
        <input aria-label="搜索项目会话" placeholder="搜索会话" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="项目会话" value={id} disabled={busy || streaming} onChange={(e) => switchTo(e.target.value)}>
          <option value="">新会话</option>
          {sessions
            .filter((r) => r.id === id || r.title.includes(query))
            .map((r) => (
              <option value={r.id} key={r.id}>
                {r.title}
              </option>
            ))}
        </select>
      </div>
      <div ref={feed} className="is-messages">
        {loading ? (
          <p>正在读取会话…</p>
        ) : (
          !messages.length && !imageTurns?.length && !candidate && !progress && !decision &&
          !run && (
            <>
              <b>设计助手</b>
              <p>直接描述画面或要修改的地方。智能创作会按需生图和分层，保存后可逐层调整。也可以附上参考图。</p>
              {["设计一张极简的蓝色科技海报，标题为「连接未来」", "将选中的标题上移 24 像素，文字改为白色"].map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    setOrigin(s.id);
                    setImageMode("auto");
                    setText(v);
                  }}
                >
                  {v}
                </button>
              ))}
            </>
          )
        )}
        {messages.map((m) => (
          <div key={m.id} className={"is-msg " + m.role}>
            {clean(m.content) || "历史设计提案"}
          </div>
        ))}
        {imageTurns?.map(turn => <div key={turn.revision}>
          <div className="is-msg user">{turn.prompt}</div>
          <div className="is-msg">已完成 {turn.count} 项图层操作 · 本机版本 {turn.revision}</div>
          <ImageSteps report={turn.report} compact />
        </div>)}
        {!!imageTurns?.length && !candidate && !busy && !streaming && !file &&
          <button onClick={() => {
            setOrigin(s.id);
            setPic(true);
            setImageMode("layers");
            composer.current?.focus();
          }}>用当前画布继续生图</button>}
        {previous && (
          <button disabled={busy} onClick={() => {
            stored.current = "";
            setDecision("");
            setRun(previous);
          }}>
            {previous.source.revision === s.revision ? "重新预览上次提案" : "找回旧版提案（仅另存）"}
          </button>
        )}
        {run && !run.savedAnswer && (
          <>
            <div className="is-msg user">{run.question}</div>
            <div className="is-msg">
              {clean(answer) ||
                (streaming ? "正在设计…" : stream?.status === "stopped" ? "已停止" : done ? "已收到方案" : "")}
            </div>
          </>
        )}
        {stream?.status === "error" && <p className="is-error">{stream.errorMessage || "执行失败，未修改文件"}</p>}
        {run && done && parsed && !parsed.result && !stale && s.id === run.source.id && (
          <>
            {parsed.error ? (
              <p className="is-error" role="alert">
                {parsed.error}。未应用修改。
              </p>
            ) : (
              <p>本次回复没有可预览的图层。</p>
            )}
            <button
              disabled={busy || !!text.trim()}
              onClick={() => {
                setOrigin(s.id);
                setRef(true);
                setText(
                  `请重新绘制上次要求的画面。上次${parsed.error || "只返回了文字"}。保留锁定层，用简单图形给出完整的 kbdesign 提案。\n${run.question}`,
                );
              }}
            >
              填入重试要求
            </button>
          </>
        )}
        {decision && <p>{decision}</p>}
        {pending && pending.session !== id && !streaming && (
          <button disabled={busy} onClick={() => switchTo(pending.session)}>打开此文件已保存的提案</button>
        )}
        {progress && (
          <>
            <div className="is-msg user">{text.trim() || defaultPrompt}</div>
            {step ? <ImageSteps step={step} /> : <div className="is-msg" role="status">{progress}</div>}
          </>
        )}
        {!progress && stopped && <ImageSteps step={step} stopped={stopped} />}
        {!progress && run?.editSummary && <>
          <small>{run.editSummary}</small>
          {streaming && <div role="status">正在编辑画布 · 已解析 {proposal?.count || 0} 项图层操作</div>}
        </>}
        {candidate?.imagePrompt && <div className="is-msg user">{candidate.imagePrompt}</div>}
        {candidate &&
          (proposal ? (
            <div className="is-offer">
              <ImageSteps report={proposal.imageReport} compact />
              {proposal.imagePrompt && <p>已合成到画布预览，点击保存即可保留本轮图层。</p>}
              <b>
                {proposal.merged ? "已合并手动修改" : proposal.imagePrompt ? "AI 成图" : proposal.done ? "修改提案" : "实时预览"} · {proposal.count} 项
              </b>
              <Thumb art={proposal.art} />
              {proposal.imagePrompt && proposal.art.layers.filter(l => l.kind === "text" && !s.art.layers.some(old => old.id === l.id))
                .map(l => <p key={l.id}>可编辑文字 · {l.text}</p>)}
              {proposal.imagePrompt && <div className="is-gen-grid">
                {proposal.art.layers.filter(l => l.src && !s.art.layers.some(old => old.id === l.id && old.src === l.src)).map(l =>
                  <figure key={l.id}><img src={l.src} alt={l.name} /><figcaption>{l.name}</figcaption></figure>)}
              </div>}
              <div className="is-row">
                <button
                  className="primary"
                  disabled={!proposal.done}
                  onClick={() => {
                    apply(proposal);
                    setDecision("已应用到设计文件，可撤销");
                  }}
                >
                  <Check />
                  应用修改
                </button>
                {proposal.imagePrompt && <button onClick={() => {
                  apply(proposal);
                  setDecision("已应用到设计文件，可撤销");
                  void downloadArt(proposal.art, short(s.path), "png").catch(() => notice("导出失败，请重新导出 PNG"));
                }}>保存并下载 PNG</button>}
                <button onClick={discard}>取消</button>
              </div>
            </div>
          ) : stale ? (
            <div className="is-offer">
              <p>文件已修改，无法安全合并。已保留当前稿，可将原提案另存为新稿。</p>
              <Thumb art={candidate.art} />
              <div className="is-row">
                <button className="primary" disabled={!candidate.done} onClick={() => saveCopy(candidate)}>提案另存为新稿</button>
                <button onClick={discard}>取消</button>
              </div>
            </div>
          ) : (
            run && <button onClick={() => locate(run.source.id)}>回到 {short(run.source.path)} 查看</button>
          ))}
      </div>
      {error && (
        <p className="is-error" onClick={() => setError("")}>
          {error}
        </p>
      )}
      <div className="is-prompt">
        <div className="is-row">
          <select aria-label="聊天创作模式" value={imageMode} disabled={busy || streaming}
            onChange={e => {
              if (e.target.value === "redraw") { setFile(undefined); setPic(false); setOrigin(s.id); }
              setImageMode(e.target.value as typeof imageMode);
            }}>
            <option value="auto">智能创作</option>
            <option value="">聊天编辑</option>
            <option value="layers">智能分层</option>
            <option value="single">单张成图 · 1 次</option>
            {canRedraw && <option value="redraw">重绘选中层 · 1 次</option>}
          </select>
          {imageMode && <small>Codex CLI · 使用账号额度</small>}
        </div>
        {isRedraw ? <small>将「{target?.name}」发给 Codex 重绘。保留位置、叠放顺序和其他图层。</small>
          : auto ? <small>自动判断编辑或生图，无需参考图。</small> : imageMode && <small>{(file || pic) && ("发送时将" + (file ? "参考图" : "当前画布") + "交给 Codex。")}
            {imageMode === "layers" && "根据画面需要自动规划图层数量。"}</small>}
        {origin && origin !== s.id ? (
          <button
            onClick={() => {
              setOrigin(s.id);
              setError("");
            }}
          >
            改为引用当前图
          </button>
        ) : forceImage ? null : (
          <button title="切换文件引用" className={ref ? "active" : ""} onClick={() => setRef(!ref)}>
            {ref
              ? short(s.path) + " / " + (s.art.layers.find((l) => l.id === s.selected)?.name || "画布") + " ×"
              : "＋ 引用当前稿"}
          </button>
        )}
        <textarea
          ref={composer}
          aria-label="设计要求"
          disabled={!!progress}
          value={text}
          onChange={(e) => {
            if (!text) setOrigin(s.id);
            setText(e.target.value);
          }}
          placeholder={auto ? "描述想要的画面或要修改的图层…" : isRedraw ? "描述选中层要改的细节，例如将机尾改为青蓝色…" : imageMode ? "描述画面。输入 标题为「连接未来」可生成独立文字层…" : "描述想要的修改…"}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="is-row is-wrap">
          <label title="附图片">
            <Paperclip />
            <input
              type="file"
              hidden
              disabled={busy || streaming}
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                if (!e.target.files?.[0]) return;
                setOrigin(s.id);
                setImageMode("layers");
                setFile(e.target.files[0]);
                e.target.value = "";
              }}
            />
          </label>
          {file && (
            <button disabled={busy} onClick={() => { setFile(undefined); setImageMode("auto"); }}>
              {file.name.slice(0, 10)}
              <X />
            </button>
          )}
          <label>
            <input
              type="checkbox"
              checked={imageMode && file ? false : pic}
              disabled={busy || isRedraw || (imageMode ? !!file : current?.image_input === "none")}
              onChange={(e) => setPic(e.target.checked)}
            />{" "}
            附预览图
          </label>
          {!forceImage && <select aria-label="知识目录" value={kb} onChange={(e) => setKb(e.target.value)}>
            <option value="">知识目录</option>
            {knowledge.map((k) => (
              <option key={k.id} value={k.name}>
                {k.display_name || k.name}
              </option>
            ))}
          </select>}
        </div>
        <div className="is-row">
          {forceImage ? <select aria-label="生图 Codex 模型" className="is-fill"
            value={current?.is_builtin ? current.id : ""} disabled={busy || !policy?.allow_chat_model_override}
            onChange={e => { setModel(e.target.value); setEffort(""); }}>
            {!current?.is_builtin && <option value="" disabled>Codex CLI · 默认模型</option>}
            {policy?.models.filter(m => m.is_builtin && (policy.allowed_model_ids.includes(m.id) || m.id === policy.default_model_id))
              .map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select> : <select
            className="is-fill"
            aria-label="选择模型"
            disabled={!policy?.allow_chat_model_override}
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setEffort("");
            }}
          >
            {!policy && <option>Codex 默认</option>}
            {policy?.models
              .filter((m) => policy.allowed_model_ids.includes(m.id) || m.id === policy.default_model_id)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>}
          {!forceImage && current?.supports_reasoning_effort && (
            <select
              aria-label="推理"
              value={effort}
              disabled={!policy?.allow_chat_reasoning_effort_override}
              onChange={(e) => setEffort(e.target.value)}
            >
              <option value="">默认</option>
              {current.reasoning_efforts
                .filter((x) => policy?.allowed_reasoning_efforts.includes(x))
                .map((v) => (
                  <option key={v}>{v}</option>
                ))}
            </select>
          )}
          {streaming ? (
            <button onClick={() => void cancelStream(stream.id).catch((e) => notice(e.message))}>
              <Square />
              停止
            </button>
          ) : (
            progress ? <button onClick={() => imageJob.current?.abort()}><Square />停止生图</button> :
            <button aria-label={forceImage ? "发送并生图" : "发送要求"} className="primary" onClick={() => void send()}
              disabled={busy || (!text.trim() && !(imageMode && file)) || loading}>
              {forceImage ? "发送并生图" : <ArrowUp />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
