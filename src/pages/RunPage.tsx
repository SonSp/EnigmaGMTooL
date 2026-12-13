import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "../i18n";
import { Btn, Card, Dot, inputCls } from "../components/ui";
import { Pending, Probe, Settings, Status, TABS, Tab } from "../types";

type Props = {
  settings: Settings;
  probe: Probe | null;
  status: Status | null;
  busy: string | null;
  pick: (which: "server_dir" | "client_dir") => void;
  run: (tag: string, fn: () => Promise<unknown>, okText?: (r: unknown) => string) => Promise<void>;
  refreshProbe: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  ask: (p: Pending) => void;
  setMsg: (m: { kind: "err" | "ok"; text: string } | null) => void;
};

export function RunPage({
  settings,
  probe,
  status,
  busy,
  pick,
  run,
  refreshProbe,
  refreshStatus,
  ask,
  setMsg,
}: Props) {
  const [tab, setTab] = useState<Tab>("gameserver");
  const [log, setLog] = useState("");
  const [tick, setTick] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [logFilter, setLogFilter] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  const pullLog = useCallback(async () => {
    try {
      const text = await invoke<string>("log_tail", { which: tab, lines: 300 });
      setLog((prev) => (prev === text ? prev : text));
    } catch {
      /* 静默 */
    }
  }, [tab]);

  // 仅在启动页挂载期间轮询日志，避免在其他页面白白触发读取和重渲染
  useEffect(() => {
    pullLog();
    const timer = setInterval(pullLog, 1500);
    return () => clearInterval(timer);
  }, [pullLog, tick]);

  useEffect(() => {
    const el = logRef.current;
    if (el && autoScroll) el.scrollTop = el.scrollHeight;
  }, [log, autoScroll, logFilter]);

  const logLines = useMemo(() => {
    if (!log) return [];
    const lines = log.split("\n");
    const q = logFilter.trim().toLowerCase();
    return q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines;
  }, [log, logFilter]);

  const lineCls = (line: string) => {
    if (/\bERROR\b|\bERR\b/i.test(line)) return "text-rose-400";
    if (/\bWARN\b/i.test(line)) return "text-amber-300";
    if (/\bINFO\b/i.test(line)) return "text-slate-300";
    return "text-slate-400";
  };

  const ports = status?.ports ?? [];

  return (
    <>
      <Card className="grid grid-cols-2 gap-3">
        {(
          [
            ["server_dir", t("run.serverDir"), t("run.serverHint")],
            ["client_dir", t("run.clientDir"), t("run.clientHint")],
          ] as const
        ).map(([key, title, hint]) => (
          <div key={key}>
            <div className="mb-1 text-xs text-slate-400">{title}</div>
            <div className="flex items-center gap-2">
              <div
                className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-slate-300"
                title={settings[key]}
              >
                {settings[key] || <span className="text-slate-600">{hint}</span>}
              </div>
              <Btn tone="ghost" disabled={busy !== null} onClick={() => pick(key)}>
                {t("common.pick")}
              </Btn>
            </div>
          </div>
        ))}
      </Card>

      <div className="grid grid-cols-[1fr_300px] gap-3">
        <Card>
          <div className="mb-2 flex items-center justify-between">
            <div className="text-xs text-slate-400">{t("run.ports")}</div>
            <button
              className="text-[11px] text-slate-500 hover:text-slate-300"
              onClick={() => {
                refreshProbe();
                refreshStatus();
              }}
            >
              {t("run.redetect")}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {ports.map((p) => (
              <div
                key={p.port}
                className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-black/25 px-3 py-2"
              >
                <div className="flex items-center gap-2">
                  <Dot on={p.listening} />
                  <span className="text-sm text-slate-200">{p.port}</span>
                  <span className="text-xs text-slate-500">{p.label}</span>
                </div>
                <span className="max-w-[130px] truncate text-[11px] text-slate-500" title={p.owner ?? ""}>
                  {p.listening ? p.owner ?? t("run.busy") : t("run.free")}
                </span>
              </div>
            ))}
            {ports.length === 0 && <div className="text-xs text-slate-600">{t("run.noServerDir")}</div>}
          </div>
          {probe && (probe.errors.length > 0 || probe.warnings.length > 0) && (
            <div className="mt-3 space-y-1 text-xs">
              {probe.errors.map((e, i) => (
                <div key={`e${i}`} className="text-rose-400">
                  • {e}
                </div>
              ))}
              {probe.warnings.map((w, i) => (
                <div key={`w${i}`} className="text-amber-400/90">
                  • {w}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="flex flex-col gap-2">
          <div className="text-xs text-slate-400">{t("run.ops")}</div>
          <Btn
            tone="primary"
            disabled={busy !== null || !!status?.running}
            onClick={() =>
              run("start", () => invoke<string>("start_server"), (r) => tf("log.serverStarted", { path: String(r) }))
            }
          >
            {busy === "start" ? t("run.starting") : t("run.startServer")}
          </Btn>
          <Btn
            tone="danger"
            disabled={busy !== null || !ports.some((p) => p.listening)}
            onClick={() => {
              const busyPorts = ports.filter((p) => p.listening);
              if (busyPorts.length === 0) return;
              ask({
                title: tf("stop.title", { n: busyPorts.length }),
                lines: busyPorts.map((p) => `${p.port} ${p.label} — ${p.owner ?? t("run.busy")}`),
                warn: t("stop.warn"),
                channel: "gm",
                commands: [],
                onDone: () => {
                  run(
                    "stop",
                    () => invoke<string | null>("stop_server"),
                    (bak) => (bak ? tf("log.stoppedAndBackedUp", { f: String(bak) }) : t("log.serverStopped")),
                  );
                },
              });
            }}
          >
            {busy === "stop" ? t("run.stopping") : t("run.stopAll")}
          </Btn>
          <Btn disabled={busy !== null || !probe?.client_ok} onClick={() => run("game", () => invoke<string>("launch_game"))}>
            {busy === "game" ? t("run.starting") : t("run.launchGame")}
          </Btn>
          <div className="mt-1 flex gap-2">
            <Btn
              tone="ghost"
              onClick={() => invoke("open_url", { url: `http://127.0.0.1:${probe?.ports.muip ?? 21100}` })}
            >
              {t("run.openMuip")}
            </Btn>
            <Btn
              tone="ghost"
              onClick={() =>
                status?.session_dir
                  ? invoke("open_path", { path: status.session_dir })
                  : setMsg({ kind: "err", text: t("log.noLogDir") })
              }
            >
              {t("run.logDir")}
            </Btn>
          </div>
        </Card>
      </div>

      <Card className="flex min-h-[200px] flex-col p-0">
        <div className="flex flex-wrap items-center gap-1 border-b border-[var(--line)] px-3 py-2">
          {TABS.map((tb) => (
            <button
              key={tb}
              onClick={() => {
                setTab(tb);
                setTick((n) => n + 1);
              }}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                tab === tb ? "bg-white/12 text-slate-100" : "text-slate-500 hover:text-slate-300"
              }`}
            >
              {tb}
              <span className="ml-1">
                <Dot on={!!status?.procs.find((p) => p.name === tb)?.running} />
              </span>
            </button>
          ))}
          <input
            className={`${inputCls} ml-2 !w-44 !py-1 text-[11px]`}
            value={logFilter}
            placeholder={t("log.filter")}
            onChange={(e) => setLogFilter(e.target.value)}
          />
          {!autoScroll && (
            <button
              type="button"
              onClick={() => {
                setAutoScroll(true);
                if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
              }}
              className="rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300"
            >
              ↓ {t("log.toBottom")}
            </button>
          )}
          <div className="ml-auto text-[11px] text-slate-600">
            {!autoScroll ? t("log.paused") : t("run.logHint")}
          </div>
        </div>
        <div
          ref={logRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
            if (dist > 40 && autoScroll) setAutoScroll(false);
            else if (dist <= 20 && !autoScroll) setAutoScroll(true);
          }}
          className="selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-3 py-2 font-mono text-[11.5px] leading-[1.55]"
        >
          {logLines.length > 0 ? (
            logLines.map((line, idx) => (
              <div key={idx} className={lineCls(line)}>
                {line || " "}
              </div>
            ))
          ) : (
            <span className="text-slate-500">{t("run.noLog")}</span>
          )}
        </div>
      </Card>
    </>
  );
}
