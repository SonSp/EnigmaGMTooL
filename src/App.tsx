import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { t, tf, tCat, setLang, type Lang } from "./i18n";

// ══════════════════ 类型 ══════════════════

type Settings = {
  server_dir: string;
  client_dir: string;
  keep_logs: number;
  player_uid: string;
  auto_backup: boolean;
  keep_backups: number;
  keep_pinned: number;
  backup_on_stop: boolean;
};
type PortState = { label: string; port: number; listening: boolean; owner: string | null };
type Probe = {
  server_dir: string;
  config_found: boolean;
  data_ok: boolean;
  client_ok: boolean;
  token: string;
  db_path: string;
  ports: { sdk: number; game: number; muip: number; gm: number };
  exes: { name: string; present: boolean }[];
  errors: string[];
  warnings: string[];
};
type Status = { running: boolean; session_dir: string | null; procs: { name: string; running: boolean }[]; ports: PortState[] };
type Chapter = { id: number; name: string };
type Episode = { id: number; chapterId: number; name: string };
type MatType = { type: number; name: string };
type MatItem = { type: number; id: number; name: string; rawName: string; rare: number };
type HeroRank = { rank: number; levelOffset: number; maxLevel: number };
type Hero = {
  id: number;
  name: string;
  level: number;
  resonance: number;
  portraitLevel: number;
  destinyRank: number;
  destinyStone: number;
  rank: number;
  ranks: HeroRank[];
  maxEditableResonance: number;
  maxDestinyRank: number;
  destinyStones: { id: number; name: string; unlocked: boolean }[];
};
type BatchResult = { command: string; retcode: number; message: string };

type DexItem = {
  id: string;
  ty: string;
  name_cn: string;
  name_en: string;
  rare: string;
  category: string;
  group: string;
  icon: string;
  icon_path: string;
  note: string;
};
type DexChar = {
  id: string;
  name_cn: string;
  name_en: string;
  rare: string;
  avatar_path: string;
  splash_path: string;
  note: string;
};
type DexPsy = {
  id: string;
  name_cn: string;
  name_en: string;
  rare: string;
  icon_path: string;
  material: string;
};
type DexStage = { id: string; chapter_id: string; code: string; name_cn: string; name_en: string };
type DexChapter = { id: string; code: string; name_cn: string };
type DexSkin = {
  id: string;
  char_id: string;
  name_cn: string;
  name_en: string;
  rare: string;
  kind: string;
  image_path: string;
  note: string;
  gain: string;
};

/** 通用选中项：物品图鉴与心相图鉴共用同一个「选中集合」 */
type Sel = { key: string; kind: number; id: string; name: string; icon_path: string; qty: number };

type InvRow = { kind: string; id: string; quantity: number };
type Inventory = {
  items: InvRow[];
  currencies: InvRow[];
  equips: InvRow[];
  power: InvRow[];
  insight: InvRow[];
  skins: string[];
  psy_owned: { uid: number; equip_id: number; level: number; break_lv: number; refine_lv: number }[];
};
type MailLine = { kind: number; id: number; count: number };

/** 二级确认弹窗内容 */
type Pending = {
  title: string;
  lines: string[];
  commands: string[];
  /** mail = 走邮件（一次领取，无弹窗刷屏）；gm = GM 直发（角色/服装） */
  channel?: "mail" | "gm";
  mailLines?: MailLine[];
  mailTitle?: string;
  warn?: string;
  onDone?: () => void;
};

const TABS = ["sdkserver", "gameserver", "muipserver"] as const;
type Tab = (typeof TABS)[number];
type Page = "run" | "gm" | "items" | "chars" | "account" | "psy" | "backup" | "pools";
const ALL = "__all__";

type PoolEntry = {
  id: string;
  cand: number[];
  major: string;
  version: string;
  ptype: string;
  name_cn: string;
  name_en: string;
  start: string;
  end: string;
  up: string;
  cover_path: string;
  pick: string;
  pnote: string;
};
type PoolsConfig = { ids: number[]; toml_path: string; found: boolean };

type BackupMeta = {
  file: string;
  created_at: number;
  note: string;
  size: number;
  heroes: number;
  items: number;
  equips: number;
  users: number;
  /** 各章已通关关数，如 "101:16,102:15"（v0.1.2 起才有） */
  chapters?: string;
};

const KIND_LABEL: Record<number, string> = {
  1: "item",
  2: "currency",
  3: "playerExp",
  4: "hero",
  5: "heroSkin",
  9: "equipment",
  10: "powerItem",
  13: "blockPackage",
  24: "insightItem",
};

/**
 * GM 命令里的类型 token 与「显示名」不是一套：
 * enigma 的 MaterialKind::parse 只认 skin/skins，而 label() 返回 heroSkin。
 * 其余类型名字恰好大小写无关地能对上，只有 skin 这一类必须转换。
 */
const kindToken = (label: string): string => (label === "heroSkin" ? "skin" : label);

/** 类型名 → GM/邮件里的数字编号（与 enigma MaterialKind 一致） */
const KIND_NUM: Record<string, number> = {
  item: 1,
  currency: 2,
  playerExp: 3,
  hero: 4,
  heroSkin: 5,
  equipment: 9,
  powerItem: 10,
  blockPackage: 13,
  insightItem: 24,
};

// ══════════════════ 小组件 ══════════════════

function Dot({ on }: { on: boolean }) {
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${on ? "bg-emerald-400 shadow-[0_0_8px] shadow-emerald-400/60" : "bg-slate-600"}`} />;
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 ${className}`}>{children}</div>;
}

