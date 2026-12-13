import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t, tf, setLang, type Lang } from "./i18n";
import { Btn, Dot, Modal, img, inputCls, numCls } from "./components/ui";
import {
  BackupMeta,
  BatchResult,
  CartPreset,
  DexChapter,
  DexChar,
  DexItem,
  DexPsy,
  DexSkin,
  DexStage,
  Hero,
  Inventory,
  InvRow,
  KIND_LABEL,
  KIND_NUM,
  Page,
  Pending,
  Probe,
  Sel,
  Settings,
  Status,
  Toast,
  kindToken,
} from "./types";
import { RunPage } from "./pages/RunPage";
import { GmPage } from "./pages/GmPage";
import { ItemsPage } from "./pages/ItemsPage";
import { CharsPage } from "./pages/CharsPage";
import { PsyPage } from "./pages/PsyPage";
import { AccountPage } from "./pages/AccountPage";
import { PoolsPage } from "./pages/PoolsPage";
import { BackupPage } from "./pages/BackupPage";

export default function App() {
  const [page, setPage] = useState<Page>("run");
  const [lang, setLangState] = useState<Lang>(() => {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem("lang") : null;
    return v === "en" ? "en" : "zh";
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem("theme") : null;
    return v === "light" ? "light" : "dark";
  });
  const [settings, setSettings] = useState<Settings>({
    server_dir: "",
    client_dir: "",
    keep_logs: 10,
    player_uid: "",
    auto_backup: true,
    keep_backups: 20,
    keep_pinned: 50,
    backup_on_stop: true,
  });
  const [probe, setProbe] = useState<Probe | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "err" | "ok"; text: string } | null>(null);
  const inFlight = useRef(false);
  const lastStatusJson = useRef("");

  // GM
  const [uid, setUid] = useState("");
  const [advAck, setAdvAck] = useState(false);
  const [gmLog, setGmLog] = useState<string[]>([]);

  // 我的角色 & 背包
  const [ownedHeroes, setOwnedHeroes] = useState<Hero[]>([]);
  const [inv, setInv] = useState<Inventory | null>(null);
  const [ownedSkinIds, setOwnedSkinIds] = useState<Set<string>>(new Set());

  // 图鉴
  const [items, setItems] = useState<DexItem[]>([]);
  const [chars, setChars] = useState<DexChar[]>([]);
  const [skins, setSkins] = useState<DexSkin[]>([]);
  const [psy, setPsy] = useState<DexPsy[]>([]);
  const [stages, setStages] = useState<DexStage[]>([]);
  const [chaptersCn, setChaptersCn] = useState<DexChapter[]>([]);
  const [showIntro, setShowIntro] = useState(false);

  // 发货单（多选）& 预设包
  const [cart, setCart] = useState<Record<string, Sel>>({});
  const [bulkQty, setBulkQty] = useState("10");
  const [presets, setPresets] = useState<CartPreset[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  // 存档备份
  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [bkDir, setBkDir] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<BackupMeta | null>(null);

  // 二级确认 & 关窗询问 & 弹窗
  const [pending, setPending] = useState<Pending | null>(null);
  const [sendMode, setSendMode] = useState<"mail" | "gm">("gm");
  const [showCloseDlg, setShowCloseDlg] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [showCart, setShowCart] = useState(false);
  const [poolsDirty, setPoolsDirty] = useState(false);
  const [editingUid, setEditingUid] = useState(false);
  const [uidDraft, setUidDraft] = useState("");
  const [dangerPending, setDangerPending] = useState<{ label: string; command: string; step: 1 | 2; typed: string } | null>(null);

  const pushLogs = useCallback((lines: string[]) => setGmLog((prev) => [...lines.slice().reverse(), ...prev].slice(0, 300)), []);
  const pushGmLog = useCallback((line: string) => pushLogs([`${new Date().toLocaleTimeString()}  ${line}`]), [pushLogs]);

  const notify = useCallback((kind: "ok" | "err", text: string) => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 3500);
  }, []);

  const savePresets = useCallback(
    async (next: CartPreset[]) => {
      try {
        await invoke("presets_save", { presets: next });
        setPresets(next);
      } catch (e) {
        notify("err", String(e));
      }
    },
    [notify],
  );

  // ── 运行页状态轮询（仅在状态真实变化时触发重渲染） ──
  const refreshStatus = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await invoke<Status>("status");
      const raw = JSON.stringify(next);
      if (raw !== lastStatusJson.current) {
        lastStatusJson.current = raw;
        setStatus(next);
      }
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      inFlight.current = false;
    }
  }, []);

  const refreshProbe = useCallback(async () => {
    try {
      setProbe(await invoke<Probe>("probe"));
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    }
  }, []);

  useEffect(() => {
    setLang(lang);
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
    try {
      localStorage.setItem("lang", lang);
    } catch {
      /* 忽略 */
    }
  }, [lang]);

  useEffect(() => {
    document.documentElement.classList.toggle("theme-light", theme === "light");
    try {
      localStorage.setItem("theme", theme);
    } catch {
      /* 忽略 */
    }
  }, [theme]);

  useEffect(() => {
    (async () => {
      const s = await invoke<Settings>("get_settings");
      setSettings(s);
      setUid(s.player_uid || "");
      setShowIntro(!s.server_dir);
      try {
        setPresets(await invoke<CartPreset[]>("presets_list"));
      } catch {
        /* 忽略 */
      }
      await Promise.all([refreshProbe(), refreshStatus()]);
    })();
  }, [refreshProbe, refreshStatus]);

  useEffect(() => {
    const t1 = setInterval(refreshStatus, 1500);
    return () => clearInterval(t1);
  }, [refreshStatus]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen("close-requested", () => setShowCloseDlg(true)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const allReady = useMemo(() => !!status && status.ports.length > 0 && status.ports.every((p) => p.listening), [status]);

  const pick = async (which: "server_dir" | "client_dir") => {
    setBusy("pick");
    setMsg(null);
    try {
      const prompt = which === "server_dir" ? t("run.pickServer") : t("run.pickClient");
      const dir = await invoke<string | null>("pick_dir", { prompt });
      if (!dir) return;
      const next = { ...settings, [which]: dir };
      setSettings(next);
      await invoke("save_settings", { settings: next });
      await Promise.all([refreshProbe(), refreshStatus()]);
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const run = async (tag: string, fn: () => Promise<unknown>, okText?: (r: unknown) => string) => {
    setBusy(tag);
    setMsg(null);
    try {
      const r = await fn();
      if (okText) setMsg({ kind: "ok", text: okText(r) });
      else if (typeof r === "string") setMsg({ kind: "ok", text: r });
      await refreshStatus();
    } catch (e) {
      setMsg({ kind: "err", text: String(e) });
    } finally {
      setBusy(null);
    }
  };

  // ── GM 基础 ──
  const saveUid = async (value: string) => {
    setUid(value);
    const next = { ...settings, player_uid: value };
    setSettings(next);
    await invoke("save_settings", { settings: next });
  };

  const loadOnline = async () => {
    try {
      const r = await invoke<{ players?: string[] }>("gm_online");
      const players: string[] = r?.players ?? [];
      if (players.length === 1) {
        await saveUid(players[0]);
        pushGmLog(tf("log.boundOnline", { uid: players[0] }));
      } else if (players.length === 0) pushGmLog(t("log.noOnline"));
      else pushGmLog(tf("log.onlineList", { list: players.join(", ") }));
    } catch (e) {
      pushGmLog(tf("log.onlineFail", { e: String(e) }));
    }
  };

  const runBatch = async (commands: string[], onDone?: () => void) => {
    if (!uid.trim()) return pushGmLog(t("log.needUid"));
    if (commands.length === 0) return;
    try {
      const res = await invoke<BatchResult[]>("gm_batch", { playerUid: uid, commands });
      const lines: string[] = [];
      let ok = 0;
      for (const r of res) {
        if (r.retcode === 0) ok++;
        lines.push(`${new Date().toLocaleTimeString()}  ${r.retcode === 0 ? "✓" : "✗"} ${r.command} → ${r.message}`);
      }
      const summary = tf("log.batchDone", { ok, n: res.length });
      lines.push(`${new Date().toLocaleTimeString()}  ${summary}`);
      pushLogs(lines);
      notify(ok === res.length ? "ok" : "err", summary);
      onDone?.();
    } catch (e) {
      const msg = tf("log.batchFail", { e: String(e) });
      pushGmLog(msg);
      notify("err", msg);
    }
  };

  const ask = (p: Pending) => {
    setSendMode(p.channel === "mail" ? "mail" : "gm");
    setPending(p);
  };

  const exec = (command: string) => ask({ title: t("common.confirm"), lines: [command], commands: [command] });

  const danger = (label: string, command: string) => {
    if (!advAck) return pushGmLog(t("log.advNeedAck"));
    setDangerPending({ label, command, step: 1, typed: "" });
  };

  // ── 图鉴与背包加载 ──
  const loadDex = useCallback(async () => {
    try {
      const [a, b, c, d, e, f] = await Promise.all([
        invoke<DexItem[]>("dex_items"),
        invoke<DexChar[]>("dex_characters"),
        invoke<DexSkin[]>("dex_skins"),
        invoke<DexPsy[]>("dex_psycubes"),
        invoke<DexStage[]>("dex_stages"),
        invoke<DexChapter[]>("dex_chapters"),
      ]);
      setItems(a);
      setChars(b);
      setSkins(c);
      setPsy(d);
      setStages(e);
      setChaptersCn(f);
    } catch (e) {
      setMsg({ kind: "err", text: tf("log.dexFail", { e: String(e) }) });
    }
  }, []);

  useEffect(() => {
    loadDex();
  }, [loadDex]);

  const loadOwned = useCallback(async () => {
    if (!uid.trim()) return pushGmLog(t("log.needUidRoster"));
    try {
      const r = await invoke<{ heroes?: Hero[] }>("gm_heroes", { playerUid: Number(uid) });
      setOwnedHeroes(r?.heroes ?? []);
      pushGmLog(tf("log.rosterLoaded", { n: (r?.heroes ?? []).length }));
      const invData = await invoke<Inventory>("inventory", { playerUid: Number(uid) });
      setOwnedSkinIds(new Set((invData.skins ?? []).map(String)));
      setInv(invData);
    } catch (e) {
      pushGmLog(tf("log.rosterFail", { e: String(e) }));
    }
  }, [uid, pushGmLog]);

  const loadBackups = useCallback(async () => {
    try {
      setBackups(await invoke<BackupMeta[]>("backup_list"));
      setBkDir(await invoke<string>("backup_dir_path"));
    } catch (e) {
      setMsg({ kind: "err", text: tf("bk.restoreFail", { e: String(e) }) });
    }
  }, []);

  const loadInv = useCallback(async () => {
    if (!uid.trim()) return setInv(null);
    try {
      setInv(await invoke<Inventory>("inventory", { playerUid: Number(uid) }));
    } catch (e) {
      pushGmLog(tf("log.invFail", { e: String(e) }));
    }
  }, [uid, pushGmLog]);

  useEffect(() => {
    loadInv();
  }, [loadInv]);

  useEffect(() => {
    if (page === "backup") loadBackups();
  }, [page, loadBackups]);

  useEffect(() => {
    if (page === "items" || page === "gm" || page === "account") loadInv();
  }, [page, loadInv]);

  useEffect(() => {
    if ((page === "account" || page === "chars") && uid.trim()) loadOwned();
  }, [page, uid, loadOwned]);

  const invMap = useMemo(() => {
    const m: Record<string, number> = {};
    if (!inv) return m;
    const push = (rows: InvRow[], kind: string) => {
      for (const r of rows) m[`${kind}:${r.id}`] = r.quantity;
    };
    push(inv.items, "item");
    push(inv.currencies, "currency");
    push(inv.equips, "equipment");
    push(inv.power, "powerItem");
    push(inv.insight, "insightItem");
    return m;
  }, [inv]);

  const haveOf = useCallback((kind: string, id: string) => invMap[`${kind}:${id}`] ?? 0, [invMap]);

  const itemByKey = useMemo(() => {
    const m: Record<string, DexItem> = {};
    for (const it of items) m[`${it.ty}:${it.id}`] = it;
    return m;
  }, [items]);

  const charById = useMemo(() => {
    const m: Record<string, DexChar> = {};
    for (const c of chars) m[c.id] = c;
    return m;
  }, [chars]);

  const cnOfMat = useCallback(
    (type: number, id: number): string => {
      const ty = KIND_LABEL[type] ?? "item";
      if (ty === "hero") return charById[String(id)]?.name_cn ?? "";
      return itemByKey[`${ty}:${id}`]?.name_cn ?? "";
    },
    [charById, itemByKey],
  );

  const ownedHeroIds = useMemo(() => new Set(ownedHeroes.map((h) => String(h.id))), [ownedHeroes]);

  const chapterCn = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of chaptersCn) if (c.name_cn) m[c.id] = c.name_cn;
    return m;
  }, [chaptersCn]);

  const stageCn = useMemo(() => {
    const m: Record<string, string> = {};
    for (const st of stages) if (st.name_cn) m[st.id] = st.name_cn;
    return m;
  }, [stages]);

  const dn = useCallback((cn: string, en: string) => (lang === "en" ? en || cn : cn || en), [lang]);

  // ── 发货单 ──
  const cartRows = useMemo(() => Object.values(cart), [cart]);
  const cartCount = cartRows.length;

  const toggleSel = (kind: number, id: string, name: string, iconPath: string) => {
    if (!id) return;
    const key = `${kind}:${id}`;
    setCart((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = { key, kind, id, name, icon_path: iconPath, qty: kind === 9 ? 1 : Number(bulkQty) || 1 };
      return next;
    });
  };
  const setQty = (key: string, v: number) =>
    setCart((prev) => (prev[key] ? { ...prev, [key]: { ...prev[key], qty: v } } : prev));

  const submitCart = () => {
    const rows = cartRows.filter((r) => r.qty > 0 && r.id);
    if (rows.length === 0) return pushGmLog(t("log.nothingSelected"));
    ask({
      title: tf("dlg.toPlayer", { uid: uid || "?", n: rows.length }),
      lines: rows.map((r) => `${r.name}（id ${r.id}）× ${r.qty}`),
      warn: t("dlg.warn"),
      channel: "mail",
      mailTitle: t("dlg.mailTitle"),
      mailLines: rows.map((r) => ({ kind: r.kind, id: Number(r.id), count: r.qty })),
      commands: [],
      onDone: () => {
        setCart({});
        loadInv();
      },
    });
  };

  // ══════════════════ 渲染 ══════════════════
  return (
    <div className="flex h-full">
      <aside className="flex w-40 shrink-0 flex-col gap-1 border-r border-[var(--line)] bg-[var(--side)] p-3">
        <div className="mb-3 px-1">
          <div className="text-sm font-semibold tracking-tight">{t("app.name")}</div>
          <div className="text-[10px] text-slate-500">v0.2.0</div>
        </div>
        {(
          [
            ["run", "▶", "nav.run"],
            ["gm", "✦", "nav.gm"],
            ["items", "▣", "nav.items"],
            ["chars", "☺", "nav.chars"],
            ["psy", "◈", "nav.psy"],
            ["account", "☰", "nav.account"],
            ["backup", "⛁", "nav.backup"],
            ["pools", "🎲", "nav.pools"],
          ] as const
        ).map(([key, icon, labelKey]) => (
          <button
            key={key}
            onClick={() => setPage(key)}
            className={`flex items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors ${
              page === key
                ? "bg-emerald-500/15 font-medium text-emerald-300"
                : "text-slate-400 hover:bg-white/6 hover:text-slate-200"
            }`}
          >
            <span className={`h-4 w-[3px] rounded-full ${page === key ? "bg-emerald-400" : "bg-transparent"}`} />
            <span className="w-4 text-center text-[12px] opacity-70">{icon}</span>
            <span className="truncate">{t(labelKey)}</span>
            {key === "items" && cartCount > 0 && (
              <span className="ml-auto rounded-full bg-emerald-500/20 px-1.5 text-[10px] font-medium text-emerald-300">
                {cartCount}
              </span>
            )}
            {key === "pools" && poolsDirty && (
              <span className="ml-auto h-2 w-2 rounded-full bg-amber-400" title="未保存" />
            )}
          </button>
        ))}
        <div className="mt-auto flex flex-col gap-1">
          {/* 全局 UID 胶囊 */}
          <div className="mb-1 rounded-lg border border-[var(--line)] bg-black/20 px-2 py-1.5">
            <div className="flex items-center justify-between text-[10px] text-slate-500">
              <span>{t("side.uidLabel")}</span>
              <button
                type="button"
                onClick={loadOnline}
                title={t("gm.useOnline")}
                className="text-slate-400 hover:text-emerald-300"
              >
                ⟳
              </button>
            </div>
            {editingUid ? (
              <input
                autoFocus
                className={`${inputCls} mt-1 !px-1.5 !py-0.5 text-[11px]`}
                value={uidDraft}
                onChange={(e) => setUidDraft(e.target.value)}
                onBlur={async () => {
                  setEditingUid(false);
                  await saveUid(uidDraft.trim());
                }}
                onKeyDown={async (e) => {
                  if (e.key === "Enter") {
                    setEditingUid(false);
                    await saveUid(uidDraft.trim());
                  } else if (e.key === "Escape") {
                    setEditingUid(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setUidDraft(uid);
                  setEditingUid(true);
                }}
                className="mt-0.5 w-full truncate text-left font-mono text-[11px] text-slate-200 hover:text-emerald-300"
              >
                {uid || <span className="text-slate-500">{t("side.uidEmpty")}</span>}
              </button>
            )}
          </div>
          <button
            onClick={() => setLangState(lang === "zh" ? "en" : "zh")}
            className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-200"
          >
            <span className="w-4 text-center text-[12px] opacity-70">🌐</span>
            {lang === "zh" ? "English" : "中文"}
          </button>
          <button
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-200"
          >
            <span className="w-4 text-center text-[12px] opacity-70">{theme === "dark" ? "☀" : "🌙"}</span>
            {theme === "dark" ? t("theme.toLight").replace("☀  ", "") : t("theme.toDark").replace("🌙  ", "")}
          </button>
        </div>
        <div className="mt-2 flex flex-col gap-0.5 border-t border-[var(--line)] px-1 pt-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-1.5">
            <Dot on={allReady} />
            {allReady ? t("status.ready") : status?.running ? t("status.starting") : t("status.stopped")}
          </div>
          {status?.health && (
            <div className={`pl-4 text-[10px] ${status.health.ok ? "text-emerald-400/80" : "text-amber-400/90"}`}>
              {status.health.ok ? tf("status.healthOk", { n: status.health.online }) : t("status.healthFail")}
            </div>
          )}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {msg && (
          <div
            className={`flex items-start gap-2 whitespace-pre-wrap rounded-lg border px-3 py-2 text-xs ${
              msg.kind === "err"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            <span className="min-w-0 flex-1">{msg.text}</span>
            <button
              type="button"
              onClick={() => setMsg(null)}
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              ×
            </button>
          </div>
        )}

        {page === "run" && (
          <RunPage
            settings={settings}
            probe={probe}
            status={status}
            busy={busy}
            pick={pick}
            run={run}
            refreshProbe={refreshProbe}
            refreshStatus={refreshStatus}
            ask={ask}
            setMsg={setMsg}
          />
        )}

        {page === "gm" && (
          <GmPage
            lang={lang}
            uid={uid}
            setUid={setUid}
            saveUid={saveUid}
            loadOnline={loadOnline}
            status={status}
            gmLog={gmLog}
            pushGmLog={pushGmLog}
            ask={ask}
            exec={exec}
            danger={danger}
            advAck={advAck}
            setAdvAck={setAdvAck}
            haveOf={haveOf}
            cnOfMat={cnOfMat}
            chapterCn={chapterCn}
            stageCn={stageCn}
            loadInv={loadInv}
            notify={notify}
          />
        )}

        {page === "items" && (
          <ItemsPage
            items={items}
            inv={inv}
            uid={uid}
            loadInv={loadInv}
            haveOf={haveOf}
            dn={dn}
            cart={cart}
            setCart={setCart}
            cartCount={cartCount}
            bulkQty={bulkQty}
            setBulkQty={setBulkQty}
            toggleSel={toggleSel}
            setQty={setQty}
            submitCart={submitCart}
            presets={presets}
            savePresets={savePresets}
            notify={notify}
            onOpenCart={() => setShowCart(true)}
          />
        )}

        {page === "chars" && (
          <CharsPage
            chars={chars}
            skins={skins}
            uid={uid}
            ownedHeroIds={ownedHeroIds}
            ownedSkinIds={ownedSkinIds}
            loadOwned={loadOwned}
            dn={dn}
            ask={ask}
          />
        )}

        {page === "psy" && (
          <PsyPage
            psy={psy}
            inv={inv}
            uid={uid}
            loadInv={loadInv}
            haveOf={haveOf}
            dn={dn}
            cart={cart}
            setCart={setCart}
            cartCount={cartCount}
            toggleSel={toggleSel}
            submitCart={submitCart}
            ask={ask}
            pushGmLog={pushGmLog}
            notify={notify}
            onOpenCart={() => setShowCart(true)}
          />
        )}

        {page === "account" && (
          <AccountPage
            uid={uid}
            setUid={setUid}
            saveUid={saveUid}
            loadOnline={loadOnline}
            loadOwned={loadOwned}
            ownedHeroes={ownedHeroes}
            charById={charById}
            dn={dn}
            ask={ask}
            pushGmLog={pushGmLog}
          />
        )}

        {page === "pools" && <PoolsPage ask={ask} setMsg={setMsg} status={status} busy={busy} run={run} onDirtyChange={setPoolsDirty} />}

        {page === "backup" && (
          <BackupPage
            settings={settings}
            setSettings={setSettings}
            inv={inv}
            ownedHeroes={ownedHeroes}
            backups={backups}
            bkDir={bkDir}
            loadBackups={loadBackups}
            setRestoreTarget={setRestoreTarget}
            setMsg={setMsg}
          />
        )}
      </main>

      {/* ══ 首次运行引导 ══ */}
      {showIntro && (
        <Modal onClose={() => setShowIntro(false)}>
          <div className="border-b border-[var(--line)] px-5 py-4">
            <div className="text-base font-semibold text-slate-100">{t("ob.title")}</div>
            <div className="mt-1 text-[11px] leading-relaxed text-slate-400">{t("ob.desc")}</div>
          </div>
          <div className="flex flex-col gap-2 px-5 py-4 text-xs text-slate-300">
            <div>{t("ob.step1")}</div>
            <div>{t("ob.step2")}</div>
            <div>{t("ob.step3")}</div>
            <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-300/90">
              {t("ob.disclaimer")}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
            <Btn tone="ghost" onClick={() => setShowIntro(false)}>
              {t("ob.close")}
            </Btn>
            <Btn
              tone="primary"
              onClick={async () => {
                setShowIntro(false);
                setPage("run");
                await pick("server_dir");
              }}
            >
              {t("ob.go")}
            </Btn>
          </div>
        </Modal>
      )}

      {/* ══ 二级确认弹窗 ══ */}
      {pending && (
        <Modal onClose={() => setPending(null)}>
          <div className="border-b border-white/10 px-5 py-3">
            <div className="text-sm font-semibold text-slate-100">{pending.title}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">{tf("dlg.cmdCount", { n: pending.commands.length })}</div>
          </div>
          <div className="max-h-[50vh] overflow-auto px-5 py-3">
            <ul className="space-y-1">
              {pending.lines.map((l, i) => (
                <li key={i} className="flex gap-2 text-xs text-slate-200">
                  <span className="text-slate-600">{i + 1}.</span>
                  <span>{l}</span>
                </li>
              ))}
            </ul>
            {pending.warn && (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-300/90">
                ⚠ {pending.warn}
              </div>
            )}
          </div>
          {pending.channel === "mail" && (
            <div className="px-5 pb-2">
              <div className="mb-1.5 text-[11px] text-slate-400">{t("dlg.channel")}</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setSendMode("mail")}
                  className={`rounded-lg border p-2 text-left transition-colors ${
                    sendMode === "mail" ? "border-emerald-400/60 bg-emerald-500/10" : "border-white/10 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-block h-3 w-3 rounded-full border ${
                        sendMode === "mail" ? "border-emerald-400 bg-emerald-400" : "border-white/30"
                      }`}
                    />
                    <span className="text-xs font-medium text-slate-100">{t("dlg.mail")}</span>
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-500">{t("dlg.mailDesc")}</div>
                </button>
                <button
                  onClick={() => setSendMode("gm")}
                  className={`rounded-lg border p-2 text-left transition-colors ${
                    sendMode === "gm" ? "border-emerald-400/60 bg-emerald-500/10" : "border-white/10 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-block h-3 w-3 rounded-full border ${
                        sendMode === "gm" ? "border-emerald-400 bg-emerald-400" : "border-white/30"
                      }`}
                    />
                    <span className="text-xs font-medium text-slate-100">{t("dlg.direct")}</span>
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-500">{t("dlg.directDesc")}</div>
                </button>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 border-t border-white/10 px-5 py-3">
            <Btn tone="ghost" onClick={() => setPending(null)}>
              {t("common.cancel")}
            </Btn>
            <Btn
              tone="primary"
              onClick={async () => {
                const p2 = pending;
                setPending(null);
                const cmds =
                  p2.commands.length > 0
                    ? p2.commands
                    : (p2.mailLines ?? []).map((l) => {
                        const label = Object.keys(KIND_NUM).find((k) => KIND_NUM[k] === l.kind) ?? "item";
                        return `material ${kindToken(label)} ${l.id} ${l.count}`;
                      });
                if (p2.channel !== "mail" && cmds.length === 0) {
                  p2.onDone?.();
                  return;
                }
                if (!uid.trim()) return pushGmLog(t("log.needUid"));
                const useMail = p2.channel === "mail" && sendMode === "mail";
                if (useMail) {
                  try {
                    const id = await invoke<number>("send_mail", {
                      playerUid: Number(uid),
                      title: p2.mailTitle ?? t("dlg.mailTitle"),
                      content: tf("dlg.mailBody", { n: (p2.mailLines ?? []).length }),
                      lines: p2.mailLines ?? [],
                    });
                    const sentMsg = tf("log.mailSent", { id });
                    pushGmLog(sentMsg);
                    notify("ok", sentMsg);
                    p2.onDone?.();
                  } catch (e) {
                    const failMsg = tf("log.mailFail", { e: String(e) });
                    pushGmLog(failMsg);
                    notify("err", failMsg);
                  }
                  return;
                }
                runBatch(cmds, p2.onDone);
              }}
            >
              {t("common.confirm")}
            </Btn>
          </div>
        </Modal>
      )}

      {/* ══ 恢复确认 ══ */}
      {restoreTarget && (
        <Modal onClose={() => setRestoreTarget(null)}>
          <div className="border-b border-[var(--line)] px-5 py-3">
            <div className="text-sm font-semibold text-slate-100">{t("bk.restoreTitle")}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">{restoreTarget.file}</div>
          </div>
          <div className="px-5 py-3">
            <div className="text-xs text-slate-200">{new Date(restoreTarget.created_at).toLocaleString()}</div>
            <div className="mt-1 text-[11px] text-slate-500">
              {tf("bk.stats", { u: restoreTarget.users, h: restoreTarget.heroes, i: restoreTarget.items, e: restoreTarget.equips })}
            </div>
            <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-300/90">
              {t("bk.restoreBody")}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
            <Btn tone="ghost" onClick={() => setRestoreTarget(null)}>
              {t("common.cancel")}
            </Btn>
            <Btn
              tone="primary"
              onClick={async () => {
                const target = restoreTarget;
                setRestoreTarget(null);
                try {
                  const safety = await invoke<string>("backup_restore", { file: target.file });
                  setMsg({ kind: "ok", text: tf("bk.restoreOk", { file: safety }) });
                  await Promise.all([loadBackups(), refreshProbe()]);
                } catch (e) {
                  setMsg({ kind: "err", text: tf("bk.restoreFail", { e: String(e) }) });
                }
              }}
            >
              {t("bk.restore")}
            </Btn>
          </div>
        </Modal>
      )}

      {/* ══ 关窗确认（服务端仍在运行）══ */}
      {showCloseDlg && (
        <Modal onClose={() => { if (!exiting) setShowCloseDlg(false); }}>
          <div className="border-b border-[var(--line)] px-5 py-3">
            <div className="text-sm font-semibold text-slate-100">{t("close.title")}</div>
          </div>
          <div className="px-5 py-4 text-xs text-slate-300">{t("close.desc")}</div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
            <Btn tone="ghost" disabled={exiting} onClick={() => setShowCloseDlg(false)}>
              {t("common.cancel")}
            </Btn>
            <Btn
              tone="ghost"
              disabled={exiting}
              onClick={async () => {
                setShowCloseDlg(false);
                await invoke("hide_to_tray");
              }}
            >
              {t("close.tray")}
            </Btn>
            <Btn
              tone="default"
              disabled={exiting}
              onClick={async () => {
                setExiting(true);
                await invoke("app_exit", { stop: false });
              }}
            >
              {t("close.keepBg")}
            </Btn>
            <Btn
              tone="danger"
              disabled={exiting}
              onClick={async () => {
                setExiting(true);
                await invoke("app_exit", { stop: true });
              }}
            >
              {t("close.stopExit")}
            </Btn>
          </div>
        </Modal>
      )}

      {/* ══ 发货单清单预览 ══ */}
      {showCart && (
        <Modal onClose={() => setShowCart(false)}>
          <div className="border-b border-[var(--line)] px-5 py-3">
            <div className="text-sm font-semibold text-slate-100">{tf("cart.title", { n: cartCount })}</div>
          </div>
          <div className="max-h-[55vh] overflow-auto px-5 py-3">
            {cartRows.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">{t("cart.empty")}</div>
            ) : (
              <div className="flex flex-col gap-2">
                {cartRows.map((row) => (
                  <div key={row.key} className="flex items-center gap-3 rounded-lg border border-[var(--line)] bg-black/20 px-3 py-2">
                    <div className="h-9 w-9 shrink-0 overflow-hidden rounded bg-black/30">
                      {row.icon_path ? <img src={img(row.icon_path)} alt="" className="h-9 w-9 object-contain" /> : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs text-slate-200">{row.name}</div>
                      <div className="text-[10px] text-slate-500">id {row.id}</div>
                    </div>
                    <input
                      className={numCls}
                      value={row.qty}
                      onChange={(e) => setQty(row.key, Number(e.target.value.replace(/[^\d]/g, "")) || 0)}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setCart((prev) => {
                          const next = { ...prev };
                          delete next[row.key];
                          return next;
                        })
                      }
                      className="px-1.5 text-sm text-slate-500 hover:text-rose-400"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
            <Btn tone="ghost" onClick={() => setCart({})} disabled={cartCount === 0}>
              {t("common.clear")}
            </Btn>
            <Btn tone="ghost" onClick={() => setShowCart(false)}>
              {t("common.close")}
            </Btn>
            <Btn
              tone="primary"
              disabled={cartCount === 0}
              onClick={() => {
                setShowCart(false);
                submitCart();
              }}
            >
              {t("dex.addToPlayer")}
            </Btn>
          </div>
        </Modal>
      )}

      {/* ══ 高危操作两步弹窗 ══ */}
      {dangerPending && (
        <Modal onClose={() => setDangerPending(null)}>
          <div className="border-b border-rose-500/30 px-5 py-3">
            <div className="text-sm font-semibold text-rose-300">{t("danger.title")}</div>
            <div className="mt-0.5 text-[11px] text-slate-400">{dangerPending.label}</div>
          </div>
          <div className="px-5 py-4 text-xs text-slate-300">
            {dangerPending.step === 1 ? (
              <div className="flex flex-col gap-2">
                <div>{t("danger.typeHint")}</div>
                <input
                  autoFocus
                  className={inputCls}
                  value={dangerPending.typed}
                  placeholder="CONFIRM"
                  onChange={(e) => setDangerPending({ ...dangerPending, typed: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && dangerPending.typed === "CONFIRM") {
                      setDangerPending({ ...dangerPending, step: 2 });
                    }
                  }}
                />
              </div>
            ) : (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-amber-300/90">
                {tf("danger.finalWarn", { uid: uid || "?" })}
                <div className="mt-1 font-mono text-[11px] text-slate-300">{dangerPending.command}</div>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
            <Btn tone="ghost" onClick={() => setDangerPending(null)}>
              {t("common.cancel")}
            </Btn>
            {dangerPending.step === 1 ? (
              <Btn
                tone="danger"
                disabled={dangerPending.typed !== "CONFIRM"}
                onClick={() => setDangerPending({ ...dangerPending, step: 2 })}
              >
                {t("danger.next")}
              </Btn>
            ) : (
              <Btn
                tone="danger"
                onClick={() => {
                  const cmd = dangerPending.command;
                  setDangerPending(null);
                  runBatch([cmd]);
                }}
              >
                {t("danger.execute")}
              </Btn>
            )}
          </div>
        </Modal>
      )}

      {/* ══ 全局 Toast ══ */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur ${
                toast.kind === "err"
                  ? "border-rose-500/40 bg-rose-950/90 text-rose-200"
                  : "border-emerald-500/40 bg-emerald-950/90 text-emerald-200"
              }`}
            >
              {toast.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
