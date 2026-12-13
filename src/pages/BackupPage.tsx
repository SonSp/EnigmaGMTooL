import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "../i18n";
import { Btn, Card, inputCls, numCls } from "../components/ui";
import { BackupMeta, Hero, Inventory, Settings } from "../types";

type Props = {
  settings: Settings;
  setSettings: React.Dispatch<React.SetStateAction<Settings>>;
  inv: Inventory | null;
  ownedHeroes: Hero[];
  backups: BackupMeta[];
  bkDir: string;
  loadBackups: () => Promise<void>;
  setRestoreTarget: (b: BackupMeta | null) => void;
  setMsg: (m: { kind: "err" | "ok"; text: string } | null) => void;
};

export function BackupPage({
  settings,
  setSettings,
  inv,
  ownedHeroes,
  backups,
  bkDir,
  loadBackups,
  setRestoreTarget,
  setMsg,
}: Props) {
  const [bkNote, setBkNote] = useState("");
  const [creating, setCreating] = useState(false);

  return (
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
            <Btn tone="load" className="!px-3 !py-1 text-xs" onClick={loadBackups}>
              {t("bk.refresh")}
            </Btn>
            <Btn tone="ghost" className="!px-3 !py-1 text-xs" onClick={() => invoke("open_path", { path: bkDir })}>
              {t("bk.openDir")}
            </Btn>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--line)] pt-3">
          <input
            className={inputCls}
            value={bkNote}
            placeholder={t("bk.notePlaceholder")}
            onChange={(e) => setBkNote(e.target.value)}
          />
          <Btn
            tone="primary"
            disabled={creating}
            className="shrink-0"
            onClick={async () => {
              setCreating(true);
              try {
                const m = await invoke<BackupMeta>("backup_now", { note: bkNote.trim() });
                setBkNote("");
                await loadBackups();
                setMsg({ kind: "ok", text: t("bk.created") + " · " + m.file });
              } catch (e) {
                setMsg({ kind: "err", text: tf("bk.restoreFail", { e: String(e) }) });
              } finally {
                setCreating(false);
              }
            }}
          >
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
          <span className="text-slate-500" title={t("bk.keepPinnedHint")}>
            {t("bk.keepPinned")}
          </span>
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
          <div className="text-xs text-slate-400">
            {t("bk.list")} · {backups.length}
          </div>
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
                }}
              >
                {t("bk.delete")}
              </Btn>
            </div>
          ))}
          {backups.length === 0 && <div className="px-3 py-8 text-center text-xs text-slate-600">{t("bk.empty")}</div>}
        </div>
      </Card>
    </>
  );
}
