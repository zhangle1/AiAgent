import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFPageProxy } from "pdfjs-dist";

const gap = 24;
const inset = 12;

// Store only page dimensions. The visible canvases and one extra page on either side are mounted.
function pageAt(starts: number[], position: number) {
  let low = 0, high = starts.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= position) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function usePdfWindow(count: number, width: number, current: number, onChange: (page: number) => void) {
  const container = useRef<HTMLDivElement>(null);
  const [ratios, setRatios] = useState<Map<number, number>>(() => new Map());
  const [range, setRange] = useState({ first: current - 1, last: current - 1 });
  const starts = useMemo(() => {
    const offsets = [inset];
    for (let i = 0; i < count; i++) {
      const height = Math.floor(width * (ratios.get(i) ?? 1.35));
      offsets.push(offsets[i] + height + gap);
    }
    return offsets;
  }, [count, width, ratios]);

  const measure = useCallback((page: PDFPageProxy) => {
    const viewport = page.getViewport({ scale: 1 });
    const index = page.pageNumber - 1;
    const ratio = viewport.height / viewport.width;
    if (Number.isFinite(ratio) && ratio > 0)
      setRatios(old => old.get(index) === ratio ? old : new Map(old).set(index, ratio));
  }, []);

  const anchor = useRef({ index: current - 1, fraction: 0 });
  const refresh = useCallback(() => {
    const node = container.current;
    if (!node?.clientHeight || !count) return;
    const top = Math.max(0, node.scrollTop), bottom = top + node.clientHeight;
    const first = Math.max(0, pageAt(starts, top) - 1);
    const last = Math.min(count - 1, pageAt(starts, bottom) + 1);
    setRange(old => old.first === first && old.last === last ? old : { first, last });
    const index = pageAt(starts, top + inset);
    anchor.current = { index, fraction: (top + inset - starts[index]) / (starts[index+1] - starts[index]) };
    // Switch near the upper third, so a glimpse of the next sheet doesn't advance progress.
    const atEnd = top > 0 && bottom >= node.scrollHeight - 1;
    const probe = Math.min(180, node.clientHeight / 3, (starts[index+1] - starts[index]) / 2);
    const active = atEnd ? count - 1 : pageAt(starts, top + probe);
    onChange(active + 1);
  }, [count, starts, onChange]);

  useLayoutEffect(() => {
    const node = container.current;
    if (!node || !count) return;
    // Changing zoom and discovering the heights of earlier pages must not displace the line being read.
    function restore() {
      if (!node?.clientHeight) return;
      const { index, fraction } = anchor.current;
      node.scrollTop = starts[index] - inset + fraction * (starts[index+1] - starts[index]);
      refresh();
    }
    restore();
    const observer = new ResizeObserver(restore);
    observer.observe(node);
    return () => observer.disconnect();
  }, [count, starts, refresh]);

  function jump(page: number) {
    const node = container.current;
    if (!node || !Number.isInteger(page) || page < 1 || page > count) return;
    anchor.current = { index: page - 1, fraction: 0 };
    node.scrollTo(0, starts[page - 1] - inset);
    refresh();
  }

  const pages = [];
  for (let i = range.first; i <= range.last && i < count; i++)
    pages.push({ number: i + 1, top: starts[i], height: starts[i+1] - starts[i] - gap });
  // Even a short landscape sheet at the end can be aligned to the top when jumping by page number.
  const minHeight = count ? "calc(100cqh + " + (starts[count-1] - inset) + "px)" : undefined;
  return { container, pages, totalHeight: starts[count] - gap + inset, minHeight, jump, refresh, measure };
}
