import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "../i18n";
import { Btn, Card, Chip, Stars, img, inputCls, numCls, rareTopCls } from "../components/ui";
import { DexPsy, Inventory, Pending, Sel } from "../types";

type Props = {
  psy: DexPsy[];
  inv: Inventory | null;
  uid: string;
  loadInv: () => Promise<void>;
  haveOf: (kind: string, id: string) => number;
  dn: (cn: string, en: string) => string;
  cart: Record<string, Sel>;
  setCart: React.Dispatch<React.SetStateAction<Record<string, Sel>>>;
  cartCount: number;
  toggleSel: (kind: number, id: string, name: string, iconPath: string) => void;
  submitCart: () => void;
  ask: (p: Pending) => void;
  pushGmLog: (line: string) => void;
  notify: (kind: "ok" | "err", text: string) => void;
  onOpenCart: () => void;
};

export function PsyPage({
  psy,
  inv,
  uid,
  loadInv,
  haveOf,
  dn,
  cart,
  setCart,
  cartCount,
  toggleSel,
  submitCart,
  ask,
  pushGmLog,
  notify,
  onOpenCart,
}: Props) {
  const [pQuery, setPQuery] = useState("");
  const [pRare, setPRare] = useState(0);
  const [pOnlyOwned, setPOnlyOwned] = useState(false);
  const [psyView, setPsyView] = useState<"dex" | "mine">("dex");
  const [psyEdit, setPsyEdit] = useState<Record<number, { level?: string; brk?: string; ref?: string }>>({});
  const [psyMatQty, setPsyMatQty] = useState<Record<string, string>>({});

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
  }, [psy, pRare, pQuery, pOnlyOwned, haveOf]);

  const psyMaterials = useMemo(() => psy.filter((p) => p.material === "1"), [psy]);

  const shownPsyDex = useMemo(() => {
    const owned = new Set((inv?.psy_owned ?? []).map((x) => x.equip_id));
    return shownPsy
      .filter((p) => p.material !== "1")
      .sort((a, b) => {
        const oa = owned.has(Number(a.id)) ? 1 : 0;
        const ob = owned.has(Number(b.id)) ? 1 : 0;
        if (oa !== ob) return oa - ob;
        return Number(b.rare) - Number(a.rare) || Number(a.id) - Number(b.id);
      });
  }, [shownPsy, inv]);

  return (
    <>
      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input className={inputCls} value={pQuery} placeholder={t("common.search")} onChange={(e) => setPQuery(e.target.value)} />
          <span className="shrink-0 text-[11px] text-slate-500">
            {shownPsy.length} / {psy.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Chip active={psyView === "dex"} onClick={() => setPsyView("dex")}>
            {t("psy.viewDex")}
          </Chip>
          <Chip
            active={psyView === "mine"}
            onClick={() => {
              setPsyView("mine");
              loadInv();
            }}
          >
            {t("psy.viewMine")}{" "}
            {inv ? `(${inv.psy_owned.filter((x) => x.equip_id !== 1000 && x.equip_id !== 1001).length})` : ""}
          </Chip>
          <span className="mx-1 h-4 w-px bg-white/10" />
          <Chip active={pRare === 0} onClick={() => setPRare(0)}>
            {t("common.allStars")}
          </Chip>
          {[6, 5].map((r) => (
            <Chip key={r} active={pRare === r} onClick={() => setPRare(r)}>
              {r}★
            </Chip>
          ))}
          <span className="mx-1 h-4 w-px bg-white/10" />
          <Chip active={pOnlyOwned} onClick={() => setPOnlyOwned(!pOnlyOwned)}>
            {t("common.onlyOwned")}
          </Chip>
          <Btn tone="load" className="!px-2 !py-0.5 text-[11px]" onClick={loadInv}>
            {t("dex.refreshInv")}
          </Btn>
          <span className="text-[11px] text-slate-500">
            {inv ? tf("dex.ownedPsyN", { n: inv.equips.length }) : uid ? t("dex.invNotLoaded") : t("dex.noUid")}
          </span>
        </div>
      </Card>

      <Card className="sticky top-0 z-20 flex items-center gap-2 !py-2">
        <span className="text-xs text-slate-300">
          {t("dex.selected")}
          <b className="text-emerald-300">{cartCount}</b>
          {t("dex.selectedUnit")}
        </span>
        <span className="text-[11px] text-slate-500">{t("psy.oneEach")}</span>
        <Btn tone="ghost" className="!px-2 !py-1 text-xs" onClick={onOpenCart} disabled={cartCount === 0}>
          {t("cart.view")}
        </Btn>
        <Btn tone="ghost" className="!px-2 !py-1 text-xs" onClick={() => setCart({})} disabled={cartCount === 0}>
          {t("common.clear")}
        </Btn>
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
                  <div className="text-[9px] text-slate-500">
                    {m.rare}★ · {t("psy.materialNote")}
                  </div>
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
                  }
                >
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
            {(inv?.psy_owned ?? [])
              .filter((x) => x.equip_id !== 1000 && x.equip_id !== 1001 && psy.some((p) => Number(p.id) === x.equip_id))
              .map((it) => {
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
                        onChange={(e) =>
                          setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], level: e.target.value.replace(/[^\d]/g, "") } }))
                        }
                      />
                      <span>{t("psy.break")}</span>
                      <input
                        className={`${numCls} !w-10`}
                        value={psyEdit[it.uid]?.brk ?? String(it.break_lv)}
                        onChange={(e) =>
                          setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], brk: e.target.value.replace(/[^\d]/g, "") } }))
                        }
                      />
                      <span>{t("psy.refine")}</span>
                      <input
                        className={`${numCls} !w-10`}
                        value={psyEdit[it.uid]?.ref ?? String(it.refine_lv)}
                        onChange={(e) =>
                          setPsyEdit((p) => ({ ...p, [it.uid]: { ...p[it.uid], ref: e.target.value.replace(/[^\d]/g, "") } }))
                        }
                      />
                      <Btn
                        tone="ghost"
                        className="!px-2 !py-1 text-[11px]"
                        onClick={() => {
                          const e0 = psyEdit[it.uid] ?? {};
                          const lvl = Number(e0.level ?? it.level);
                          const brk = Number(e0.brk ?? it.break_lv);
                          const ref = Number(e0.ref ?? it.refine_lv);
                          ask({
                            title: t("psy.setConfirmTitle"),
                            lines: [
                              `${nm} (uid ${it.uid})`,
                              `Lv${it.level} / ${t("psy.break")} ${it.break_lv} / ${t("psy.refine")} ${it.refine_lv} → Lv${lvl} / ${t("psy.break")} ${brk} / ${t("psy.refine")} ${ref}`,
                            ],
                            warn: t("psy.setConfirmWarn"),
                            channel: "gm",
                            commands: [],
                            onDone: async () => {
                              try {
                                await invoke("equip_set", {
                                  uid: it.uid,
                                  playerUid: Number(uid),
                                  level: lvl,
                                  breakLv: brk,
                                  refineLv: ref,
                                });
                                const msg = tf("psy.setDone", { name: nm, lvl, brk, ref });
                                pushGmLog(msg + " · " + t("psy.setHint"));
                                notify("ok", msg);
                                await loadInv();
                              } catch (err) {
                                const msg = tf("acts.saveFail", { e: String(err) });
                                pushGmLog(msg);
                                notify("err", msg);
                              }
                            },
                          });
                        }}
                      >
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
                                const msg = tf("psy.deleted", { name: nm, uid: it.uid });
                                pushGmLog(msg);
                                notify("ok", msg);
                                await loadInv();
                              } catch (err) {
                                const msg = tf("psy.deleteFail", { e: String(err) });
                                pushGmLog(msg);
                                notify("err", msg);
                              }
                            },
                          })
                        }
                      >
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
                      }
                    >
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
              className={`relative flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${rareTopCls(x.rare)} ${
                row ? "border-emerald-400/70 bg-emerald-500/10" : "border-[var(--line)] bg-[var(--card)] hover:border-emerald-400/40"
              }`}
            >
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
              <div className="text-[9px] text-slate-500">{row ? t("psy.selectedOne") : t("psy.clickToPick")}</div>
            </div>
          );
        })}
      </div>
      {shownPsy.length === 0 && (
        <Card className="text-center text-xs text-slate-500">{psy.length === 0 ? t("psy.noData") : t("psy.noMatch")}</Card>
      )}
    </>
  );
}
