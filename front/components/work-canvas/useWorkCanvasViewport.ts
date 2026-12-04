import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type CanvasViewport = { left: number; top: number; width: number; height: number };
export type CanvasBounds = { left: number; top: number; right: number; bottom: number };
type View = { zoom: number; left: number; top: number };

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2;
const initialView: View = { zoom: 1, left: 0, top: 0 };
const emptyViewport: CanvasViewport = { left: 0, top: 0, width: 0, height: 0 };

function scenePadding(area: HTMLElement, width: number, height: number, zoom: number) {
  return { x: Math.max(0, (area.clientWidth - width * zoom) / 2), y: Math.max(0, (area.clientHeight - height * zoom) / 2) };
}

function readView(id: string): View {
  try {
    const saved = JSON.parse(sessionStorage.getItem(`work-canvas:view:${id}`) ?? "null") as Partial<View> | null;
    if (saved && typeof saved.zoom === "number" && Number.isFinite(saved.zoom) && saved.zoom >= 0.001 && saved.zoom <= MAX_ZOOM &&
      typeof saved.left === "number" && Number.isFinite(saved.left) && typeof saved.top === "number" && Number.isFinite(saved.top)) {
      return { zoom: saved.zoom, left: saved.left, top: saved.top };
    }
  } catch { /* Browser storage may be unavailable. */ }
  return initialView;
}

