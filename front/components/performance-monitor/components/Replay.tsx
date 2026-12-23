import { useState, useEffect } from "react";
import { Download, Play, Pause, StepBack, StepForward } from "lucide-react";
import {
  DataSet,
  stamp,
  time,
  Target,
  download,
  query,
  fixed,
} from "@/lib/performance-monitor-api";
import Trend from "./Trend";

export default function Replay({
  data,
  target,
  minutes,
  cursor,
  seek,
  go,
}: {
  data: DataSet;
  target: Target;
  minutes: number;
  cursor: number;
  seek: (at: number) => void;
  go: (n: number) => void;
}) {
  const [playing, play] = useState(false);
  const [blocks, setBlocks] = useState(true);
  const [error, setError] = useState("");
  const points = data.points;
  const last = points.length - 1;
  let idx = last;
  while (idx > 0 && points[idx].at > cursor) idx--;
  const current = points[idx];
  useEffect(() => {
    if (!playing) return;
    if (idx >= last) {
      play(false);
      return;
    }
    const timer = setTimeout(() => seek(points[idx + 1].at), 550);
    return () => clearTimeout(timer);
  }, [playing, idx, last, points, seek]);
  const states: Record<string, string> = {
    ongoing: "持续中",
    confirming: "待确认",
    gap: "数据中断",
    ended: "已不再观测到",
  };
  const events = data.events.filter((e) => !blocks || e.kind === "block");
  return (
    <>
      <section className="panel plot">
        <div className="panel-head wrap">
          <h2>历史回放</h2>
          <button
            className="button"
            onClick={() =>
              download(query(target.id, minutes, points[last].at)).catch((e) =>
                setError(e.message),
              )
            }
          >
            <Download size={16} />
            导出回放 JSON
          </button>
        </div>
        {error && <p className="critical px-5">{error}</p>}
        <Trend
          points={points}
          fields={["active", "blocked", "cpu"]}
          cursor={current.at}
          select={seek}
        />
        <div className="player">
          <button
            disabled={idx === 0}
            onClick={() => seek(points[idx - 1].at)}
            aria-label="上一帧"
          >
            <StepBack size={16} />
          </button>
          <button
            className="button primary"
            aria-label={playing ? "暂停回放" : "播放回放"}
            onClick={() => {
              if (idx === last) seek(points[0].at);
              play(!playing);
            }}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <button
            disabled={idx === last}
            onClick={() => seek(points[idx + 1].at)}
            aria-label="下一帧"
          >
            <StepForward size={16} />
          </button>
          <input
            aria-label="回放时间"
            type="range"
            min={0}
            max={last}
            value={idx}
            onChange={(e) => seek(points[+e.target.value].at)}
          />
          <b>{time(current.at)}</b>
        </div>
        <div className="panel-head wrap">
          <span>
            {current.error ||
              stamp(current.at) +
                "　活动 " +
                current.active +
                "　阻塞 " +
                current.blocked +
                "　最长等待 " +
                current.longest +
                " s"}
            　CPU {fixed(current.cpu)}%
          </span>
          <div className="row">
            <button className="link" onClick={() => go(1)}>
              查看 SQL
            </button>
            <button className="link" onClick={() => go(2)}>
              查看阻塞链
            </button>
          </div>
        </div>
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>异常事件</h2>
          <div className="tabs">
            <button
              className={blocks ? "on" : ""}
              onClick={() => setBlocks(true)}
            >
              阻塞事件
            </button>
            <button
              className={!blocks ? "on" : ""}
              onClick={() => setBlocks(false)}
            >
              全部
            </button>
          </div>
        </div>
        <div className="scroller">
          <table>
            <thead>
              <tr>
                <th>开始时间</th>
                <th>类型</th>
                <th>会话</th>
                <th>峰值请求</th>
                <th>最长时长</th>
                <th>最后观测</th>
                <th>事件状态</th>
                <th>定位</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.key + e.start}>
                  <td>{stamp(e.start)}</td>
                  <td>{e.kind === "block" ? "阻塞" : "长请求"}</td>
                  <td>{e.sid}</td>
                  <td>{e.peak}</td>
                  <td>{e.duration} s</td>
                  <td>{time(e.last)}</td>
                  <td>{states[e.status]}</td>
                  <td>
                    <div className="row">
                      <button
                        className="link"
                        onClick={() => seek(Math.max(e.start, points[0].at))}
                      >
                        开始
                      </button>
                      {e.end && e.end <= points[last].at && (
                        <button className="link" onClick={() => seek(e.end!)}>
                          结束
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!events.length && <div className="empty">该时段无匹配事件</div>}
      </section>
    </>
  );
}
