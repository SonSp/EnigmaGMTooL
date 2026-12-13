import { useCallback, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Lang, t, tf } from "../i18n";
import { Btn, Card, inputCls, numCls } from "../components/ui";
import { Chapter, Episode, KIND_LABEL, MatItem, MatType, Pending, Status } from "../types";

type Props = {
  lang: Lang;
  uid: string;
  setUid: (v: string) => void;
  saveUid: (v: string) => Promise<void>;
  loadOnline: () => Promise<void>;
  status: Status | null;
  gmLog: string[];
  pushGmLog: (line: string) => void;
  ask: (p: Pending) => void;
  exec: (cmd: string) => void;
  danger: (label: string, cmd: string) => void;
  advAck: boolean;
  setAdvAck: (v: boolean) => void;
  haveOf: (kind: string, id: string) => number;
  cnOfMat: (type: number, id: number) => string;
  chapterCn: Record<string, string>;
  stageCn: Record<string, string>;
  loadInv: () => Promise<void>;
  notify: (kind: "ok" | "err", text: string) => void;
};

const CMD_TEMPLATES = [
  "hero level ",
  "hero resonance ",
  "hero portrait ",
  "dungeon unlock stage ",
  "material item ",
  "psychube max ",
  "status",
  "players",
];

export function GmPage({
  lang,
  uid,
  setUid,
  saveUid,
  loadOnline,
  status,
  gmLog,
  pushGmLog,
  ask,
  exec,
  danger,
  advAck,
  setAdvAck,
  haveOf,
  cnOfMat,
  chapterCn,
  stageCn,
  loadInv,
  notify,
}: Props) {
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [chapterId, setChapterId] = useState(0);
  const [episodeId, setEpisodeId] = useState(0);
  const [matTypes, setMatTypes] = useState<MatType[]>([]);
  const [mats, setMats] = useState<MatItem[]>([]);
  const [matKind, setMatKind] = useState(1);
  const [matQuery, setMatQuery] = useState("");
  const [matQty, setMatQty] = useState<Record<number, number>>({});
  const [freeCmd, setFreeCmd] = useState("");
  const [cmdHistory, setCmdHistory] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("gm_cmd_history");
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [histIdx, setHistIdx] = useState(-1);
  const [loadingStages, setLoadingStages] = useState(false);
  const [loadingMats, setLoadingMats] = useState(false);

  const runFreeCmd = () => {
    const cmd = freeCmd.trim();
    if (!cmd) return;
    setCmdHistory((prev) => {
      const next = prev[0] === cmd ? prev : [cmd, ...prev].slice(0, 50);
      try {
        localStorage.setItem("gm_cmd_history", JSON.stringify(next));
      } catch {
        /* 忽略 */
      }
      return next;
    });
    setHistIdx(-1);
    exec(cmd);
    setFreeCmd("");
  };

  const loadDungeons = async () => {
    setLoadingStages(true);
    try {
      const r = await invoke<{ chapters?: Chapter[]; episodes?: Episode[] }>("gm_dungeons");
      setChapters(r?.chapters ?? []);
      setEpisodes(r?.episodes ?? []);
      if ((r?.chapters ?? []).length) setChapterId((p) => p || r.chapters![0].id);
      pushGmLog(tf("log.stagesLoaded", { c: (r?.chapters ?? []).length, e: (r?.episodes ?? []).length }));
    } catch (e) {
      pushGmLog(tf("log.stagesFail", { e: String(e) }));
    } finally {
      setLoadingStages(false);
    }
  };

  const loadMaterials = useCallback(
    async (kind: number, q: string) => {
      setLoadingMats(true);
      try {
        const r = await invoke<{ types?: MatType[]; items?: MatItem[] }>("gm_materials", {
          kind: kind || 1,
          q: q || null,
        });
        setMatTypes(r?.types ?? []);
        setMats(r?.items ?? []);
        setMatQty({});
        pushGmLog(tf("log.matsLoaded", { n: (r?.items ?? []).length }));
      } catch (e) {
        pushGmLog(tf("log.matsFail", { e: String(e) }));
      } finally {
        setLoadingMats(false);
      }
    },
    [pushGmLog],
  );

  const visibleEpisodes = episodes.filter((e) => !chapterId || e.chapterId === chapterId);
  const matSelected = useMemo(() => mats.filter((m) => (matQty[m.id] ?? 0) > 0), [mats, matQty]);

  const submitMats = () => {
    if (matSelected.length === 0) return pushGmLog(t("log.fillQty"));
    ask({
      title: tf("dlg.toPlayer", { uid: uid || "?", n: matSelected.length }),
      lines: matSelected.map((m) => {
        const cn = cnOfMat(m.type, m.id);
        return `${lang === "en" ? m.name : cn || m.name} (${KIND_LABEL[m.type] ?? "item"} ${m.id}) × ${matQty[m.id]}`;
      }),
      warn: t("dlg.warn"),
      channel: "mail",
      mailTitle: t("dlg.mailTitle"),
      mailLines: matSelected.map((m) => ({ kind: m.type, id: m.id, count: matQty[m.id] })),
      commands: [],
      onDone: () => {
        setMatQty({});
        loadInv();
      },
    });
  };

  return (
    <>
      <Card className="flex items-center gap-2">
        <span className="shrink-0 text-xs text-slate-400">{t("gm.uid")}</span>
        <input
          className={inputCls}
          value={uid}
          placeholder={t("gm.uidPlaceholder")}
          onChange={(e) => setUid(e.target.value)}
          onBlur={(e) => saveUid(e.target.value.trim())}
        />
        <Btn tone="ghost" onClick={loadOnline} className="shrink-0">
          {t("gm.useOnline")}
        </Btn>
        {!status?.running && <span className="shrink-0 text-[11px] text-amber-400/90">{t("gm.serverDown")}</span>}
      </Card>

      <div className="grid grid-cols-2 gap-3">
        {/* 关卡 */}
        <Card className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="text-sm font-medium text-slate-200">{t("gm.stages")}</div>
            <Btn tone="load" disabled={loadingStages} onClick={loadDungeons} className="!px-3 !py-1 text-xs">
              {t("gm.loadStages")}
            </Btn>
          </div>
          <select
            className={inputCls}
            value={chapterId}
            onChange={(e) => {
              setChapterId(Number(e.target.value));
              setEpisodeId(0);
            }}
          >
            <option value={0}>{t("gm.allChapters")}</option>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {lang === "en" || !chapterCn[String(c.id)]
                  ? c.id + " · " + c.name
                  : chapterCn[String(c.id)] + "（" + c.id + "）"}
              </option>
            ))}
          </select>
          <select className={inputCls} value={episodeId} onChange={(e) => setEpisodeId(Number(e.target.value))}>
            <option value={0}>{t("gm.pickStage")}</option>
            {visibleEpisodes.map((ep) => (
              <option key={ep.id} value={ep.id}>
                {lang === "en" ? ep.name : stageCn[String(ep.id)] || ep.name}（{ep.id}）
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <Btn
              disabled={!episodeId}
              className="flex-1"
              onClick={() => {
                const ep = visibleEpisodes.find((x) => x.id === episodeId);
                ask({
                  title: tf("gm.clearStageTitle", { uid }),
                  lines: [`${episodeId} · ${ep?.name ?? ""}`, t("gm.stageNote")],
                  warn: t("gm.clearWarn"),
                  commands: [`dungeon unlock stage ${episodeId}`],
                });
              }}
            >
              {t("gm.clearStage")}
            </Btn>
            <Btn
              disabled={!chapterId}
              tone="ghost"
              onClick={() => {
                const ch = chapters.find((x) => x.id === chapterId);
                ask({
                  title: tf("gm.clearChapterTitle", { uid }),
                  lines: [`${chapterId} · ${ch?.name ?? ""}`, t("gm.clearChapterLine")],
                  warn: t("gm.clearChapterWarn"),
                  commands: [`dungeon unlock chapter ${chapterId}`],
                });
              }}
            >
              {t("gm.clearChapter")}
            </Btn>
          </div>
          <div className="text-[11px] text-slate-600">{t("gm.stageNote2")}</div>
        </Card>

        {/* 材料（多选 + 数量）*/}
        <Card className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="text-sm font-medium text-slate-200">{t("gm.materials")}</div>
            <Btn tone="load" disabled={loadingMats} onClick={() => loadMaterials(matKind, matQuery)} className="!px-3 !py-1 text-xs">
              {t("gm.loadMaterials")}
            </Btn>
          </div>
          <div className="flex gap-2">
            <select
              className={inputCls}
              value={matKind}
              onChange={(e) => {
                const k = Number(e.target.value);
                setMatKind(k);
                loadMaterials(k, matQuery);
              }}
            >
              {matTypes.map((mt) => (
                <option key={mt.type} value={mt.type}>
                  {mt.name}
                </option>
              ))}
              {matTypes.length === 0 && <option value={1}>item</option>}
            </select>
            <input
              className={inputCls}
              value={matQuery}
              placeholder={t("gm.searchEn")}
              onChange={(e) => setMatQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") loadMaterials(matKind, matQuery);
              }}
            />
          </div>
          <div className="max-h-56 overflow-auto rounded-lg border border-[var(--line)] bg-black/25">
            {mats.map((m) => {
              const cn = cnOfMat(m.type, m.id);
              return (
                <label
                  key={m.id}
                  className="flex cursor-pointer items-center gap-2 border-b border-white/5 px-2 py-1 last:border-0 hover:bg-white/5"
                >
                  <input
                    type="checkbox"
                    checked={(matQty[m.id] ?? 0) > 0}
                    onChange={(e) =>
                      setMatQty((p) => {
                        const n = { ...p };
                        if (e.target.checked) n[m.id] = 10;
                        else delete n[m.id];
                        return n;
                      })
                    }
                  />
                  <span className="w-8 text-[10px] text-amber-400/80">{m.rare}★</span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-slate-200">
                    {lang === "en" ? m.name : cn || m.name}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {t("dex.have")}
                    {haveOf(KIND_LABEL[m.type] ?? "item", String(m.id)).toLocaleString()}
                  </span>
                  <span className="text-[10px] text-slate-600">{m.id}</span>
                  <input
                    className={numCls}
                    value={matQty[m.id] ?? ""}
                    placeholder="—"
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^\d]/g, "");
                      setMatQty((p) => {
                        const n = { ...p };
                        if (v) n[m.id] = Number(v);
                        else delete n[m.id];
                        return n;
                      });
                    }}
                  />
                </label>
              );
            })}
            {mats.length === 0 && (
              <div className="px-2 py-3 text-center text-[11px] text-slate-600">{t("gm.loadFirst")}</div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500">{tf("gm.selectedN", { n: matSelected.length })}</span>
            <Btn tone="primary" disabled={matSelected.length === 0} className="ml-auto" onClick={submitMats}>
              {t("gm.grantThese")}
            </Btn>
          </div>
        </Card>
      </div>

      <Card className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium text-slate-200">{t("gm.freeCmd")}</div>
          <Btn
            tone="ghost"
            className="!px-2.5 !py-1 text-xs"
            onClick={async () => {
              try {
                const r = await invoke<{ message?: string }>("gm_help");
                pushGmLog(`help → ${r?.message ?? ""}`);
                notify("ok", "help 已写入 GM 日志");
              } catch (e) {
                pushGmLog(`help 失败：${String(e)}`);
                notify("err", String(e));
              }
            }}
          >
            {t("gm.helpBtn")}
          </Btn>
        </div>
        <div className="flex gap-2">
          <input
            className={inputCls}
            value={freeCmd}
            placeholder={t("gm.freeCmdPlaceholder")}
            onChange={(e) => {
              setFreeCmd(e.target.value);
              setHistIdx(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && freeCmd.trim()) {
                runFreeCmd();
              } else if (e.key === "ArrowUp" && cmdHistory.length > 0) {
                e.preventDefault();
                const next = Math.min(cmdHistory.length - 1, histIdx + 1);
                setHistIdx(next);
                setFreeCmd(cmdHistory[next]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (histIdx <= 0) {
                  setHistIdx(-1);
                  setFreeCmd("");
                } else {
                  const next = histIdx - 1;
                  setHistIdx(next);
                  setFreeCmd(cmdHistory[next]);
                }
              }
            }}
          />
          <Btn disabled={!freeCmd.trim()} onClick={runFreeCmd}>
            {t("common.run")}
          </Btn>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[10px] text-slate-500">{t("gm.templates")}:</span>
          {CMD_TEMPLATES.map((tpl) => (
            <button
              key={tpl}
              type="button"
              onClick={() => {
                setFreeCmd(tpl);
                setHistIdx(-1);
              }}
              className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-emerald-400/40 hover:text-emerald-300"
            >
              {tpl.trim()}
            </button>
          ))}
        </div>
      </Card>

      <Card className="border-amber-500/25 bg-amber-950/10">
        <details>
          <summary className="cursor-pointer text-xs text-amber-300/90">{t("gm.advanced")}</summary>
          <div className="mt-3 flex flex-col gap-2">
            <label className="flex items-center gap-2 text-[11px] text-amber-200/80">
              <input type="checkbox" checked={advAck} onChange={(e) => setAdvAck(e.target.checked)} />
              {t("gm.advAck")}
            </label>
            <div className="flex flex-wrap gap-2">
              <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockSkins") + " · garment unlock all", "garment unlock all")}>
                {t("gm.unlockSkins")}
              </Btn>
              <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockBgm") + " · bgm unlock all", "bgm unlock all")}>
                {t("gm.unlockBgm")}
              </Btn>
              <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockBg") + " · background unlock all", "background unlock all")}>
                {t("gm.unlockBg")}
              </Btn>
              <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockAch") + " · achievement unlock all", "achievement unlock all")}>
                {t("gm.unlockAch")}
              </Btn>
              <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.guideAll") + " · guide complete all", "guide complete all")}>
                {t("gm.guideAll")}
              </Btn>
              <Btn
                tone="danger"
                disabled={!advAck}
                onClick={() => {
                  if (chapters.length === 0) return pushGmLog(t("gm.needLoadStages"));
                  ask({
                    title: t("gm.clearAllTitle"),
                    lines: chapters.slice(0, 10).map((c) => `${chapterCn[String(c.id)] || c.name}（${c.id}）`),
                    warn: tf("gm.clearAllWarn", { n: chapters.length }),
                    channel: "gm",
                    commands: chapters.map((c) => `dungeon unlock chapter ${c.id}`),
                  });
                }}
              >
                {t("gm.clearAllStages")}
              </Btn>
            </div>
            <div className="text-[11px] text-slate-500">{t("gm.advHint")}</div>
          </div>
        </details>
      </Card>

      <Card className="flex min-h-[140px] flex-col p-0">
        <div className="border-b border-[var(--line)] px-3 py-2 text-xs text-slate-400">{t("gm.log")}</div>
        <pre className="selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-3 py-2 text-[11.5px] leading-[1.6] text-slate-300">
          {gmLog.length ? gmLog.join("\n") : t("gm.noLog")}
        </pre>
      </Card>
    </>
  );
}