export function useWorkCanvasViewport(canvasId: string | undefined, world: CanvasBounds) {
  const areaRef = useRef<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [viewport, setViewport] = useState(emptyViewport);
  const [panning, setPanning] = useState(false);
  const appliedZoom = useRef(1);
  const pan = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const pending = useRef<View | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const lastView = useRef<{ canvasId: string | undefined; view: View }>({ canvasId: undefined, view: initialView });
  const lastOrigin = useRef({ left: world.left, top: world.top });
  const width = world.right - world.left;
  const height = world.bottom - world.top;

  const syncViewport = useCallback(() => {
    const area = areaRef.current;
    if (!area) return;
    const factor = appliedZoom.current;
    const padding = scenePadding(area, width, height, factor);
    const next = {
      left: world.left + (area.scrollLeft - padding.x) / factor, top: world.top + (area.scrollTop - padding.y) / factor,
      width: area.clientWidth / factor, height: area.clientHeight / factor,
    };
    lastView.current = { canvasId, view: { zoom: factor, left: next.left, top: next.top } };
    setViewport(current => current.left === next.left && current.top === next.top && current.width === next.width && current.height === next.height
      ? current : next);
    if (canvasId) {
      const snapshot = lastView.current.view;
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        try { sessionStorage.setItem(`work-canvas:view:${canvasId}`, JSON.stringify(snapshot)); }
        catch { /* Navigation still works without storage. */ }
      }, 150);
    }
  }, [canvasId, width, height, world.left, world.top]);

  const scrollToView = useCallback((area: HTMLElement, view: View) => {
    const padding = scenePadding(area, width, height, view.zoom);
    area.scrollLeft = (view.left - world.left) * view.zoom + padding.x;
    area.scrollTop = (view.top - world.top) * view.zoom + padding.y;
  }, [width, height, world.left, world.top]);

  const applyView = useCallback((next: View) => {
    const area = areaRef.current;
    if (!area) return;
    if (next.zoom !== appliedZoom.current) {
      pending.current = next;
      setZoom(next.zoom);
    } else {
      if (pending.current) { pending.current = null; setZoom(next.zoom); }
      scrollToView(area, next);
      syncViewport();
    }
  }, [scrollToView, syncViewport]);

  useLayoutEffect(() => {
    if (!canvasId) return;
    const restored = readView(canvasId);
    pan.current = null;
    setPanning(false);
    pending.current = restored;
    setZoom(restored.zoom);
    const store = () => {
      window.clearTimeout(saveTimer.current);
      if (lastView.current.canvasId !== canvasId) return;
      try { sessionStorage.setItem(`work-canvas:view:${canvasId}`, JSON.stringify(lastView.current.view)); }
      catch { /* Navigation still works without storage. */ }
    };
    window.addEventListener("pagehide", store);
    return () => { store(); window.removeEventListener("pagehide", store); };
  }, [canvasId]);

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    // A restored view is applied after its world has been rendered at the saved scale.
    if (pending.current && pending.current.zoom !== zoom) return;
    appliedZoom.current = zoom;
    const next = pending.current;
    pending.current = null;
    if (next) {
      scrollToView(area, next);
    } else if (lastOrigin.current.left !== world.left || lastOrigin.current.top !== world.top) {
      scrollToView(area, lastView.current.view);
    }
    lastOrigin.current = { left: world.left, top: world.top };
    syncViewport();
  }, [scrollToView, syncViewport, world.left, world.top, zoom]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", syncViewport);
      return () => window.removeEventListener("resize", syncViewport);
    }
    const observer = new ResizeObserver(syncViewport);
    observer.observe(area);
    return () => observer.disconnect();
  }, [syncViewport]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const observer = new ResizeObserver(syncViewport);
    observer.observe(area);
    return () => observer.disconnect();
  }, [syncViewport]);

  const point = (clientX: number, clientY: number) => {
    const area = areaRef.current;
    if (!area) return { x: 0, y: 0 };
    const rect = area.getBoundingClientRect();
    const padding = scenePadding(area, width, height, appliedZoom.current);
    return {
      x: world.left + (clientX - rect.left + area.scrollLeft - padding.x) / appliedZoom.current,
      y: world.top + (clientY - rect.top + area.scrollTop - padding.y) / appliedZoom.current,
    };
  };

  const zoomBy = useCallback((multiplier: number, clientX?: number, clientY?: number) => {
    const area = areaRef.current;
    if (!area || pan.current) return;
    const factor = appliedZoom.current;
    const padding = scenePadding(area, width, height, factor);
    const current = pending.current ?? {
      zoom: factor, left: world.left + (area.scrollLeft - padding.x) / factor, top: world.top + (area.scrollTop - padding.y) / factor,
    };
    const next = Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, current.zoom), current.zoom * multiplier));
    const bounds = area.getBoundingClientRect();
    const x = clientX == null ? area.clientWidth / 2 : clientX - bounds.left;
    const y = clientY == null ? area.clientHeight / 2 : clientY - bounds.top;
    applyView({ zoom: next, left: current.left + x / current.zoom - x / next, top: current.top + y / current.zoom - y / next });
  }, [applyView, width, height, world.left, world.top]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area || !canvasId) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? area.clientHeight : 1);
      zoomBy(Math.exp(-Math.max(-180, Math.min(180, pixels)) / 440), event.clientX, event.clientY);
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, [canvasId, zoomBy]);

  function centerOn(x: number, y: number, factor = appliedZoom.current) {
    const area = areaRef.current;
    if (area) applyView({ zoom: factor, left: x - area.clientWidth / (2 * factor), top: y - area.clientHeight / (2 * factor) });
  }

  function fit(bounds: CanvasBounds) {
    const area = areaRef.current;
    if (!area) return;
    const padding = Math.min(40, area.clientWidth / 10, area.clientHeight / 10);
    const factor = Math.max(0.001, Math.min(1,
      (area.clientWidth - padding * 2) / Math.max(1, bounds.right - bounds.left),
      (area.clientHeight - padding * 2) / Math.max(1, bounds.bottom - bounds.top)));
    centerOn((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2, factor);
  }

  function startPan(event: PointerEvent<HTMLElement>) {
    if (!canvasId || !event.isPrimary || (event.button !== 0 && event.button !== 1) ||
      (event.target as Element).closest("[data-canvas-node-id], [data-canvas-edge], button, input, select, a")) return;
    const area = event.currentTarget;
    area.focus({ preventScroll: true });
    area.setPointerCapture(event.pointerId);
    pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: area.scrollLeft, top: area.scrollTop };
    setPanning(true);
    event.preventDefault();
  }

  function movePan(event: PointerEvent<HTMLElement>) {
    const gesture = pan.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    event.currentTarget.scrollLeft = gesture.left + gesture.x - event.clientX;
    event.currentTarget.scrollTop = gesture.top + gesture.y - event.clientY;
  }

  function finishPan(event: PointerEvent<HTMLElement>) {
    if (pan.current?.id !== event.pointerId) return;
    pan.current = null;
    setPanning(false);
  }

  function handleKeyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.currentTarget !== event.target || !canvasId || event.ctrlKey || event.metaKey || event.altKey) return;
    const offsets: Record<string, [number, number]> = { ArrowLeft: [-64, 0], ArrowRight: [64, 0], ArrowUp: [0, -64], ArrowDown: [0, 64] };
    const offset = offsets[event.key];
    if (offset) {
      event.preventDefault();
      event.currentTarget.scrollLeft += offset[0];
      event.currentTarget.scrollTop += offset[1];
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      zoomBy(event.key === "-" ? 1 / 1.2 : 1.2);
    }
  }

  return { areaRef, zoom, viewport, panning, syncViewport, point, zoomBy, centerOn, fit, startPan, movePan, finishPan, handleKeyboard };
}
