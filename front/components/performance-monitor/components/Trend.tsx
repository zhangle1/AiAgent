import { useEffect, useRef } from "react";
import * as ec from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  MarkLineComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { Point, time } from "@/lib/performance-monitor-api";

ec.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  CanvasRenderer,
]);
const metrics = {
  active: ["活动请求", "#356bfa"],
  slow: ["长请求", "#f59b25"],
  blocked: ["被阻塞请求", "#ed505e"],
  longest: ["最长等待 (s)", "#8056df"],
  cpu: ["CPU (%)", "#356bfa"],
  availableGb: ["可用内存 (GB)", "#0da992"],
  diskMs: ["磁盘延迟 (ms)", "#9157e9"],
  rx: ["接收 (Mbps)", "#13ae98"],
  tx: ["发送 (Mbps)", "#4770f6"],
};
export type Metric = keyof typeof metrics;
export default function Trend({
  points,
  fields,
  select,
  cursor,
}: {
  points: Point[];
  fields: Metric[];
  select?: (t: number) => void;
  cursor?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<ec.ECharts | null>(null);
  useEffect(() => {
    const instance = ec.init(ref.current!);
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      instance.dispose();
    };
  }, []);
  useEffect(() => {
    const c = chart.current!;
    const compact = c.getWidth() < 500;
    c.setOption(
      {
        animation: false,
        grid: { left: 6, right: 24, top: 45, bottom: 4, containLabel: true },
        textStyle: { fontFamily: "Segoe UI, Microsoft YaHei, sans-serif" },
        tooltip: {
          trigger: "axis",
          confine: true,
          backgroundColor: "#16223a",
          borderWidth: 0,
          textStyle: { color: "white", fontSize: 12 },
        },
        legend: {
          left: 0,
          top: 0,
          itemWidth: 12,
          itemHeight: 8,
          itemGap: compact ? 10 : 22,
          icon: "roundRect",
          textStyle: { color: "#53617c", fontSize: 12 },
        },
        xAxis: {
          type: "category",
          boundaryGap: false,
          data: points.map((p) => time(p.at)),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: "#e8edf5" } },
          axisLabel: {
            margin: 14,
            color: "#8893a7",
            interval: Math.max(
              0,
              Math.floor((points.length - 1) / (compact ? 3 : 6)) - 1,
            ),
            hideOverlap: true,
          },
        },
        yAxis: {
          type: "value",
          splitNumber: 4,
          minInterval: 1,
          axisLabel: { color: "#8893a7", margin: 12 },
          splitLine: { lineStyle: { type: "dashed", color: "#e4eaf3" } },
        },
        series: fields.map((key, i) => {
          const [name, color] = metrics[key];
          return {
            name,
            type: "line",
            smooth: 0.24,
            showSymbol: points.length < 2,
            symbol: "circle",
            symbolSize: 6,
            itemStyle: { color },
            lineStyle: { width: 2.1, color },
            areaStyle: i
              ? undefined
              : {
                  color: new ec.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: color + "3d" },
                    { offset: 1, color: color + "03" },
                  ]),
                },
            data: points.map((p) =>
              p.error && ["active", "blocked", "slow", "longest"].includes(key)
                ? null
                : p[key],
            ),
            markLine:
              cursor && !i
                ? {
                    silent: true,
                    symbol: "none",
                    label: { show: false },
                    data: [{ xAxis: time(cursor) }],
                  }
                : undefined,
          };
        }),
      },
      true,
    );
    const click = (e: { offsetX: number; offsetY: number }) => {
      const pos = [e.offsetX, e.offsetY];
      if (c.containPixel("grid", pos)) {
        const idx = c.convertFromPixel({ seriesIndex: 0 }, pos)[0];
        if (points[idx]) select?.(points[idx].at);
      }
    };
    c.getZr().on("click", click);
    return () => {
      c.getZr()?.off("click", click);
    };
  }, [points, fields, select, cursor]);
  return (
    <div
      className="chart"
      ref={ref}
      role="img"
      aria-label={fields.map((k) => metrics[k][0]).join("、") + "趋势"}
    />
  );
}
export function Spark({ points, field }: { points: Point[]; field: Metric }) {
  const series = points.slice(-150).map((p) => Number(p[field] || 0));
  const max = Math.max(...series, 1),
    min = Math.min(...series);
  const color = metrics[field][1];
  const d = series
    .map(
      (v, i) =>
        (i ? "L" : "M") +
        (i * 100) / Math.max(1, series.length - 1) +
        "," +
        (33 - (28 * (v - min)) / Math.max(1, max - min)),
    )
    .join(" ");
  return (
    <svg
      className="spark"
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={field} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".24" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={d + " L100 40 L0 40Z"} fill={"url(#" + field + ")"} />
      <path
        d={d}
        stroke={color}
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
        fill="none"
        strokeLinejoin="round"
      />
    </svg>
  );
}
