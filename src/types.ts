export type Settings = {
  server_dir: string;
  client_dir: string;
  keep_logs: number;
  player_uid: string;
  auto_backup: boolean;
  keep_backups: number;
  keep_pinned: number;
  backup_on_stop: boolean;
};

export type PortState = {
  label: string;
  port: number;
  listening: boolean;
  owner: string | null;
};

export type Probe = {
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

export type ServerHealth = { ok: boolean; online: number };

export type Status = {
  running: boolean;
  session_dir: string | null;
  procs: { name: string; running: boolean }[];
  ports: PortState[];
  health?: ServerHealth | null;
};

export type Chapter = { id: number; name: string };
export type Episode = { id: number; chapterId: number; name: string };
export type MatType = { type: number; name: string };
export type MatItem = { type: number; id: number; name: string; rawName: string; rare: number };
export type HeroRank = { rank: number; levelOffset: number; maxLevel: number };

export type Hero = {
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

export type BatchResult = { command: string; retcode: number; message: string };

export type DexItem = {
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

export type DexChar = {
  id: string;
  name_cn: string;
  name_en: string;
  rare: string;
  avatar_path: string;
  splash_path: string;
  note: string;
};

export type DexPsy = {
  id: string;
  name_cn: string;
  name_en: string;
  rare: string;
  icon_path: string;
  material: string;
};

export type DexStage = {
  id: string;
  chapter_id: string;
  code: string;
  name_cn: string;
  name_en: string;
};

export type DexChapter = { id: string; code: string; name_cn: string };

export type DexSkin = {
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
export type Sel = {
  key: string;
  kind: number;
  id: string;
  name: string;
  icon_path: string;
  qty: number;
};

export type InvRow = { kind: string; id: string; quantity: number };

export type Inventory = {
  items: InvRow[];
  currencies: InvRow[];
  equips: InvRow[];
  power: InvRow[];
  insight: InvRow[];
  skins: string[];
  psy_owned: { uid: number; equip_id: number; level: number; break_lv: number; refine_lv: number }[];
};

export type MailLine = { kind: number; id: number; count: number };

export type PresetItem = { kind: number; id: string; name: string; qty: number };
export type CartPreset = { name: string; items: PresetItem[] };
export type Toast = { id: number; kind: "ok" | "err"; text: string };

/** 二级确认弹窗内容 */
export type Pending = {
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

export const TABS = ["sdkserver", "gameserver", "muipserver"] as const;
export type Tab = (typeof TABS)[number];
export type Page = "run" | "gm" | "items" | "chars" | "account" | "psy" | "backup" | "pools";
export const ALL = "__all__";

export type PoolEntry = {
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

export type PoolsConfig = { ids: number[]; toml_path: string; found: boolean };

export type BackupMeta = {
  file: string;
  created_at: number;
  note: string;
  size: number;
  heroes: number;
  items: number;
  equips: number;
  users: number;
  chapters?: string;
  pinned?: boolean;
};

export const KIND_LABEL: Record<number, string> = {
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
 */
export const kindToken = (label: string): string => (label === "heroSkin" ? "skin" : label);

/** 类型名 → GM/邮件里的数字编号（与 enigma MaterialKind 一致） */
export const KIND_NUM: Record<string, number> = {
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
