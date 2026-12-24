import type { ReadingBook, ReadingProgress } from "./reading-types";

const root = "/api/v1/reading/books";
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(root + path, { cache: "no-store", ...init });
  if (response.ok) return await response.json();
  const error = await response.json().catch(() => null);
  if (response.status === 413) throw new Error("PDF 超过上传限制。");
  throw new Error(error?.message || (response.status === 404 ? "未找到这本书。" : "书架请求失败，请重试。"));
}

export const listBooks = (signal: AbortSignal) => request<ReadingBook[]>("", { signal });
export const getBook = (id: string, signal: AbortSignal) => request<ReadingBook>("/" + id, { signal });
export const pdfUrl = (id: string) => root + "/" + id + "/pdf";
export const maxBookMB = 300;

// XHR reports upload progress separately from the time spent validating the PDF.
export function importBook(body: FormData, signal: AbortSignal, progress: (value: number) => void) {
  return new Promise<ReadingBook>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    xhr.open("POST", root);
    xhr.responseType = "json";
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) progress(Math.floor(event.loaded * 100 / event.total));
    };
    xhr.upload.onload = () => progress(100);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.id) resolve(xhr.response);
      else if (xhr.status === 413) reject(new Error("服务器拒绝了此文件，请检查上传大小限制。"));
      else reject(new Error(xhr.response?.message || `导入失败（HTTP ${xhr.status}），请重试。`));
    };
    xhr.onabort = () => reject(signal.reason);
    xhr.onerror = () => reject(new Error("上传连接中断，请检查网络后重试。"));
    signal.addEventListener("abort", cancel, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", cancel);
    xhr.send(body);
  });
}

export const savePage = (id: string, page: number, revision: number) =>
  request<ReadingProgress>("/" + id + "/progress", {
    method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page, revision }),
  });
