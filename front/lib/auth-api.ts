export type AccountRole = "user" | "customer" | "admin";
export type AuthStatus = { authenticated: boolean; user_id?: string; username?: string; alias?: string | null; role?: AccountRole; is_admin?: boolean; registration_enabled?: boolean };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  } catch {
    throw new Error("后端 API 不可达，请确认 AiAgent.Backend 已在 5000 端口启动。");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : "请求失败，请稍后重试。");
  return payload as T;
}

export function getAuthStatus() { return request<AuthStatus>("/api/v1/auth/status"); }
export function login(username: string, password: string) { return request<{ ok: true }>("/api/v1/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }); }
export function register(username: string, password: string) { return request<{ ok: true }>("/api/v1/auth/register", { method: "POST", body: JSON.stringify({ username, password }) }); }
export function logout() { return request<{ ok: true }>("/api/v1/auth/logout", { method: "POST", body: "{}" }); }
export function changePassword(currentPassword: string, newPassword: string) { return request<{ ok: true }>("/api/v1/auth/change-password", { method: "POST", body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) }); }
