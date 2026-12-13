import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "../i18n";
import { Badge, Btn, Card, Chip, img, inputCls } from "../components/ui";
import { Pending, PoolEntry, PoolsConfig, Status } from "../types";

type Props = {
  ask: (p: Pending) => void;
  setMsg: (m: { kind: "err" | "ok"; text: string } | null) => void;
  status: Status | null;
  busy: string | null;
  run: (tag: string, fn: () => Promise<unknown>, okText?: (r: unknown) => string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
};

export function PoolsPage({ ask, setMsg, status, busy, run, onDirtyChange }: Props) {
  const [pools, setPools] = useState<PoolEntry[]>([]);
  const [enabledIds, setEnabledIds] = useState<Set<number>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set());
  const [poolQuery, setPoolQuery] = useState("");
  const [poolOnlyOn, setPoolOnlyOn] = useState(false);
  const [selMajor, setSelMajor] = useState("all");
  const [selVer, setSelVer] = useState("all");
  const [needRestart, setNeedRestart] = useState(false);

  const loadPools = useCallback(async () => {
    try {
      const [cat, cfg] = await Promise.all([
        invoke<PoolEntry[]>("pools_catalog"),
        invoke<PoolsConfig>("pools_get"),
      ]);
      setPools(cat);
      setEnabledIds(new Set(cfg.ids));
      setSavedIds(new Set(cfg.ids));
      setNeedRestart(false);
    } catch (e) {
      setMsg({ kind: "err", text: tf("pools.saveFail", { e: String(e) }) });
    }
  }, [setMsg]);

  useEffect(() => {
    loadPools();
  }, [loadPools]);

  const isDirty = useMemo(
    () => [...enabledIds].sort().join() !== [...savedIds].sort().join(),
    [enabledIds, savedIds],
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const poolOn = (p: PoolEntry) => !!p.pick && enabledIds.has(Number(p.pick));

  const poolMajors = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pools) m.set(p.major, (m.get(p.major) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => Number(b[0]) - Number(a[0]));
  }, [pools]);

  const poolVersions = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pools) {
      if (selMajor !== "all" && p.major !== selMajor) continue;
      m.set(p.version, (m.get(p.version) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => Number(b[0].split(".")[1] ?? 0) - Number(a[0].split(".")[1] ?? 0));
  }, [pools, selMajor]);

  const shownPools = useMemo(() => {
    const q = poolQuery.trim().toLowerCase();
    return pools.filter((p) => {
      if (selMajor !== "all" && p.major !== selMajor) return false;
      if (selVer !== "all" && p.version !== selVer) return false;
      if (poolOnlyOn && !(p.pick && enabledIds.has(Number(p.pick)))) return false;
      if (!q) return true;
      return (
        p.name_cn.toLowerCase().includes(q) ||
        p.name_en.toLowerCase().includes(q) ||
        p.version.includes(q) ||
        (p.pick || "").includes(q) ||
        p.up.toLowerCase().includes(q)
      );
    });
  }, [pools, poolQuery, poolOnlyOn, enabledIds, selMajor, selVer]);

  const shownPoolsCount = shownPools.length;

  const poolGroups = useMemo(() => {
    const majors = new Map<string, Map<string, PoolEntry[]>>();
    for (const p of shownPools) {
      let vs = majors.get(p.major);
      if (!vs) {
        vs = new Map<string, PoolEntry[]>();
        majors.set(p.major, vs);
      }
      const arr = vs.get(p.version);
      if (arr) arr.push(p);
      else vs.set(p.version, [p]);
    }
    return [...majors.entries()].sort((a, b) => Number(b[0]) - Number(a[0]));
  }, [shownPools]);

  const savePools = () => {
    const added = [...enabledIds].filter((id) => !savedIds.has(id));
    const removed = [...savedIds].filter((id) => !enabledIds.has(id));
    if (added.length === 0 && removed.length === 0) {
      setMsg({ kind: "err", text: t("pools.noChange") });
      return;
    }
    const nameOf = (id: number) => {
      const p = pools.find((x) => x.cand.includes(id));
      return p ? `${p.version} ${p.name_cn || p.name_en}（id ${id}）` : String(id);
    };
    ask({
      title: t("pools.saveTitle"),
      lines: [
        ...(added.length ? [tf("pools.addedLine", { n: added.length, list: added.map(nameOf).join(" / ") })] : []),
        ...(removed.length ? [tf("pools.removedLine", { n: removed.length, list: removed.map(nameOf).join(" / ") })] : []),
      ],
      warn: t("pools.saveWarn"),
      channel: "gm",
      commands: [],
      onDone: async () => {
        try {
          const ids = [...enabledIds].sort((a, b) => a - b);
          const bak = await invoke<string>("pools_save", { ids });
          setSavedIds(new Set(ids));
          setNeedRestart(true);
          setMsg({ kind: "ok", text: tf("pools.saved", { bak }) });
        } catch (e) {
          setMsg({ kind: "err", text: tf("pools.saveFail", { e: String(e) }) });
        }
      },
    });
  };

  return (
    <>
      <Card className="flex flex-col gap-2 !py-3">
        <div className="flex items-center gap-2">
          <div className="text-sm font-medium text-slate-200">{t("pools.title")}</div>
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
            {tf("pools.enabledN", { n: enabledIds.size })}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Chip active={poolOnlyOn} onClick={() => setPoolOnlyOn(!poolOnlyOn)}>
              {t("pools.onlyEnabled")}
            </Chip>
            <Btn tone="load" className="!px-3 !py-1 text-xs" onClick={loadPools}>
              {t("pools.reload")}
            </Btn>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Chip
            active={selMajor === "all"}
            onClick={() => {
              setSelMajor("all");
              setSelVer("all");
            }}
          >
            {t("pools.majorAll")}
          </Chip>
          {poolMajors.map(([m, n]) => (
            <Chip
              key={m}
              active={selMajor === m}
              onClick={() => {
                setSelMajor(m);
                setSelVer("all");
              }}
            >
              {m}.x
              <span className="ml-1 text-slate-500">{n}</span>
            </Chip>
          ))}
          <input
            className={inputCls + " ml-auto max-w-[240px]"}
            value={poolQuery}
            placeholder={t("pools.search")}
            onChange={(e) => setPoolQuery(e.target.value)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Chip active={selVer === "all"} onClick={() => setSelVer("all")}>
            {t("pools.verAll")}
          </Chip>
          {poolVersions.map(([v, n]) => (
            <Chip key={v} active={selVer === v} onClick={() => setSelVer(v)}>
              {v}
              <span className="ml-1 text-slate-500">{n}</span>
            </Chip>
          ))}
        </div>
      </Card>

      <Card className="sticky top-0 z-20 flex items-center gap-3 !py-2">
        <span className="text-xs text-slate-300">{tf("pools.enabledN", { n: enabledIds.size })}</span>
        <Badge text={tf("pools.shownN", { n: shownPoolsCount })} />
        <Btn
          tone="ghost"
          className="!px-2 !py-1 text-xs"
          disabled={[...enabledIds].sort().join() === [...savedIds].sort().join()}
          onClick={() => setEnabledIds(new Set(savedIds))}
        >
          {t("pools.discard")}
        </Btn>
        <Btn
          tone="primary"
          className="ml-auto"
          disabled={[...enabledIds].sort().join() === [...savedIds].sort().join()}
          onClick={savePools}
        >
          {t("pools.save")}
        </Btn>
        {needRestart && status?.running && (
          <Btn
            tone="load"
            disabled={busy !== null}
            onClick={() =>
              run(
                "restart",
                async () => {
                  await invoke<string>("restart_server");
                  setNeedRestart(false);
                },
                () => t("pools.restarted"),
              )
            }
          >
            {busy === "restart" ? t("pools.restarting") : t("pools.restartNow")}
          </Btn>
        )}
      </Card>

      <div className="flex flex-col gap-3">
        {poolGroups.map(([major, vs]) => {
          const all = [...vs.values()].reduce((m, arr) => m + arr.length, 0);
          const on = [...vs.values()].reduce((m, arr) => m + arr.filter(poolOn).length, 0);
          return (
            <Card key={major} className="p-0">
              <div className="flex items-center gap-2 border-b border-[var(--line)] bg-black/20 px-3 py-2">
                <span className="text-sm font-semibold text-slate-100">{tf("pools.majorTitle", { n: major })}</span>
                <span className="text-[11px] text-slate-500">{all}</span>
                <span className="ml-auto text-[11px] text-emerald-300">{tf("pools.enabledShort", { n: on })}</span>
              </div>
              {[...vs.entries()].map(([ver, arr]) => (
                <div key={ver}>
                  <div className="flex items-center gap-2 bg-white/5 px-3 py-1">
                    <span className="font-mono text-[11px] text-sky-300">{ver}</span>
                    <span className="text-[10px] text-slate-500">
                      {arr.filter(poolOn).length} / {arr.length}
                    </span>
                  </div>
                  {arr.map((p) => {
                    const pid = Number(p.pick);
                    const on2 = !!p.pick && enabledIds.has(pid);
                    return (
                      <div
                        key={p.version + p.name_cn + p.start}
                        className={
                          "flex items-center gap-3 border-b border-[var(--line)] px-3 py-2 last:border-0 " +
                          (on2 ? "bg-emerald-500/5" : "")
                        }
                      >
                        <div className="h-12 w-[86px] shrink-0 overflow-hidden rounded bg-black/40">
                          {p.cover_path ? (
                            <img src={img(p.cover_path)} alt="" loading="lazy" className="h-full w-full object-cover" />
                          ) : (
                            <div className="flex h-full items-center justify-center text-[9px] text-slate-600">—</div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[12px] text-slate-200">{p.name_cn || p.name_en}</span>
                            <span className="shrink-0 rounded bg-white/8 px-1.5 text-[9px] text-slate-400">{p.ptype}</span>
                            {p.pick && <span className="shrink-0 font-mono text-[9px] text-slate-600">#{p.pick}</span>}
                            {p.pnote && p.pnote !== "服务端无此池" && (
                              <span className="shrink-0 rounded bg-sky-500/15 px-1.5 text-[9px] text-sky-300">{p.pnote}</span>
                            )}
                          </div>
                          <div className="truncate text-[10px] text-slate-500">{p.name_en}</div>
                          <div className="truncate text-[10px] text-slate-600">
                            {p.start} ~ {p.end} · {t("pools.upLabel")}: {p.up || "—"}
                          </div>
                        </div>
                        {p.pick ? (
                          <input
                            type="checkbox"
                            className="shrink-0"
                            checked={on2}
                            onChange={(e) =>
                              setEnabledIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(pid);
                                else next.delete(pid);
                                return next;
                              })
                            }
                          />
                        ) : (
                          <span className="shrink-0 text-[10px] text-slate-600">{t("pools.notInData")}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </Card>
          );
        })}
        {shownPoolsCount === 0 && <Card className="text-center text-xs text-slate-500">{t("pools.empty")}</Card>}
      </div>
    </>
  );
}