function Btn({
  children,
  onClick,
  disabled,
  tone = "default",
  className = "",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "default" | "primary" | "danger" | "ghost" | "load";
  className?: string;
}) {
  const tones: Record<string, string> = {
    default: "bg-white/8 hover:bg-white/14 text-slate-100 border-white/10",
    primary: "bg-emerald-500/90 hover:bg-emerald-500 text-black border-emerald-400/40 font-semibold",
    danger: "bg-rose-500/85 hover:bg-rose-500 text-white border-rose-400/40",
    ghost: "bg-transparent hover:bg-white/8 text-slate-300 border-white/10",
    load: "bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border-sky-400/40 font-medium",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg border px-3.5 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${tones[tone]} ${className}`}
    >
      {children}
    </button>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
        active ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300" : "border-white/10 text-slate-400 hover:text-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

function Badge({ text }: { text: string }) {
  return <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-slate-400">{text}</span>;
}

function Stars({ rare }: { rare: string | number }) {
  const n = Math.max(0, Math.min(6, Number(rare) || 0));
  return <span className="text-[10px] tracking-tight text-amber-400/90">{"★".repeat(n)}</span>;
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="max-h-full w-full max-w-2xl overflow-auto rounded-2xl border border-white/12 bg-[var(--card)]" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-white/10 bg-black/35 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-400/50";
const numCls =
  "w-16 rounded-md border border-white/10 bg-black/40 px-1.5 py-1 text-center text-xs text-slate-100 outline-none focus:border-emerald-400/50";

// ══════════════════ 主界面 ══════════════════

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
  const [tab, setTab] = useState<Tab>("gameserver");
  const [log, setLog] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "err" | "ok"; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const logRef = useRef<HTMLPreElement>(null);
  const inFlight = useRef(false);

  // GM
  const [uid, setUid] = useState("");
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
  const [advAck, setAdvAck] = useState(false);
  const [gmLog, setGmLog] = useState<string[]>([]);

  // 我的角色
  const [ownedHeroes, setOwnedHeroes] = useState<Hero[]>([]);
  const [inv, setInv] = useState<Inventory | null>(null);
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [heroEdit, setHeroEdit] = useState<Record<number, { level?: string; rank?: string; reso?: string; portrait?: string; destiny?: string; destinyRank?: string; stone?: string }>>({});

  // 图鉴
  const [items, setItems] = useState<DexItem[]>([]);
  const [chars, setChars] = useState<DexChar[]>([]);
  const [skins, setSkins] = useState<DexSkin[]>([]);
  const [psy, setPsy] = useState<DexPsy[]>([]);
  const [stages, setStages] = useState<DexStage[]>([]);
  const [chaptersCn, setChaptersCn] = useState<DexChapter[]>([]);
  const [pQuery, setPQuery] = useState("");
  const [pRare, setPRare] = useState(0);
  const [pOnlyOwned, setPOnlyOwned] = useState(false);
  const [psyView, setPsyView] = useState<"dex" | "mine">("dex");
  const [showIntro, setShowIntro] = useState(false);
  const [psyEdit, setPsyEdit] = useState<Record<number, { level?: string; brk?: string; ref?: string }>>({});
  const [psyMatQty, setPsyMatQty] = useState<Record<string, string>>({});
  const [ownedSkinIds, setOwnedSkinIds] = useState<Set<string>>(new Set());
  const [iQuery, setIQuery] = useState("");
  const [iCat, setICat] = useState(ALL);
  const [iRare, setIRare] = useState(0);
  const [cQuery, setCQuery] = useState("");
  const [cRare, setCRare] = useState(0);
  const [aRare, setARare] = useState(0);
  const [selChar, setSelChar] = useState<DexChar | null>(null);

  // 发货单（多选）
  const [cart, setCart] = useState<Record<string, Sel>>({});
  const [bulkQty, setBulkQty] = useState("10");
  const [psyQty, setPsyQty] = useState("1");

  // 存档备份
  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [bkNote, setBkNote] = useState("");
  const [bkDir, setBkDir] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<BackupMeta | null>(null);

  // 卡池
  const [pools, setPools] = useState<PoolEntry[]>([]);
  const [enabledIds, setEnabledIds] = useState<Set<number>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<number>>(new Set());
  const [poolQuery, setPoolQuery] = useState("");
  const [poolOnlyOn, setPoolOnlyOn] = useState(false);
  const [selMajor, setSelMajor] = useState("all");
  const [selVer, setSelVer] = useState("all");


  // 二级确认
  const [pending, setPending] = useState<Pending | null>(null);
  const [sendMode, setSendMode] = useState<"mail" | "gm">("gm");

  const pushLogs = (lines: string[]) => setGmLog((prev) => [...lines.slice().reverse(), ...prev].slice(0, 300));
  const pushGmLog = (line: string) => pushLogs([`${new Date().toLocaleTimeString()}  ${line}`]);

  // ── 运行页 ──
  const refreshStatus = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      setStatus(await invoke<Status>("status"));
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

  const pullLog = useCallback(async () => {
    try {
      const text = await invoke<string>("log_tail", { which: tab, lines: 300 });
      setLog((prev) => (prev === text ? prev : text));
    } catch {
      /* 静默 */
    }
  }, [tab]);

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
      await Promise.all([refreshProbe(), refreshStatus()]);
    })();
  }, [refreshProbe, refreshStatus]);

  useEffect(() => {
    const t1 = setInterval(refreshStatus, 1500);
    const t2 = setInterval(pullLog, 1500);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
    };
  }, [refreshStatus, pullLog]);

  useEffect(() => {
    pullLog();
  }, [pullLog, tick]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  const allReady = useMemo(() => !!status && status.ports.length > 0 && status.ports.every((p) => p.listening), [status]);

  const pick = async (which: "server_dir" | "client_dir") => {
    setBusy("pick");
    setMsg(null);
    try {
      const prompt =
        which === "server_dir"
          ? t("run.pickServer")
          : t("run.pickClient");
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

  const run = async (tag: string, fn: () => Promise<unknown>, okText?: (r: any) => string) => {
    setBusy(tag);
    setMsg(null);
    try {
      const r = await fn();
      if (okText) setMsg({ kind: "ok", text: okText(r) });
      else if (typeof r === "string") setMsg({ kind: "ok", text: r });
      await refreshStatus();
      setTick((n) => n + 1);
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
      const r = await invoke<any>("gm_online");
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
      lines.push(`${new Date().toLocaleTimeString()}  ${tf("log.batchDone", { ok, n: res.length })}`);
      pushLogs(lines);
      onDone?.();
    } catch (e) {
      pushGmLog(tf("log.batchFail", { e: String(e) }));
    }
  };

  const ask = (p: Pending) => {
    setSendMode(p.channel === "mail" ? "mail" : "gm");
    setPending(p);
  };

  const exec = (command: string) => ask({ title: t("common.confirm"), lines: [command], commands: [command] });

  const danger = (label: string, command: string) => {
    if (!advAck) return pushGmLog(t("log.advNeedAck"));
    const typed = window.prompt(`${t("adv.typeConfirm")}\n${label}`);
    if (typed !== "CONFIRM") return pushGmLog(t("log.advCancelled"));
    if (!window.confirm(`${t("adv.step2")}\n${label}`)) return;
    if (!window.confirm(`${t("adv.step3")}\n${label}`)) return;
    runBatch([command]);
  };

  // ── 数据 ──
  const loadDungeons = async () => {
    try {
      const r = await invoke<any>("gm_dungeons");
      setChapters(r?.chapters ?? []);
      setEpisodes(r?.episodes ?? []);
      if ((r?.chapters ?? []).length) setChapterId((p) => p || r.chapters[0].id);
      pushGmLog(tf("log.stagesLoaded", { c: (r?.chapters ?? []).length, e: (r?.episodes ?? []).length }));
    } catch (e) {
      pushGmLog(tf("log.stagesFail", { e: String(e) }));
    }
  };

  const loadMaterials = useCallback(async (kind: number, q: string) => {
    try {
      const r = await invoke<any>("gm_materials", { kind: kind || 1, q: q || null });
      setMatTypes(r?.types ?? []);
      setMats(r?.items ?? []);
      setMatQty({});
      pushGmLog(tf("log.matsLoaded", { n: (r?.items ?? []).length }));
    } catch (e) {
      pushGmLog(tf("log.matsFail", { e: String(e) }));
    }
  }, []);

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
      const r = await invoke<any>("gm_heroes", { playerUid: Number(uid) });
      setOwnedHeroes(r?.heroes ?? []);
      pushGmLog(tf("log.rosterLoaded", { n: (r?.heroes ?? []).length }));
      // 皮肤持有：直接取数据库 hero_all_skins（由 inventory 一并返回）
      const invData = await invoke<Inventory>("inventory", { playerUid: Number(uid) });
      setOwnedSkinIds(new Set((invData.skins ?? []).map(String)));
      setInv(invData);
    } catch (e) {
      pushGmLog(tf("log.rosterFail", { e: String(e) }));
    }
  }, [uid, skins, pushGmLog]);

  const loadPools = useCallback(async () => {
    try {
      const [cat, cfg] = await Promise.all([
        invoke<PoolEntry[]>("pools_catalog"),
        invoke<PoolsConfig>("pools_get"),
      ]);
      setPools(cat);
      setEnabledIds(new Set(cfg.ids));
      setSavedIds(new Set(cfg.ids));
    } catch (e) {
      setMsg({ kind: "err", text: tf("pools.saveFail", { e: String(e) }) });
    }
  }, []);

  const poolOn = (p: PoolEntry) => !!p.pick && enabledIds.has(Number(p.pick));

  /** 大版本列表（含池数） */
  const poolMajors = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pools) m.set(p.major, (m.get(p.major) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => Number(b[0]) - Number(a[0]));
  }, [pools]);

  /** 当前大版本下的小版本列表（含池数） */
  const poolVersions = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pools) {
      if (selMajor !== "all" && p.major !== selMajor) continue;
      m.set(p.version, (m.get(p.version) ?? 0) + 1);
    }
    return [...m.entries()].sort(
      (a, b) => Number(b[0].split(".")[1] ?? 0) - Number(a[0].split(".")[1] ?? 0),
    );
  }, [pools, selMajor]);

  /** 先扁平筛选，再分组（简单可靠） */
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

  /** 大版本 → 版本 → 池 */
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
          setMsg({ kind: "ok", text: tf("pools.saved", { bak }) });
        } catch (e) {
          setMsg({ kind: "err", text: tf("pools.saveFail", { e: String(e) }) });
        }
      },
    });
  };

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
  }, [uid]);

  useEffect(() => {
    loadInv();
  }, [loadInv]);

  useEffect(() => {
    if (page === "pools") loadPools();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    if (page === "backup") loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    if (page === "items" || page === "gm" || page === "account") loadInv();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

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

  const haveOf = (kind: string, id: string) => invMap[`${kind}:${id}`] ?? 0;

  useEffect(() => {
    if ((page === "account" || page === "chars") && uid.trim()) loadOwned();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // ── 名称映射（英文 → 中文）──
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

  const cnOfMat = (type: number, id: number): string => {
    const t = KIND_LABEL[type] ?? "item";
    if (t === "hero") return charById[String(id)]?.name_cn ?? "";
    return itemByKey[`${t}:${id}`]?.name_cn ?? "";
  };
  const ownedHeroIds = useMemo(() => new Set(ownedHeroes.map((h) => String(h.id))), [ownedHeroes]);

  // 章节 id → 中文名
  const chapterCn = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of chaptersCn) if (c.name_cn) m[c.id] = c.name_cn;
    return m;
  }, [chaptersCn]);

  // 关卡 id → 中文名
  const stageCn = useMemo(() => {
    const m: Record<string, string> = {};
    for (const st of stages) if (st.name_cn) m[st.id] = st.name_cn;
    return m;
  }, [stages]);

  // 心相筛选
  const shownPsy = useMemo(() => {
    const q = pQuery.trim().toLowerCase();
    return psy
      .filter((x) => {
        if (pRare && Number(x.rare) !== pRare) return false;
        if (pOnlyOwned && haveOf("equipment", x.id) <= 0) return false;
        if (!q) return true;
        return x.name_cn.toLowerCase().includes(q) || x.name_en.toLowerCase().includes(q) || x.id.includes(q);
      })
      .sort((a, b) => Number(b.rare) - Number(a.rare) || Number(a.id) - Number(b.id));
  }, [psy, pRare, pQuery, pOnlyOwned, invMap]);

  /** 增幅素材（置顶展示，可自选数量） */
  const psyMaterials = useMemo(() => psy.filter((p) => p.material === "1"), [psy]);

  /** 图鉴主列表：排除增幅素材；已拥有的沉底 */
  const shownPsyDex = useMemo(() => {
    const owned = new Set((inv?.psy_owned ?? []).map((x) => x.equip_id));
    return shownPsy
      .filter((p) => p.material !== "1")
      .sort((a, b) => {
        const oa = owned.has(Number(a.id)) ? 1 : 0;
        const ob = owned.has(Number(b.id)) ? 1 : 0;
        if (oa !== ob) return oa - ob; // 已拥有的排后面
        return Number(b.rare) - Number(a.rare) || Number(a.id) - Number(b.id);
      });
  }, [shownPsy, inv]);

  // 我的角色：按星级筛选 + 高星在前
  const shownOwned = useMemo(() => {
    return ownedHeroes
      .filter((h) => {
        if (!aRare) return true;
        return Number(charById[String(h.id)]?.rare ?? 0) === aRare;
      })
      .sort((a, b) => a.id - b.id);
  }, [ownedHeroes, aRare, charById]);

  const ownedRareCount = useMemo(() => {
    const m: Record<number, number> = {};
    for (const h of ownedHeroes) {
      const r = Number(charById[String(h.id)]?.rare ?? 0);
      if (r) m[r] = (m[r] ?? 0) + 1;
    }
    return m;
  }, [ownedHeroes, charById]);

  // ── 图鉴筛选 ──
  const iCats = useMemo(() => {
    const set = new Set(items.map((i) => i.category).filter(Boolean));
    return [ALL, ...Array.from(set)];
  }, [items]);

  const nid = (s: string) => Number(s) || 0;
  const shownItems = useMemo(() => {
    const q = iQuery.trim().toLowerCase();
    return items.filter((it) => {
      if (iCat !== ALL && it.category !== iCat) return false;
      if (iRare && Number(it.rare) !== iRare) return false;
      if (onlyOwned && haveOf(it.ty, it.id) <= 0) return false;
      if (!q) return true;
      return it.name_cn.toLowerCase().includes(q) || it.name_en.toLowerCase().includes(q) || it.id.includes(q);
    }).sort((a, b) => nid(a.id) - nid(b.id));
  }, [items, iCat, iRare, iQuery, onlyOwned, invMap]);

  const shownChars = useMemo(() => {
    const q = cQuery.trim().toLowerCase();
    return chars
      .filter((c) => {
        if (cRare && Number(c.rare) !== cRare) return false;
        if (!q) return true;
        return c.name_cn.toLowerCase().includes(q) || c.name_en.toLowerCase().includes(q) || c.id.includes(q);
      })
      .sort((a, b) => nid(a.id) - nid(b.id));
  }, [chars, cRare, cQuery]);

  const selSkins = useMemo(() => (selChar ? skins.filter((s) => s.char_id === selChar.id) : []), [skins, selChar]);

  const visibleEpisodes = episodes.filter((e) => !chapterId || e.chapterId === chapterId);
  const ports = status?.ports ?? [];
  const img = (p: string) => (p ? convertFileSrc(p) : "");
  /** 数据名称：英文模式下优先显示官方英文名 */
  const dn = (cn: string, en: string) => (lang === "en" ? en || cn : cn || en);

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
  const isSel = (kind: number, id: string) => !!cart[`${kind}:${id}`];
  const selQty = (kind: number, id: string) => cart[`${kind}:${id}`]?.qty ?? 0;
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

  // ── 材料批量（GM 页）──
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

  // ── 角色修改 ──
  /** 洞悉档位定义（来自 /api/heroes 的 ranks，levelOffset + 显示等级 = 数据库 level） */
  const rankOf = (h: Hero, rank: number) => h.ranks?.find((r) => r.rank === rank) ?? h.ranks?.[0];
  /** API 的 level 已经是「显示等级」，写库时才需要加 levelOffset */
  const dispLevelOf = (h: Hero) => Math.max(1, h.level);

  const submitHeroEdit = (h: Hero, mode: "set" | "materials" = "set") => {
    const e = heroEdit[h.id] ?? {};
    const targetRank = Number(e.rank ?? h.rank);
    const rk = rankOf(h, targetRank);
    const dispLv = Number(e.level ?? dispLevelOf(h));
    const dbLevel = (rk?.levelOffset ?? 0) + dispLv;
    const reso = Number(e.reso ?? h.resonance);
    const portrait = Number(e.portrait ?? h.portraitLevel);
    const name = charById[String(h.id)]?.name_cn || h.name;
    const cmds: string[] = [];
    const lines: string[] = [];

    const wantDestiny = Number(e.destinyRank ?? h.destinyRank) || 0;
    const wantStone = Number(e.stone ?? h.destinyStone) || 0;

    if (mode === "materials") {
      // 有狂想的角色带上 destinyRank / stoneId，让它把狂想材料一并补足
      const destinyArgs =
        h.maxDestinyRank > 0 && wantDestiny >= 1 ? ` ${wantDestiny} ${wantStone}` : "";
      cmds.push(`hero upgrade materials ${h.id} ${dbLevel} ${reso}${destinyArgs}`);
      lines.push(`${name}: ${t("acc.fillHint")}`);
      lines.push(
        `洞悉 ${targetRank} / Lv${dispLv} / ${t("acc.reso")} ${reso}` +
          (destinyArgs ? ` / ${t("acc.destiny")} ${wantDestiny}` : ""),
      );
    } else {
      if (dbLevel !== h.level) {
        cmds.push(`hero level ${h.id} ${dbLevel}`);
        lines.push(`${name}: ${t("acc.level")} ${dispLevelOf(h)} → ${dispLv}（洞悉 ${targetRank}）`);
      }
      if (reso !== h.resonance) {
        cmds.push(`hero resonance ${h.id} ${reso}`);
        lines.push(`${name}: ${t("acc.reso")} ${h.resonance} → ${reso}`);
      }
      if (portrait !== h.portraitLevel) {
        cmds.push(`hero portrait ${h.id} ${portrait}`);
        lines.push(`${name}: ${t("acc.portrait")} ${h.portraitLevel} → ${portrait}`);
      }
      if (h.maxDestinyRank > 0 && wantStone !== h.destinyStone) {
        cmds.push(`hero destiny ${h.id} ${wantStone}`);
        lines.push(
          tf("acc.stoneLine", {
            name,
            from: String(h.destinyStone || 0),
            to: String(wantStone),
          }),
        );
      }
    }
    if (cmds.length === 0) return pushGmLog(t("log.noChange"));
    ask({
      title: tf("dlg.editHero", { uid }),
      lines,
      warn: mode === "materials" ? t("acc.fillHint") : t("dlg.heroWarn"),
      commands: cmds,
      onDone: async () => {
        setHeroEdit((prev) => ({ ...prev, [h.id]: {} }));
        await loadOwned();
      },
    });
  };

  // ══════════════════ 渲染 ══════════════════
  return (
    <div className="flex h-full">
      <aside className="flex w-40 shrink-0 flex-col gap-1 border-r border-[var(--line)] bg-[var(--side)] p-3">
        <div className="mb-3 px-1">
          <div className="text-sm font-semibold tracking-tight">{t("app.name")}</div>
          <div className="text-[10px] text-slate-500">v0.1.3</div>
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
          </button>
        ))}
        <div className="mt-auto flex flex-col gap-1">
          <button
            onClick={() => setLangState(lang === "zh" ? "en" : "zh")}
            className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-200">
            <span className="w-4 text-center text-[12px] opacity-70">🌐</span>
            {lang === "zh" ? "English" : "中文"}
          </button>
          <button
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="flex items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-200">
            <span className="w-4 text-center text-[12px] opacity-70">{theme === "dark" ? "☀" : "🌙"}</span>
            {theme === "dark" ? t("theme.toLight").replace("☀  ", "") : t("theme.toDark").replace("🌙  ", "")}
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--line)] px-1 pt-2 text-[11px] text-slate-500">
          <Dot on={allReady} />
          {allReady ? t("status.ready") : status?.running ? t("status.starting") : t("status.stopped")}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {msg && (
          <div
            className={`whitespace-pre-wrap rounded-lg border px-3 py-2 text-xs ${
              msg.kind === "err" ? "border-rose-500/30 bg-rose-500/10 text-rose-300" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            {msg.text}
          </div>
        )}

        {/* ══ 启动 ══ */}
        {page === "run" && (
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
                    <div className="min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-slate-300" title={settings[key]}>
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
                  <button className="text-[11px] text-slate-500 hover:text-slate-300" onClick={() => { refreshProbe(); refreshStatus(); }}>
                    {t("run.redetect")}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ports.map((p) => (
                    <div key={p.port} className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-black/25 px-3 py-2">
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
                      <div key={`e${i}`} className="text-rose-400">• {e}</div>
                    ))}
                    {probe.warnings.map((w, i) => (
                      <div key={`w${i}`} className="text-amber-400/90">• {w}</div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="flex flex-col gap-2">
                <div className="text-xs text-slate-400">{t("run.ops")}</div>
                <Btn tone="primary" disabled={busy !== null || !!status?.running}
                  onClick={() => run("start", () => invoke<string>("start_server"), (r) => tf("log.serverStarted", { path: String(r) }))}>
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
      async () => {
        const bak = await invoke<string | null>("stop_server");
        if (bak) setMsg({ kind: "ok", text: tf("log.stoppedAndBackedUp", { f: bak }) });
      },
      () => t("log.serverStopped"),
    );
                      },
                    });
                  }}>
                  {busy === "stop" ? t("run.stopping") : t("run.stopAll")}
                </Btn>
                <Btn disabled={busy !== null || !probe?.client_ok} onClick={() => run("game", () => invoke<string>("launch_game"))}>
                  {busy === "game" ? t("run.starting") : t("run.launchGame")}
                </Btn>
                <div className="mt-1 flex gap-2">
                  <Btn tone="ghost" onClick={() => invoke("open_url", { url: `http://127.0.0.1:${probe?.ports.muip ?? 21100}` })}>{t("run.openMuip")}</Btn>
                  <Btn tone="ghost" onClick={() =>
                    status?.session_dir ? invoke("open_path", { path: status.session_dir }) : setMsg({ kind: "err", text: t("log.noLogDir") })}>
                    {t("run.logDir")}
                  </Btn>
                </div>
              </Card>
            </div>

            <Card className="flex min-h-[200px] flex-col p-0">
              <div className="flex items-center gap-1 border-b border-[var(--line)] px-3 py-2">
                {TABS.map((t) => (
                  <button key={t} onClick={() => { setTab(t); setTick((n) => n + 1); }}
                    className={`rounded-md px-2.5 py-1 text-xs transition-colors ${tab === t ? "bg-white/12 text-slate-100" : "text-slate-500 hover:text-slate-300"}`}>
                    {t}
                    <span className="ml-1"><Dot on={!!status?.procs.find((p) => p.name === t)?.running} /></span>
                  </button>
                ))}
                <div className="ml-auto text-[11px] text-slate-600">{t("run.logHint")}</div>
              </div>
              <pre ref={logRef} className="selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-3 py-2 text-[11.5px] leading-[1.55] text-slate-300">
                {log || t("run.noLog")}
              </pre>
            </Card>
          </>
        )}

        {/* ══ GM 操作台 ══ */}
        {page === "gm" && (
          <>
            <Card className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-slate-400">{t("gm.uid")}</span>
              <input className={inputCls} value={uid} placeholder={t("gm.uidPlaceholder")}
                onChange={(e) => setUid(e.target.value)} onBlur={(e) => saveUid(e.target.value.trim())} />
              <Btn tone="ghost" onClick={loadOnline} className="shrink-0">{t("gm.useOnline")}</Btn>
              {!status?.running && <span className="shrink-0 text-[11px] text-amber-400/90">{t("gm.serverDown")}</span>}
            </Card>

            <div className="grid grid-cols-2 gap-3">
              {/* 关卡 */}
              <Card className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-slate-200">{t("gm.stages")}</div>
                  <Btn tone="load" onClick={loadDungeons} className="!px-3 !py-1 text-xs">{t("gm.loadStages")}</Btn>
                </div>
                <select className={inputCls} value={chapterId} onChange={(e) => { setChapterId(Number(e.target.value)); setEpisodeId(0); }}>
                  <option value={0}>{t("gm.allChapters")}</option>
                  {chapters.map((c) => <option key={c.id} value={c.id}>{lang === "en" || !chapterCn[String(c.id)] ? c.id + " · " + c.name : chapterCn[String(c.id)] + "（" + c.id + "）"}</option>)}
                </select>
                <select className={inputCls} value={episodeId} onChange={(e) => setEpisodeId(Number(e.target.value))}>
                  <option value={0}>{t("gm.pickStage")}</option>
                  {visibleEpisodes.map((ep) => <option key={ep.id} value={ep.id}>{lang === "en" ? ep.name : stageCn[String(ep.id)] || ep.name}（{ep.id}）</option>)}
                </select>
                <div className="flex gap-2">
                  <Btn disabled={!episodeId} className="flex-1"
                    onClick={() => {
                      const ep = visibleEpisodes.find((x) => x.id === episodeId);
                      ask({
                        title: tf("gm.clearStageTitle", { uid }),
                        lines: [`${episodeId} · ${ep?.name ?? ""}`, t("gm.stageNote")],
                        warn: t("gm.clearWarn"),
                        commands: [`dungeon unlock stage ${episodeId}`],
                      });
                    }}>
                    {t("gm.clearStage")}
                  </Btn>
                  <Btn disabled={!chapterId} tone="ghost"
                    onClick={() => {
                      const ch = chapters.find((x) => x.id === chapterId);
                      ask({
                        title: tf("gm.clearChapterTitle", { uid }),
                        lines: [`${chapterId} · ${ch?.name ?? ""}`, t("gm.clearChapterLine")],
                        warn: t("gm.clearChapterWarn"),
                        commands: [`dungeon unlock chapter ${chapterId}`],
                      });
                    }}>
                    {t("gm.clearChapter")}
                  </Btn>
                </div>
                <div className="text-[11px] text-slate-600">{t("gm.stageNote2")}</div>
              </Card>

              {/* 材料（多选 + 数量）*/}
              <Card className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-slate-200">{t("gm.materials")}</div>
                  <Btn tone="load" onClick={() => loadMaterials(matKind, matQuery)} className="!px-3 !py-1 text-xs">{t("gm.loadMaterials")}</Btn>
                </div>
                <div className="flex gap-2">
                  <select className={inputCls} value={matKind}
                    onChange={(e) => { const k = Number(e.target.value); setMatKind(k); loadMaterials(k, matQuery); }}>
                    {matTypes.map((t) => <option key={t.type} value={t.type}>{t.name}</option>)}
                    {matTypes.length === 0 && <option value={1}>item</option>}
                  </select>
                  <input className={inputCls} value={matQuery} placeholder={t("gm.searchEn")}
                    onChange={(e) => setMatQuery(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") loadMaterials(matKind, matQuery); }} />
                </div>
                <div className="max-h-56 overflow-auto rounded-lg border border-[var(--line)] bg-black/25">
                  {mats.map((m) => {
                    const cn = cnOfMat(m.type, m.id);
                    return (
                      <label key={m.id} className="flex cursor-pointer items-center gap-2 border-b border-white/5 px-2 py-1 last:border-0 hover:bg-white/5">
                        <input type="checkbox" checked={(matQty[m.id] ?? 0) > 0}
                          onChange={(e) => setMatQty((p) => { const n = { ...p }; if (e.target.checked) n[m.id] = 10; else delete n[m.id]; return n; })} />
                        <span className="w-8 text-[10px] text-amber-400/80">{m.rare}★</span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-slate-200">{lang === "en" ? m.name : cn || m.name}</span>
                        <span className="text-[10px] text-slate-500">
                          {t("dex.have")}{haveOf(KIND_LABEL[m.type] ?? "item", String(m.id)).toLocaleString()}
                        </span>
                        <span className="text-[10px] text-slate-600">{m.id}</span>
                        <input className={numCls} value={matQty[m.id] ?? ""} placeholder="—"
                          onChange={(e) => { const v = e.target.value.replace(/[^\d]/g, ""); setMatQty((p) => { const n = { ...p }; if (v) n[m.id] = Number(v); else delete n[m.id]; return n; }); }} />
                      </label>
                    );
                  })}
                  {mats.length === 0 && <div className="px-2 py-3 text-center text-[11px] text-slate-600">{t("gm.loadFirst")}</div>}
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
              <div className="text-sm font-medium text-slate-200">{t("gm.freeCmd")}</div>
              <div className="flex gap-2">
                <input className={inputCls} value={freeCmd} placeholder={t("gm.freeCmdPlaceholder")}
                  onChange={(e) => setFreeCmd(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && freeCmd.trim()) { exec(freeCmd.trim()); setFreeCmd(""); } }} />
                <Btn disabled={!freeCmd.trim()} onClick={() => { exec(freeCmd.trim()); setFreeCmd(""); }}>{t("common.run")}</Btn>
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
                    <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockSkins") + " · garment unlock all", "garment unlock all")}>{t("gm.unlockSkins")}</Btn>
                    <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockBgm") + " · bgm unlock all", "bgm unlock all")}>{t("gm.unlockBgm")}</Btn>
                    <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockBg") + " · background unlock all", "background unlock all")}>{t("gm.unlockBg")}</Btn>
                    <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.unlockAch") + " · achievement unlock all", "achievement unlock all")}>{t("gm.unlockAch")}</Btn>
                    <Btn tone="danger" disabled={!advAck} onClick={() => danger(t("gm.guideAll") + " · guide complete all", "guide complete all")}>{t("gm.guideAll")}</Btn>
                    <Btn
                      tone="danger"
                      disabled={!advAck}
                      onClick={() => {
                        if (chapters.length === 0) return pushGmLog(t("gm.needLoadStages"));
                        ask({
                          title: t("gm.clearAllTitle"),
                          lines: chapters
                            .slice(0, 10)
                            .map((c) => `${chapterCn[String(c.id)] || c.name}（${c.id}）`),
                          warn: tf("gm.clearAllWarn", { n: chapters.length }),
                          channel: "gm",
                          commands: chapters.map((c) => `dungeon unlock chapter ${c.id}`),
                        });
                      }}>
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
        )}

        {/* ══ 物品图鉴 ══ */}
        {page === "items" && (
          <>
            <Card className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <input className={inputCls} value={iQuery} placeholder={t("common.search")} onChange={(e) => setIQuery(e.target.value)} />
                <span className="shrink-0 text-[11px] text-slate-500">{shownItems.length} / {items.length}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {iCats.map((c) => <Chip key={c} active={iCat === c} onClick={() => setICat(c)}>{c === ALL ? t("common.all") : tCat(c)}</Chip>)}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Chip active={iRare === 0} onClick={() => setIRare(0)}>{t("common.allStars")}</Chip>
                {[6, 5, 4, 3, 2, 1].map((r) => <Chip key={r} active={iRare === r} onClick={() => setIRare(r)}>{r}★</Chip>)}
                <span className="mx-1 h-4 w-px bg-white/10" />
                <Chip active={onlyOwned} onClick={() => setOnlyOwned(!onlyOwned)}>{t("common.onlyOwned")}</Chip>
                <Btn tone="load" className="!px-2 !py-0.5 text-[11px]" onClick={loadInv}>{t("dex.refreshInv")}</Btn>
                <span className="text-[11px] text-slate-500">
                  {inv
                    ? tf("dex.invSummary", { i: inv.items.length, c: inv.currencies.length, e: inv.equips.length, p: inv.power.length })
                    : uid
                      ? t("dex.invNotLoaded")
                      : t("dex.noUidInv")}
                </span>
              </div>
            </Card>

            {/* 发货单工具条 */}
            <Card className="sticky top-0 z-20 flex items-center gap-2 !py-2">
              <span className="text-xs text-slate-300">{t("dex.selected")}<b className="text-emerald-300">{cartCount}</b>{t("dex.selectedUnit")}</span>
              <span className="text-[11px] text-slate-500">{t("dex.bulkQty")}</span>
              <input className={`${numCls} !w-20`} value={bulkQty} onChange={(e) => setBulkQty(e.target.value.replace(/[^\d]/g, ""))} />
              <Btn tone="ghost" className="!px-2 !py-1 text-xs"
                onClick={() => setCart((prev) => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, { ...v, qty: Number(bulkQty) || 1 }])))}>
                {t("dex.applyAll")}
              </Btn>
              <Btn tone="ghost" className="!px-2 !py-1 text-xs" onClick={() => setCart({})} disabled={cartCount === 0}>{t("common.clear")}</Btn>
              <Btn tone="primary" className="ml-auto" disabled={cartCount === 0} onClick={submitCart}>
                {t("dex.addToPlayer")}
              </Btn>
            </Card>

            <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
              {shownItems.map((it) => {
                const kind = KIND_NUM[it.ty || "item"] ?? 1;
                const key = `${kind}:${it.id}`;
                const row = cart[key];
                return (
                  <div key={key + it.name_cn}
                    onClick={() => toggleSel(kind, it.id, it.name_cn || it.name_en, it.icon_path)}
                    className={`relative flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${
                      row ? "border-emerald-400/70 bg-emerald-500/10" : "border-[var(--line)] bg-[var(--card)] hover:border-emerald-400/40"
                    }`}>
                    {row && (
                      <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded bg-emerald-400 text-[10px] font-bold leading-none text-black">
                        ✓
                      </span>
                    )}
                    <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-black/30">
                      {it.icon_path ? <img src={img(it.icon_path)} alt="" loading="lazy" className="pointer-events-none h-14 w-14 object-contain" /> : <span className="text-[10px] text-slate-600">{t("common.noImage")}</span>}
                    </div>
                    <div className="line-clamp-1 text-center text-[11px] text-slate-200">{dn(it.name_cn, it.name_en)}</div>
                    <div className="flex items-center gap-1">
                      <Stars rare={it.rare} />
                      <span className="text-[10px] text-slate-500">{it.id || "—"}</span>
                    </div>
                    <div className="text-[9px] text-slate-500">
                      {t("dex.have")}<b className="text-slate-300">{haveOf(it.ty, it.id).toLocaleString()}</b>
                    </div>
                    {row && (
                      <input className={numCls} value={row.qty}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setQty(key, Number(e.target.value.replace(/[^\d]/g, "")) || 0)} />
                    )}
                    {it.note && <div className="text-[9px] text-amber-400/70">{it.note}</div>}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ══ 角色图鉴 ══ */}
        {page === "chars" && (
          <>
            <Card className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <input className={inputCls} value={cQuery} placeholder={t("common.search")} onChange={(e) => setCQuery(e.target.value)} />
                <Btn tone="load" className="shrink-0 !px-3 !py-1 text-xs" onClick={loadOwned}>{t("chars.loadOwned")}</Btn>
                <span className="shrink-0 text-[11px] text-slate-500">{shownChars.length} / {chars.length}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                <Chip active={cRare === 0} onClick={() => setCRare(0)}>{t("common.allStars")}</Chip>
                {[6, 5, 4, 3, 2].map((r) => <Chip key={r} active={cRare === r} onClick={() => setCRare(r)}>{r}★</Chip>)}
              </div>
            </Card>

            {selChar && (
              <Card className="flex gap-3">
                <div className="w-40 shrink-0 overflow-hidden rounded-lg bg-black/30">
                  {selChar.splash_path ? <img src={img(selChar.splash_path)} alt="" className="h-72 w-full object-cover object-top" /> : <div className="flex h-72 items-center justify-center text-xs text-slate-600">{t("chars.noSplash")}</div>}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-base font-semibold text-slate-100">{dn(selChar.name_cn, selChar.name_en)}</span>
                    <span className="text-xs text-slate-400">{selChar.name_en}</span>
                    <Stars rare={selChar.rare} />
                    <span className="text-[11px] text-slate-500">id={selChar.id}</span>
                    <button className="ml-auto text-[11px] text-slate-500 hover:text-slate-300" onClick={() => setSelChar(null)}>{t("common.close")}</button>
                  </div>
                  <div className="flex gap-2">
                    <Btn tone="primary" className="!px-3 !py-1 text-xs"
                      onClick={() => ask({
                        title: tf("dlg.addCharTitle", { uid }),
                        lines: [`${dn(selChar.name_cn, selChar.name_en)} ${selChar.name_en}（id ${selChar.id}）× 1`],
                        warn: t("chars.addDupWarn"),
                        commands: [`material hero ${selChar.id} 1`],
                      })}>
                      {t("chars.addChar")}
                    </Btn>
                    {ownedHeroIds.has(selChar.id) && <span className="self-center text-[11px] text-emerald-400">{t("chars.accountHas")}</span>}
                  </div>
                  <div className="text-[11px] text-slate-500">{tf("chars.skinsN", { n: selSkins.length })}</div>
                  <div className="flex max-h-80 flex-wrap gap-2 overflow-auto">
                    {selSkins.map((s) => {
                      const owned = ownedSkinIds.has(s.id);
                      const isPortrait = s.gain === "1"; // 塑造立绘：随塑造等级自动解锁，不可发放
                      return (
                        <div key={s.id} className="w-24">
                          <div className="relative h-32 overflow-hidden rounded-md bg-black/30">
                            {s.image_path ? <img src={img(s.image_path)} alt="" loading="lazy" className="h-32 w-full object-cover object-top" /> : <div className="flex h-32 items-center justify-center text-[10px] text-slate-600">{t("common.noImage")}</div>}
                            {owned && (
                              <span className="absolute right-1 top-1 rounded bg-emerald-500/90 px-1 text-[9px] text-black">
                                {t("common.have")}
                              </span>
                            )}
                            {!owned && isPortrait && (
                              <span className="absolute right-1 top-1 rounded bg-sky-500/90 px-1 text-[9px] text-black">
                                {t("chars.portraitSkin")}
                              </span>
                            )}
                          </div>
                          <div className="line-clamp-1 text-center text-[10px] text-slate-300">{dn(s.name_cn, s.name_en)}</div>
                          <Btn className="mt-1 w-full !px-1 !py-0.5 text-[10px]" disabled={!!s.note || owned || isPortrait}
                            onClick={() => ask({
                              title: tf("dlg.addSkinTitle", { uid }),
                              lines: [`${dn(selChar.name_cn, selChar.name_en)} · ${dn(s.name_cn, s.name_en)}（skin ${s.id}）`],
                              warn: s.note ? t("chars.skinNotInData") : t("chars.skinWarn"),
                              commands: [`material ${kindToken("heroSkin")} ${s.id} 1`],
                            })}>
                            {s.note
                              ? t("common.notInData")
                              : owned
                                ? t("common.owned")
                                : isPortrait
                                  ? t("chars.portraitSkin")
                                  : t("common.add")}
                          </Btn>
                        </div>
                      );
                    })}
                    {selSkins.length === 0 && <div className="text-[11px] text-slate-600">{t("chars.noSkinData")}</div>}
                  </div>
                </div>
              </Card>
            )}

            <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
              {shownChars.map((c) => (
                <div key={c.id} className={`flex flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${
                  selChar?.id === c.id ? "border-emerald-400/50 bg-emerald-500/10" : "border-[var(--line)] bg-[var(--card)]"
                }`}>
                  <button className="flex flex-col items-center gap-1" onClick={() => setSelChar(c)}>
                    <div className="relative h-16 w-16 overflow-hidden rounded-full bg-black/30">
                      {c.avatar_path ? <img src={img(c.avatar_path)} alt="" loading="lazy" className="h-16 w-16 object-cover" /> : <div className="flex h-16 w-16 items-center justify-center text-[10px] text-slate-600">{c.note ? t("common.notReleased") : t("common.noImage")}</div>}
                      {ownedHeroIds.has(c.id) && <span className="absolute inset-x-0 bottom-0 bg-emerald-500/80 text-center text-[8px] text-black">{t("common.have")}</span>}
                    </div>
                    <div className="line-clamp-1 text-center text-[11px] text-slate-200">{dn(c.name_cn, c.name_en)}</div>
                    <Stars rare={c.rare} />
                  </button>
                  <Btn className="w-full !px-1 !py-0.5 text-[10px]" disabled={!!c.note || ownedHeroIds.has(c.id)}
                    onClick={() => ask({
                      title: tf("dlg.addCharTitle", { uid }),
                      lines: [`${dn(c.name_cn, c.name_en)} ${c.name_en}（id ${c.id}）× 1`],
                      warn: t("chars.charWarn"),
                      commands: [`material hero ${c.id} 1`],
                    })}>
                    {c.note ? t("common.notReleased") : ownedHeroIds.has(c.id) ? t("common.owned") : t("common.add")}
                  </Btn>
                </div>
              ))}
            </div>
          </>
        )}

        {/* ══ 心相图鉴 ══ */}
        {page === "psy" && (
          <>
            <Card className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <input className={inputCls} value={pQuery} placeholder={t("common.search")} onChange={(e) => setPQuery(e.target.value)} />
                <span className="shrink-0 text-[11px] text-slate-500">{shownPsy.length} / {psy.length}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Chip active={psyView === "dex"} onClick={() => setPsyView("dex")}>
                  {t("psy.viewDex")}
                </Chip>
                <Chip active={psyView === "mine"} onClick={() => { setPsyView("mine"); loadInv(); }}>
                  {t("psy.viewMine")}{" "}
                  {inv ? `(${inv.psy_owned.filter((x) => x.equip_id !== 1000 && x.equip_id !== 1001).length})` : ""}
                </Chip>
                <span className="mx-1 h-4 w-px bg-white/10" />
                <Chip active={pRare === 0} onClick={() => setPRare(0)}>{t("common.allStars")}</Chip>
                {[6, 5].map((r) => <Chip key={r} active={pRare === r} onClick={() => setPRare(r)}>{r}★</Chip>)}
                <span className="mx-1 h-4 w-px bg-white/10" />
                <Chip active={pOnlyOwned} onClick={() => setPOnlyOwned(!pOnlyOwned)}>{t("common.onlyOwned")}</Chip>
                <Btn tone="load" className="!px-2 !py-0.5 text-[11px]" onClick={loadInv}>{t("dex.refreshInv")}</Btn>
                <span className="text-[11px] text-slate-500">
                  {inv ? tf("dex.ownedPsyN", { n: inv.equips.length }) : uid ? t("dex.invNotLoaded") : t("dex.noUid")}
                </span>
              </div>
            </Card>

            <Card className="sticky top-0 z-20 flex items-center gap-2 !py-2">
              <span className="text-xs text-slate-300">{t("dex.selected")}<b className="text-emerald-300">{cartCount}</b>{t("dex.selectedUnit")}</span>
              <span className="text-[11px] text-slate-500">{t("psy.oneEach")}</span>
              <Btn tone="ghost" className="!px-2 !py-1 text-xs" onClick={() => setCart({})} disabled={cartCount === 0}>{t("common.clear")}</Btn>
              <Btn tone="primary" className="ml-auto" disabled={cartCount === 0} onClick={submitCart}>
                {t("dex.addToPlayer")}
              </Btn>
            </Card>

            {psyView === "dex" && psyMaterials.length > 0 && (
              <Card className="flex flex-col gap-2">
                <div className="text-xs text-slate-400">{t("psy.materials")}</div>
                <div className="flex flex-wrap gap-3">
                  {psyMaterials.map((m) => (
                    <div key={m.id} className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2">
                      <div className="h-10 w-10 overflow-hidden rounded bg-black/30">
                        {m.icon_path ? <img src={img(m.icon_path)} alt="" className="h-10 w-10 object-contain" /> : null}
                      </div>
                      <div className="w-24">
                        <div className="truncate text-[11px] text-slate-200">{dn(m.name_cn, m.name_en)}</div>
                        <div className="text-[9px] text-slate-500">{m.rare}★ · {t("psy.materialNote")}</div>
                      </div>
                      <input
                        className={`${numCls} !w-16`}
                        value={psyMatQty[m.id] ?? "1"}
                        onChange={(e) => setPsyMatQty((p) => ({ ...p, [m.id]: e.target.value.replace(/[^\d]/g, "") }))}
                      />
                      <Btn
                        tone="primary"
                        className="!px-2 !py-1 text-[11px]"
                        onClick={() =>
                          ask({
                            title: t("psy.sendMat"),
                            lines: [`${dn(m.name_cn, m.name_en)} (equip ${m.id}) × ${psyMatQty[m.id] ?? 1}`],
                            warn: t("dlg.warn"),
                            channel: "mail",
                            mailTitle: t("dlg.mailTitle"),
                            mailLines: [{ kind: 9, id: Number(m.id), count: Number(psyMatQty[m.id] ?? 1) || 1 }],
                            commands: [],
                            onDone: () => loadInv(),
                          })
                        }>
                        {t("psy.sendMat")}
                      </Btn>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {psyView === "mine" && (
              <Card className="p-0">
                <div className="max-h-[58vh] overflow-auto">
                  {(inv?.psy_owned ?? []).filter((x) => x.equip_id !== 1000 && x.equip_id !== 1001 && psy.some((p) => Number(p.id) === x.equip_id)).map((it) => {
                    const meta = psy.find((p) => Number(p.id) === it.equip_id);
                    const nm = meta ? dn(meta.name_cn, meta.name_en) : `#${it.equip_id}`;
                    const maxed = it.level >= 60 && it.break_lv >= 5;
                    return (
                      <div key={it.uid} className="flex items-center gap-3 border-b border-[var(--line)] px-3 py-2 last:border-0">
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-black/30">
                          {meta?.icon_path ? <img src={img(meta.icon_path)} alt="" className="h-10 w-10 object-contain" /> : null}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] text-slate-200">{nm}</div>
                          <div className="text-[10px] text-slate-500">uid {it.uid}</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 text-[11px] text-slate-400">
                          <span>Lv</span>
                          <input
                            className={`${numCls} !w-12`}
                            value={psyEdit[it.uid]?.level ?? String(it.level)}
                            onChange={(e) => setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], level: e.target.value.replace(/[^\d]/g, "") } }))}
                          />
                          <span>{t("psy.break")}</span>
                          <input
                            className={`${numCls} !w-10`}
                            value={psyEdit[it.uid]?.brk ?? String(it.break_lv)}
                            onChange={(e) => setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], brk: e.target.value.replace(/[^\d]/g, "") } }))}
                          />
                          <span>{t("psy.refine")}</span>
                          <input
                            className={`${numCls} !w-10`}
                            value={psyEdit[it.uid]?.ref ?? String(it.refine_lv)}
                            onChange={(e) => setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], ref: e.target.value.replace(/[^\d]/g, "") } }))}
                          />
                          <Btn
                            tone="ghost"
                            className="!px-2 !py-1 text-[11px]"
                            onClick={async () => {
                              const e0 = psyEdit[it.uid] ?? {};
                              const lvl = Number(e0.level ?? it.level);
                              const brk = Number(e0.brk ?? it.break_lv);
                              const ref = Number(e0.ref ?? it.refine_lv);
                              try {
                                await invoke("equip_set", { uid: it.uid, playerUid: Number(uid), level: lvl, breakLv: brk, refineLv: ref });
                                pushGmLog(tf("psy.setDone", { name: nm, lvl, brk, ref }) + " · " + t("psy.setHint"));
                                await loadInv();
                              } catch (err) {
                                pushGmLog(tf("acts.saveFail", { e: String(err) }));
                              }
                            }}>
                            {t("psy.apply")}
                          </Btn>
                          <Btn
                            tone="danger"
                            className="!px-2 !py-1 text-[11px]"
                            onClick={() =>
                              ask({
                                title: t("psy.deleteTitle"),
                                lines: [`${nm} (uid ${it.uid})`, `Lv${it.level} / ${t("psy.break")} ${it.break_lv} / ${t("psy.refine")} ${it.refine_lv}`],
                                warn: t("psy.deleteWarn"),
                                channel: "gm",
                                commands: [],
                                onDone: async () => {
                                  try {
                                    await invoke("equip_delete", { uid: it.uid, playerUid: Number(uid) });
                                    pushGmLog(tf("psy.deleted", { name: nm, uid: it.uid }));
                                    await loadInv();
                                  } catch (err) {
                                    pushGmLog(tf("psy.deleteFail", { e: String(err) }));
                                  }
                                },
                              })
                            }>
                            {t("psy.delete")}
                          </Btn>
                        </div>
                        <Btn
                          tone={maxed ? "ghost" : "primary"}
                          className="shrink-0 !px-2 !py-1 text-[11px]"
                          disabled={maxed}
                          onClick={() =>
                            ask({
                              title: t("psy.max"),
                              lines: [`${nm} (uid ${it.uid})`, `Lv${it.level} / ${t("psy.break")} ${it.break_lv} → ${t("psy.max")}`],
                              warn: t("dlg.warn"),
                              channel: "gm",
                              commands: [`psychube max ${it.uid}`],
                              onDone: () => loadInv(),
                            })
                          }>
                          {maxed ? t("psy.maxed") : t("psy.max")}
                        </Btn>
                      </div>
                    );
                  })}
                  {(inv?.psy_owned ?? []).length === 0 && (
                    <div className="px-3 py-8 text-center text-xs text-slate-600">{t("psy.none")}</div>
                  )}
                </div>
              </Card>
            )}

            <div className={"grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2 " + (psyView === "mine" ? "hidden" : "")}>
              {shownPsyDex.map((x) => {
                const have = haveOf("equipment", x.id);
                const key = `9:${x.id}`;
                const row = cart[key];
                return (
                  <div
                    key={x.id}
                    onClick={() => toggleSel(9, x.id, x.name_cn || x.name_en, x.icon_path)}
                    className={`relative flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${
                      row ? "border-emerald-400/70 bg-emerald-500/10" : "border-[var(--line)] bg-[var(--card)] hover:border-emerald-400/40"
                    }`}>
                    <div className="relative flex h-16 w-16 items-center justify-center rounded-lg bg-black/30">
                      {x.icon_path ? (
                        <img src={img(x.icon_path)} alt="" loading="lazy" className="pointer-events-none h-16 w-16 object-contain" />
                      ) : (
                        <span className="text-[10px] text-slate-600">{t("common.noImage")}</span>
                      )}
                      {have > 0 && (
                        <span className="absolute -right-1 -top-1 rounded-full bg-emerald-500 px-1 text-[9px] font-bold text-black">
                          {have}
                        </span>
                      )}
                      {row && (
                        <span className="absolute left-0 top-0 flex h-4 w-4 items-center justify-center rounded bg-emerald-400 text-[10px] font-bold leading-none text-black">
                          ✓
                        </span>
                      )}
                    </div>
                    <div className="line-clamp-1 text-center text-[11px] text-slate-200">{dn(x.name_cn, x.name_en)}</div>
                    <Stars rare={x.rare} />
                    <div className="text-[9px] text-slate-500">
                      {row ? t("psy.selectedOne") : t("psy.clickToPick")}
                    </div>
                  </div>
                );
              })}
            </div>
            {shownPsy.length === 0 && (
              <Card className="text-center text-xs text-slate-500">
                {psy.length === 0 ? t("psy.noData") : t("psy.noMatch")}
              </Card>
            )}
          </>
        )}

        {/* ══ 我的角色 ══ */}
        {page === "account" && (
          <>
            <Card className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-slate-400">{t("gm.uid")}</span>
              <input className={inputCls} value={uid} placeholder={t("gm.uidPlaceholder")}
                onChange={(e) => setUid(e.target.value)} onBlur={(e) => saveUid(e.target.value.trim())} />
              <Btn tone="ghost" onClick={loadOnline} className="shrink-0">{t("gm.useOnline")}</Btn>
              <Btn tone="load" onClick={loadOwned} className="shrink-0">{t("acc.load")}</Btn>
            </Card>

            <Card className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <Chip active={aRare === 0} onClick={() => setARare(0)}>
                  {tf("acc.rarityN", { n: ownedHeroes.length })}
                </Chip>
                {[6, 5, 4, 3, 2].map((r) => (
                  <Chip key={r} active={aRare === r} onClick={() => setARare(r)}>
                    {r}★（{ownedRareCount[r] ?? 0}）
                  </Chip>
                ))}
              </div>
            </Card>

            <Card className="p-0">
              <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2">
                <div className="text-xs text-slate-400">
                  {shownOwned.length !== ownedHeroes.length ? tf("acc.countFiltered", { n: shownOwned.length, total: ownedHeroes.length }) : tf("acc.count", { n: shownOwned.length })}
                  
                </div>
                <div className="text-[11px] text-slate-600">{t("acc.hint")}</div>
              </div>
              <div className="max-h-[60vh] overflow-auto">
                {shownOwned.map((h) => {
                  const cn = charById[String(h.id)];
                  const e = heroEdit[h.id] ?? {};
                  return (
                    <div key={h.id} className="flex items-center gap-3 border-b border-white/5 px-3 py-2 last:border-0">
                      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full bg-black/30">
                        {cn?.avatar_path ? <img src={img(cn.avatar_path)} alt="" loading="lazy" className="h-10 w-10 object-cover" /> : null}
                      </div>
                      <div className="w-32 shrink-0">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-xs text-slate-200">{dn(cn?.name_cn || "", h.name)}</span>
                          <Stars rare={cn?.rare ?? 0} />
                        </div>
                        <div className="text-[10px] text-slate-500">id {h.id}</div>
                      </div>
                      <div className="shrink-0 text-[11px] text-slate-400">
                        Lv<b className="text-slate-200">{dispLevelOf(h)}</b>/{rankOf(h, h.rank)?.maxLevel ?? "?"} ·{" "}
                        {t("acc.rank")} <b className="text-slate-200">{h.rank}</b> · {t("acc.reso")}{" "}
                        <b className="text-slate-200">{h.resonance}</b> · {t("acc.portrait")}{" "}
                        <b className="text-slate-200">{h.portraitLevel}</b>
                      </div>
                      <div className="ml-auto flex items-center gap-1.5">
                        <label className="text-[10px] text-slate-500">{t("acc.rank")}</label>
                        <select
                          className={`${numCls} !w-16`}
                          value={e.rank ?? String(h.rank)}
                          onChange={(ev) =>
                            setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], rank: ev.target.value, level: "" } }))
                          }>
                          {(h.ranks ?? [])
                            .filter((r) => r.rank >= h.rank)
                            .map((r) => (
                              <option key={r.rank} value={r.rank}>
                                {r.rank}
                              </option>
                            ))}
                        </select>
                        <label className="text-[10px] text-slate-500">{t("acc.level")}</label>
                        <select
                          className={`${numCls} !w-16`}
                          value={e.level ?? String(Math.min(dispLevelOf(h), rankOf(h, Number(e.rank ?? h.rank))?.maxLevel ?? 60))}
                          onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], level: ev.target.value } }))}>
                          {Array.from(
                            { length: rankOf(h, Number(e.rank ?? h.rank))?.maxLevel ?? 60 },
                            (_, i) => i + 1,
                          ).map((lv) => (
                            <option key={lv} value={lv}>
                              {lv}
                            </option>
                          ))}
                        </select>
                        <label className="text-[10px] text-slate-500">{t("acc.reso")}</label>
                        <select
                          className={`${numCls} !w-14`}
                          value={e.reso ?? String(h.resonance)}
                          onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], reso: ev.target.value } }))}>
                          {Array.from({ length: h.maxEditableResonance ?? 15 }, (_, i) => i + 1).map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                        <label className="text-[10px] text-slate-500">{t("acc.portrait")}</label>
                        <select
                          className={`${numCls} !w-14`}
                          value={e.portrait ?? String(h.portraitLevel)}
                          onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], portrait: ev.target.value } }))}>
                          {[0, 1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                        {h.maxDestinyRank > 0 && (
                          <>
                            <label className="text-[10px] text-slate-500">{t("acc.destiny")}</label>
                            <select
                              className={`${numCls} !w-14`}
                              value={e.destinyRank ?? String(h.destinyRank)}
                              onChange={(ev) =>
                                setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], destinyRank: ev.target.value } }))
                              }>
                              {Array.from({ length: h.maxDestinyRank + 1 }, (_, i) => i).map((n) => (
                                <option key={n} value={n}>
                                  {n === 0 ? "—" : n}
                                </option>
                              ))}
                            </select>
                            <label className="text-[10px] text-slate-500">{t("acc.stone")}</label>
                            <select
                              className={`${numCls} !w-24`}
                              value={e.stone ?? String(h.destinyStone)}
                              onChange={(ev) =>
                                setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], stone: ev.target.value } }))
                              }>
                              <option value="0">{t("acc.stoneNone")}</option>
                              {(h.destinyStones ?? []).map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.name.length > 12 ? st.name.slice(0, 12) + "…" : st.name}
                                </option>
                              ))}
                            </select>
                          </>
                        )}
                        <Btn tone="ghost" className="!px-2 !py-1 text-[11px]" onClick={() => submitHeroEdit(h, "materials")}>
                          {t("acc.fillMaterials")}
                        </Btn>
                        <Btn tone="primary" className="!px-2 !py-1 text-[11px]" onClick={() => submitHeroEdit(h, "set")}>
                          {t("common.modify")}
                        </Btn>
                      </div>
                    </div>
                  );
                })}
                {ownedHeroes.length === 0 && (
                  <div className="px-3 py-6 text-center text-xs text-slate-600">{t("acc.emptyHint")}</div>
                )}
              </div>
            </Card>
          </>
        )}
        {/* ══ 卡池 ══ */}
      {page === "pools" && (
        <>
          {/* 筛选区 */}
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

            {/* 第一行：大版本 */}
            <div className="flex flex-wrap items-center gap-1">
              <Chip
                active={selMajor === "all"}
                onClick={() => {
                  setSelMajor("all");
                  setSelVer("all");
                }}>
                {t("pools.majorAll")}
              </Chip>
              {poolMajors.map(([m, n]) => (
                <Chip
                  key={m}
                  active={selMajor === m}
                  onClick={() => {
                    setSelMajor(m);
                    setSelVer("all");
                  }}>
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

            {/* 第二行：小版本 */}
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

          {/* 保存条 */}
          <Card className="sticky top-0 z-20 flex items-center gap-3 !py-2">
            <span className="text-xs text-slate-300">{tf("pools.enabledN", { n: enabledIds.size })}</span>
            <Badge text={tf("pools.shownN", { n: shownPoolsCount })} />
            <Btn
              tone="ghost"
              className="!px-2 !py-1 text-xs"
              disabled={[...enabledIds].sort().join() === [...savedIds].sort().join()}
              onClick={() => setEnabledIds(new Set(savedIds))}>
              {t("pools.discard")}
            </Btn>
            <Btn
              tone="primary"
              className="ml-auto"
              disabled={[...enabledIds].sort().join() === [...savedIds].sort().join()}
              onClick={savePools}>
              {t("pools.save")}
            </Btn>
          </Card>

          {/* 列表：大版本 → 小版本 → 池 */}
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
                            }>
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
            {shownPoolsCount === 0 && (
              <Card className="text-center text-xs text-slate-500">{t("pools.empty")}</Card>
            )}
          </div>
        </>
      )}

      {/* ══ 存档 ══ */}
        {page === "backup" && (
          <>
            <Card className="flex flex-col gap-3">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-sm font-medium text-slate-200">{t("bk.current")}</div>
                  <div className="mt-0.5 break-all text-[11px] text-slate-500">
                    {settings.server_dir ? settings.server_dir + "\\db\\sonetto.db" : t("bk.noDb")}
                  </div>
                  {inv && (
                    <div className="mt-1 text-[11px] text-slate-500">
                      {tf("bk.stats", { u: 1, h: ownedHeroes.length, i: inv.items.length, e: inv.equips.length })}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 gap-2">
                  <Btn tone="load" className="!px-3 !py-1 text-xs" onClick={loadBackups}>{t("bk.refresh")}</Btn>
                  <Btn tone="ghost" className="!px-3 !py-1 text-xs" onClick={() => invoke("open_path", { path: bkDir })}>
                    {t("bk.openDir")}
                  </Btn>
                </div>
              </div>

              <div className="flex items-center gap-2 border-t border-[var(--line)] pt-3">
                <input className={inputCls} value={bkNote} placeholder={t("bk.notePlaceholder")} onChange={(e) => setBkNote(e.target.value)} />
                <Btn
                  tone="primary"
                  className="shrink-0"
                  onClick={async () => {
                    try {
                      const m = await invoke<BackupMeta>("backup_now", { note: bkNote.trim() });
                      setBkNote("");
                      await loadBackups();
                      setMsg({ kind: "ok", text: t("bk.created") + " · " + m.file });
                    } catch (e) {
                      setMsg({ kind: "err", text: tf("bk.restoreFail", { e: String(e) }) });
                    }
                  }}>
                  {t("bk.now")}
                </Btn>
              </div>

              <div className="flex flex-wrap items-center gap-3 border-t border-[var(--line)] pt-3 text-[11px] text-slate-400">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={settings.auto_backup}
                    onChange={async (e) => {
                      const next = { ...settings, auto_backup: e.target.checked };
                      setSettings(next);
                      await invoke("save_settings", { settings: next });
                    }}
                  />
                  {t("bk.auto")}
                </label>
                <label className="flex items-center gap-2" title={t("bk.onStopHint")}>
                  <input
                    type="checkbox"
                    checked={settings.backup_on_stop}
                    onChange={async (e) => {
                      const next = { ...settings, backup_on_stop: e.target.checked };
                      setSettings(next);
                      await invoke("save_settings", { settings: next });
                    }}
                  />
                  {t("bk.onStop")}
                </label>
                <span className="text-slate-500">{t("bk.keep")}</span>
                <input
                  className={numCls + " !w-16"}
                  value={settings.keep_backups}
                  onChange={async (e) => {
                    const v = Math.max(1, Math.min(200, Number(e.target.value.replace(/[^\d]/g, "")) || 1));
                    const next = { ...settings, keep_backups: v };
                    setSettings(next);
                    await invoke("save_settings", { settings: next });
                  }}
                />
                <span className="text-slate-500" title={t("bk.keepPinnedHint")}>{t("bk.keepPinned")}</span>
                <input
                  className={numCls + " !w-16"}
                  value={settings.keep_pinned}
                  onChange={async (e) => {
                    const v = Math.max(5, Math.min(500, Number(e.target.value.replace(/[^\d]/g, "")) || 5));
                    const next = { ...settings, keep_pinned: v };
                    setSettings(next);
                    await invoke("save_settings", { settings: next });
                  }}
                />
                <span className="ml-auto break-all text-slate-500">{bkDir}</span>
              </div>
            </Card>

            <Card className="p-0">
              <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2">
                <div className="text-xs text-slate-400">{t("bk.list")} · {backups.length}</div>
              </div>
              <div className="max-h-[55vh] overflow-auto">
                {backups.map((b) => (
                  <div key={b.file} className="flex items-center gap-3 border-b border-[var(--line)] px-3 py-2 last:border-0">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs text-slate-200">
                        {new Date(b.created_at).toLocaleString()}
                        {b.note ? <span className="ml-2 text-slate-400">· {b.note}</span> : null}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {(b.size / 1024 / 1024).toFixed(2)} MB · {tf("bk.stats", { u: b.users, h: b.heroes, i: b.items, e: b.equips })}
                      </div>
                      <div className="truncate text-[10px] text-slate-500">
                        {t("bk.chapters")}：{b.chapters ? b.chapters.split(",").map((x) => x.replace(":", "章 ")).join(" · ") : t("bk.noChapters")}
                      </div>
                    </div>
                    <Btn tone="ghost" className="!px-2 !py-1 text-[11px]" onClick={() => setRestoreTarget(b)}>
                      {t("bk.restore")}
                    </Btn>
                    <Btn
                      tone="danger"
                      className="!px-2 !py-1 text-[11px]"
                      onClick={async () => {
                        try {
                          await invoke("backup_delete", { file: b.file });
                          await loadBackups();
                          setMsg({ kind: "ok", text: t("bk.deleted") });
                        } catch (e) {
                          setMsg({ kind: "err", text: tf("bk.restoreFail", { e: String(e) }) });
                        }
                      }}>
                      {t("bk.delete")}
                    </Btn>
                  </div>
                ))}
                {backups.length === 0 && <div className="px-3 py-8 text-center text-xs text-slate-600">{t("bk.empty")}</div>}
              </div>
            </Card>
          </>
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
              }}>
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
                  }`}>
                  <div className="flex items-center gap-1.5">
                    <span className={`inline-block h-3 w-3 rounded-full border ${sendMode === "mail" ? "border-emerald-400 bg-emerald-400" : "border-white/30"}`} />
                    <span className="text-xs font-medium text-slate-100">{t("dlg.mail")}</span>
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-500">
                    {t("dlg.mailDesc")}
                  </div>
                </button>
                <button
                  onClick={() => setSendMode("gm")}
                  className={`rounded-lg border p-2 text-left transition-colors ${
                    sendMode === "gm" ? "border-emerald-400/60 bg-emerald-500/10" : "border-white/10 hover:border-white/25"
                  }`}>
                  <div className="flex items-center gap-1.5">
                    <span className={`inline-block h-3 w-3 rounded-full border ${sendMode === "gm" ? "border-emerald-400 bg-emerald-400" : "border-white/30"}`} />
                    <span className="text-xs font-medium text-slate-100">{t("dlg.direct")}</span>
                  </div>
                  <div className="mt-1 text-[10px] leading-snug text-slate-500">
                    {t("dlg.directDesc")}
                  </div>
                </button>
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 border-t border-white/10 px-5 py-3">
            <Btn tone="ghost" onClick={() => setPending(null)}>{t("common.cancel")}</Btn>
            <Btn
              tone="primary"
              onClick={async () => {
                const p2 = pending;
                setPending(null);
                const cmds0 =
                  p2.commands.length > 0
                    ? p2.commands
                    : (p2.mailLines ?? []).map((l) => {
                        const label = Object.keys(KIND_NUM).find((k) => KIND_NUM[k] === l.kind) ?? "item";
                        return `material ${kindToken(label)} ${l.id} ${l.count}`;
                      });
                // 没有 GM 命令 = 本地动作（如停止服务端），直接执行回调
                if (p2.channel !== "mail" && cmds0.length === 0) {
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
                    pushGmLog(tf("log.mailSent", { id }));
                    p2.onDone?.();
                  } catch (e) {
                    pushGmLog(tf("log.mailFail", { e: String(e) }));
                  }
                  return;
                }
                const cmds =
                  p2.commands.length > 0
                    ? p2.commands
                    : (p2.mailLines ?? []).map((l) => {
                        const label = Object.keys(KIND_NUM).find((k) => KIND_NUM[k] === l.kind) ?? "item";
                        return `material ${kindToken(label)} ${l.id} ${l.count}`;
                      });
                runBatch(cmds, p2.onDone);
              }}>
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
            <Btn tone="ghost" onClick={() => setRestoreTarget(null)}>{t("common.cancel")}</Btn>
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
              }}>
              {t("bk.restore")}
            </Btn>
          </div>
        </Modal>
      )}

    </div>
  );
}
