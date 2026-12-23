// Image generation can run longer than the generic rewrite proxy timeout.
export async function POST(request: Request) {
  const params = new URL(request.url).searchParams;
  const project = params.get("project") || "";
  const operation = params.get("operation") === "plan" ? "plan-cli" : "generate-cli";
  if (!/^\d+$/.test(project) || !request.headers.get("content-type")?.startsWith("application/json"))
    return Response.json({ message: "无效的图片请求" }, { status: 400 });
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of ["authorization", "cookie"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const backend = (process.env.NEXT_PUBLIC_AIAGENT_API_BASE_URL || "http://127.0.0.1:5000").replace(/\/$/, "");
  try {
    const options: RequestInit & { duplex: "half" } = {
      method: "POST", body: request.body, duplex: "half", headers, cache: "no-store", redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(255000)]),
    };
    // An older backend has /generate backed by an API key. Never send CLI work to it.
    const result = await fetch(backend + "/api/v1/image-studio/" + project + "/" + operation, options);
    if (result.status === 404) {
      await result.body?.cancel();
      return Response.json({ message: "后端尚未启用 Codex CLI 生图，请重新编译并启动 AiAgent 后端。" }, { status: 503 });
    }
    return new Response(result.body, {
      status: result.status,
      headers: { "cache-control": "no-store", "content-type": result.headers.get("content-type") || "application/json" },
    });
  } catch {
    return Response.json({ message: "生图请求中断，请检查后端连接。" }, { status: 502 });
  }
}
