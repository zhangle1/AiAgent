import { save, type Report } from "./diagnostics";
import { type Row, type Frame, type Host, type Target } from "@/lib/performance-monitor-api";

type Cell = number | string | null | undefined;
export type Sheet = { name: string; columns: string[]; rows: Cell[][] };
const timestamp = (t: number) =>
  new Date((t + 28800) * 1000).toISOString().slice(0, 19).replace("T", " ");
const rounded = (n?: number | null) =>
  n == null ? null : Math.round(n * 1000) / 1000;
export const sqlLabel = (r: Row) => r.sqlId || r.fingerprint;
export const maxValue = (values: (number | null | undefined)[]) =>
  values.reduce<number | null>(
    (a, x) => (x == null ? a : a == null ? x : Math.max(a, x)),
    null,
  );
export function mergeRows(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  rows.forEach((r, i) => {
    const id = r.fingerprint === "—" || r.idle ? "unknown-" + i : JSON.stringify([r.database, sqlLabel(r)]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(r);
  });
  return [...groups.values()].map((members) => {
    const row = members.find((r) => r.original) ?? members[0];
    return {
      row,
      members,
      seconds: maxValue(members.map((r) => r.seconds)),
      cpu: maxValue(members.map((r) => r.cpuPercent)),
      memory: maxValue(members.map((r) => r.memoryMb)),
      blocked: members.filter((r) => r.blocker > 0).length,
    };
  });
}
export async function workbook(name: string, sheets: Sheet[]) {
  const Excel = await import("exceljs");
  const book = new Excel.Workbook();
  const overflow: Cell[][] = [];
  for (const sheet of sheets) {
    const page = book.addWorksheet(sheet.name, {
      views: [{ state: "frozen", xSplit: 1, ySplit: 1 }],
    });
    page.columns = sheet.columns.map((title, i) => ({
      header: title,
      key: String(i),
      width: /原文|完整语句/.test(title)
        ? 74
        : /时间|观测|程序|等待|账号|客户端/.test(title)
          ? 25
          : Math.max(16, title.length * 2 + 3),
    }));
    for (const [index, values] of sheet.rows.entries()) {
      const cells = values.map((value, j) => {
        if (
          typeof value !== "string" ||
          value.length <= 32767 ||
          sheet.name === "超长原文"
        )
          return value ?? null;
        let part = 0;
        for (let start = 0; start < value.length;) {
          let end = Math.min(start + 30000, value.length);
          if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]))
            end--;
          overflow.push([
            sheet.name,
            index + 2,
            sheet.columns[j],
            ++part,
            value.slice(start, end),
          ]);
          start = end;
        }
        return (
          "完整内容见「超长原文」第 " +
          (index + 2) +
          " 行对应的 " +
          part +
          " 段\n" +
          value.slice(0, 500)
        );
      });
      const row = page.addRow(cells);
      row.height = 34;
      row.eachCell((cell) => {
        cell.alignment = { vertical: "middle", wrapText: true };
        if (index % 2 === 1)
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF2F6FF" },
          };
      });
    }
    const header = page.getRow(1);
    header.height = 28;
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.eachCell((cell) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF2454B3" },
      };
      cell.alignment = { vertical: "middle" };
    });
    page.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, page.rowCount), column: sheet.columns.length },
    };
    if (
      overflow.length &&
      sheet === sheets[sheets.length - 1] &&
      sheet.name !== "超长原文"
    )
      sheets.push({
        name: "超长原文",
        columns: ["工作表", "原表行号", "字段", "段号", "原文（按段号拼接）"],
        rows: overflow,
      });
  }
  let file = await book.xlsx.writeBuffer();
  // XML parsers normalize literal CRLF to LF. Preserve the source SQL's exact line endings.
  if (
    sheets.some((sheet) =>
      sheet.rows.some((row) =>
        row.some((cell) => typeof cell === "string" && cell.includes("\r")),
      ),
    )
  ) {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(file);
    const path = "xl/sharedStrings.xml";
    const xml = await zip.file(path)?.async("string");
    if (xml?.includes("\r")) {
      zip.file(path, xml.replaceAll("\r", "&#13;"));
      file = await zip.generateAsync({
        type: "arraybuffer",
        compression: "DEFLATE",
      });
    }
  }
  save(
    new Blob([file], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    name.replace(/[\\/:*?"<>|]/g, "-") + ".xlsx",
  );
}

export function exportLive(
  rows: Row[],
  frame: Frame,
  target: Target,
  host?: Host | null,
) {
  const at = timestamp(frame.at);
  const memory = target.engine === "Oracle" ? "进程 PGA MB" : "会话内存 MB";
  const total = host?.totalGb ?? frame.hostTotalGb,
    available = host?.availableGb ?? frame.hostFreeGb;
  const used = total != null && available != null ? total - available : null;
  const groups = mergeRows(rows);
  return workbook(target.name + "-实时SQL-" + at, [
    {
      name: "SQL 合并",
      columns: [
        "SQL_ID 或指纹",
        "SQL 原文",
        "缓存执行次数",
        "最长运行秒",
        "平均耗时 ms",
        "单核 CPU 峰值 %",
        "最大" + memory,
        "会话数",
        "受阻请求",
        "会话 ID",
        "缓存 SQL CPU 秒",
        "来源程序",
        "采样时间 UTC+8",
        "文本状态", "数据库",
      ],
      rows: groups.map(({ row: r, members, seconds, cpu, memory, blocked }) => [
        sqlLabel(r),
        r.sql,
        r.executions,
        seconds,
        rounded(r.averageMs),
        cpu,
        memory,
        new Set(members.map((x) => x.sid)).size,
        blocked,
        members.map((x) => x.sid).join(", "),
        r.sqlCpuMs == null ? null : rounded(r.sqlCpuMs / 1000),
        [...new Set(members.map((x) => x.program))].join(" / "),
        at,
        r.original ? "原文" : "旧摘要或未取得", r.database,
      ]),
    },
    {
      name: "会话明细",
      columns: [
        "会话 ID",
        "SQL 原文",
        "缓存执行次数",
        "本次运行秒",
        "缓存平均 ms",
        "单核 CPU %",
        memory,
        "SQL_ID 或指纹",
        "阻塞源",
        "等待类型",
        "等待秒",
        "来源程序",
        "客户端",
        "账号",
        "采样时间 UTC+8",
        "CPU 累计 ms",
        "逻辑读",
        "上一条 SQL_ID",
        "上一条 SQL 原文",
        "文本状态", "数据库",
      ],
      rows: rows.map((r) => [
        r.sid,
        r.sql,
        r.executions,
        r.seconds,
        rounded(r.averageMs),
        r.cpuPercent,
        r.memoryMb,
        sqlLabel(r),
        r.blocker || null,
        r.wait,
        r.waitSeconds,
        r.program,
        r.machine,
        r.username,
        at,
        r.cpu,
        r.reads,
        r.previousId,
        r.previousSql,
        r.original ? "原文" : "旧摘要或未取得", r.database,
      ]),
    },
    {
      name: "主机概况",
      columns: [
        "数据库",
        "时间 UTC+8",
        "主机 CPU %",
        "内存使用 %",
        "已用 GB",
        "总内存 GB",
        "剩余 GB",
        "主机 ID",
        "采集提示",
        "Oracle 分配 GB",
      ],
      rows: [
        [
          target.name,
          at,
          host?.cpu ?? frame.hostCpu,
          total && used != null ? rounded((used / total) * 100) : null,
          rounded(used),
          rounded(total),
          rounded(available),
          host?.hostId,
          frame.warning,
          rounded(frame.oracleAllocatedGb),
        ],
      ],
    },
  ]);
}
export function exportAnalysis(result: Report["result"]) {
  const { groups, slow, logs, hosts, filter } = result;
  return workbook(
    "性能诊断-" + timestamp(filter.from) + "至" + timestamp(filter.to),
    [
      {
        name: "SQL 合并",
        columns: [
          "SQL_ID 或指纹",
          "SQL 原文",
          "末次缓存执行次数",
          "可识别执行数",
          "最长观测秒",
          "缓存平均 ms",
          "单核 CPU 峰值 %",
          "单进程或会话内存峰值 MB",
          "采样或日志条数",
          "标识缺失次数",
          "阻塞样本",
          "来源",
          "程序",
          "首次观测",
          "末次观测",
          "文本状态",
          "缓存末次开始",
          "缓存末次耗时 ms",
          "缓存峰值耗时 ms",
          "缓存末次 CPU ms",
          "缓存末次逻辑读",
        ],
        rows: groups.map((g) => [
          g.id,
          g.sql,
          g.executions,
          g.cache ? null : g.observed,
          g.maxSeconds,
          rounded(g.avgMs),
          g.peakCpu,
          g.peakMemoryMb,
          g.samples,
          g.unidentified,
          g.blocked,
          g.source,
          g.programs.join(" / "),
          timestamp(g.first),
          timestamp(g.last),
          g.cache ? (g.cache.truncated ? "缓存已截断" : "缓存文本") : g.original ? "原文" : "旧摘要或未取得",
          g.cache ? timestamp(g.cache.startedAt) : null,
          g.cache?.elapsedMs,
          g.cache?.peakMs,
          g.cache?.cpuMs,
          g.cache?.logicalReads,
        ]),
      },
      {
        name: "长 SQL 明细",
        columns: [
          "SQL_ID 或指纹",
          "SQL 原文",
          "缓存执行次数",
          "运行秒",
          "单核 CPU 峰值 %",
          "内存峰值 MB",
          "会话",
          "首次达标时间",
          "末次观测时间",
          "样本数",
          "等待",
          "阻塞源",
          "程序",
          "来源",
        ],
        rows: slow.map((s) => [
          s.sqlId || s.fingerprint,
          s.sql,
          s.executions,
          s.durationMs / 1000,
          s.peakCpu,
          s.peakMemoryMb,
          s.sid,
          timestamp(s.first),
          timestamp(s.last),
          s.samples,
          s.wait,
          s.blocker,
          s.program,
          s.source,
        ]),
      },
      {
        name: "日志原文",
        columns: [
          "时间 UTC+8",
          "SQL 原文",
          "耗时 ms",
          "日志消息",
          "来源",
          "级别",
          "会话",
          "原始行原文",
        ],
        rows: logs.map((l) => [
          timestamp(l.at),
          l.sql,
          l.durationMs,
          l.message,
          l.source,
          l.level,
          l.sid,
          l.raw,
        ]),
      },
      {
        name: "数据库资源",
        columns: [
          "时间 UTC+8",
          "主机 CPU %",
          "Oracle 分配 GB",
          "主机总内存 GB",
          "主机空闲 GB",
          "采集提示",
        ],
        rows: result.resources.map((r) => [
          timestamp(r.at),
          r.cpu,
          rounded(r.oracleGb),
          rounded(r.totalGb),
          rounded(r.availableGb),
          r.warning,
        ]),
      },
      {
        name: "主机资源",
        columns: [
          "时间 UTC+8",
          "主机",
          "CPU %",
          "内存使用 %",
          "已用 GB",
          "总量 GB",
          "空闲 GB",
          "接收 Mbps",
          "发送 Mbps",
        ],
        rows: hosts.map((h) => [
          timestamp(h.at),
          h.hostId,
          h.cpu,
          h.totalGb ? rounded((1 - h.availableGb / h.totalGb) * 100) : null,
          h.totalGb ? rounded(h.totalGb - h.availableGb) : null,
          h.totalGb,
          h.availableGb,
          h.rx,
          h.tx,
        ]),
      },
      {
        name: "进程",
        columns: ["时间 UTC+8", "进程", "PID", "CPU %", "内存 MB", "主机"],
        rows: hosts.flatMap((h) =>
          h.processes.map((p) => [
            timestamp(h.at),
            p.name,
            p.pid,
            p.cpu,
            p.memoryMb,
            h.hostId,
          ]),
        ),
      },
    ]
      .filter((s) => s.rows.length > 0)
      .concat([
        {
          name: "筛选范围",
          columns: [
            "起始时间 UTC+8",
            "结束时间 UTC+8",
            "长请求阈值秒",
            "数据库采样",
            "失败次数",
          ],
          rows: [
            [
              timestamp(filter.from),
              timestamp(filter.to),
              filter.minSeconds,
              result.frames,
              result.failures,
            ],
          ],
        },
      ]),
  );
}
