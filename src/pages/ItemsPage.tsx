import { useMemo, useState } from "react";
import { t, tCat, tf } from "../i18n";
import { Btn, Card, Chip, Stars, img, inputCls, numCls, rareTopCls } from "../components/ui";
import { ALL, CartPreset, DexItem, Inventory, KIND_NUM, Sel } from "../types";

type Props = {
  items: DexItem[];
  inv: Inventory | null;
  uid: string;
  loadInv: () => Promise<void>;
  haveOf: (kind: string, id: string) => number;
  dn: (cn: string, en: string) => string;
  cart: Record<string, Sel>;
  setCart: React.Dispatch<React.SetStateAction<Record<string, Sel>>>;
  cartCount: number;
  bulkQty: string;
  setBulkQty: (v: string) => void;
  toggleSel: (kind: number, id: string, name: string, iconPath: string) => void;
  setQty: (key: string, v: number) => void;
  submitCart: () => void;
  presets: CartPreset[];
  savePresets: (next: CartPreset[]) => Promise<void>;
  notify: (kind: "ok" | "err", text: string) => void;
  onOpenCart: () => void;
};

const nid = (s: string) => Number(s) || 0;

export function ItemsPage({
  items,
  inv,
  uid,
  loadInv,
  haveOf,
  dn,
  cart,
  setCart,
  cartCount,
  bulkQty,
  setBulkQty,
  toggleSel,
  setQty,
  submitCart,
  presets,
  savePresets,
  notify,
  onOpenCart,
}: Props) {
  const [iQuery, setIQuery] = useState("");
  const [iCat, setICat] = useState(ALL);
  const [iRare, setIRare] = useState(0);
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [presetName, setPresetName] = useState("");

  const iCats = useMemo(() => {
    const set = new Set(items.map((i) => i.category).filter(Boolean));
    return [ALL, ...Array.from(set)];
  }, [items]);

  const shownItems = useMemo(() => {
    const q = iQuery.trim().toLowerCase();
    return items
      .filter((it) => {
        if (iCat !== ALL && it.category !== iCat) return false;
        if (iRare && Number(it.rare) !== iRare) return false;
        if (onlyOwned && haveOf(it.ty, it.id) <= 0) return false;
        if (!q) return true;
        return it.name_cn.toLowerCase().includes(q) || it.name_en.toLowerCase().includes(q) || it.id.includes(q);
      })
      .sort((a, b) => nid(a.id) - nid(b.id));
  }, [items, iCat, iRare, iQuery, onlyOwned, haveOf]);

  return (
    <>
      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input className={inputCls} value={iQuery} placeholder={t("common.search")} onChange={(e) => setIQuery(e.target.value)} />
          <span className="shrink-0 text-[11px] text-slate-500">
            {shownItems.length} / {items.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {iCats.map((c) => (
            <Chip key={c} active={iCat === c} onClick={() => setICat(c)}>
              {c === ALL ? t("common.all") : tCat(c)}
            </Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Chip active={iRare === 0} onClick={() => setIRare(0)}>
            {t("common.allStars")}
          </Chip>
          {[6, 5, 4, 3, 2, 1].map((r) => (
            <Chip key={r} active={iRare === r} onClick={() => setIRare(r)}>
              {r}★
            </Chip>
          ))}
          <span className="mx-1 h-4 w-px bg-white/10" />
          <Chip active={onlyOwned} onClick={() => setOnlyOwned(!onlyOwned)}>
            {t("common.onlyOwned")}
          </Chip>
          <Btn tone="load" className="!px-2 !py-0.5 text-[11px]" onClick={loadInv}>
            {t("dex.refreshInv")}
          </Btn>
          <span className="text-[11px] text-slate-500">
            {inv
              ? tf("dex.invSummary", {
                  i: inv.items.length,
                  c: inv.currencies.length,
                  e: inv.equips.length,
                  p: inv.power.length,
                })
              : uid
                ? t("dex.invNotLoaded")
                : t("dex.noUidInv")}
          </span>
        </div>
      </Card>

      {/* 发货单工具条 */}
      <Card className="sticky top-0 z-20 flex items-center gap-2 !py-2">
        <span className="text-xs text-slate-300">
          {t("dex.selected")}
          <b className="text-emerald-300">{cartCount}</b>
          {t("dex.selectedUnit")}
        </span>
        <span className="text-[11px] text-slate-500">{t("dex.bulkQty")}</span>
        <input
          className={`${numCls} !w-20`}
          value={bulkQty}
          onChange={(e) => setBulkQty(e.target.value.replace(/[^\d]/g, ""))}
        />
        <Btn
          tone="ghost"
          className="!px-2 !py-1 text-xs"
          onClick={() =>
            setCart((prev) =>
              Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, { ...v, qty: Number(bulkQty) || 1 }])),
            )
          }
        >
          {t("dex.applyAll")}
        </Btn>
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

      {/* 常用预设包 */}
      <Card className="flex flex-wrap items-center gap-2 !py-2">
        <span className="text-[11px] text-slate-400">{t("preset.label")}</span>
        {presets.map((pr) => (
          <div key={pr.name} className="flex items-center rounded-full border border-white/10 bg-white/5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const iconByKey = new Map<string, string>();
                for (const it of items) {
                  const k = KIND_NUM[it.ty || "item"] ?? 1;
                  iconByKey.set(`${k}:${it.id}`, it.icon_path);
                }
                const next: Record<string, Sel> = {};
                for (const row of pr.items) {
                  const key = `${row.kind}:${row.id}`;
                  next[key] = {
                    key,
                    kind: row.kind,
                    id: row.id,
                    name: row.name,
                    icon_path: iconByKey.get(key) ?? "",
                    qty: row.qty,
                  };
                }
                setCart(next);
                notify("ok", tf("preset.loaded", { name: pr.name, n: pr.items.length }));
              }}
              className="px-2.5 py-0.5 text-slate-200 hover:text-emerald-300"
            >
              {pr.name} ({pr.items.length})
            </button>
            <button
              type="button"
              onClick={async () => {
                await savePresets(presets.filter((x) => x.name !== pr.name));
                notify("ok", tf("preset.deleted", { name: pr.name }));
              }}
              className="pr-2 text-slate-500 hover:text-rose-400"
            >
              ×
            </button>
          </div>
        ))}
        {presets.length === 0 && <span className="text-[11px] text-slate-600">{t("preset.empty")}</span>}
        {cartCount > 0 && (
          <div className="ml-auto flex items-center gap-1.5">
            <input
              className={inputCls + " !w-36 !py-1"}
              value={presetName}
              placeholder={t("preset.namePlaceholder")}
              onChange={(e) => setPresetName(e.target.value)}
            />
            <Btn
              tone="ghost"
              className="!px-2 !py-1 text-[11px]"
              disabled={!presetName.trim()}
              onClick={async () => {
                const name = presetName.trim();
                if (!name) return;
                const rows = Object.values(cart).filter((r) => r.qty > 0 && r.id);
                const next = [
                  ...presets.filter((x) => x.name !== name),
                  { name, items: rows.map((r) => ({ kind: r.kind, id: r.id, name: r.name, qty: r.qty })) },
                ];
                await savePresets(next);
                setPresetName("");
                notify("ok", tf("preset.saved", { name }));
              }}
            >
              {t("preset.save")}
            </Btn>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
        {shownItems.map((it) => {
          const kind = KIND_NUM[it.ty || "item"] ?? 1;
          const key = `${kind}:${it.id}`;
          const row = cart[key];
          return (
            <div
              key={key + it.name_cn}
              onClick={() => toggleSel(kind, it.id, it.name_cn || it.name_en, it.icon_path)}
              className={`relative flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${rareTopCls(it.rare)} ${
                row
                  ? "border-emerald-400/70 bg-emerald-500/10"
                  : "border-[var(--line)] bg-[var(--card)] hover:border-emerald-400/40"
              }`}
            >
              {row && (
                <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded bg-emerald-400 text-[10px] font-bold leading-none text-black">
                  ✓
                </span>
              )}
              <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-black/30">
                {it.icon_path ? (
                  <img src={img(it.icon_path)} alt="" loading="lazy" className="pointer-events-none h-14 w-14 object-contain" />
                ) : (
                  <span className="text-[10px] text-slate-600">{t("common.noImage")}</span>
                )}
              </div>
              <div className="line-clamp-1 text-center text-[11px] text-slate-200">{dn(it.name_cn, it.name_en)}</div>
              <div className="flex items-center gap-1">
                <Stars rare={it.rare} />
                <span className="text-[10px] text-slate-500">{it.id || "—"}</span>
              </div>
              <div className="text-[9px] text-slate-500">
                {t("dex.have")}
                <b className="text-slate-300">{haveOf(it.ty, it.id).toLocaleString()}</b>
              </div>
              {row && (
                <input
                  className={numCls}
                  value={row.qty}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setQty(key, Number(e.target.value.replace(/[^\d]/g, "")) || 0)}
                />
              )}
              {it.note && <div className="text-[9px] text-amber-400/70">{it.note}</div>}
            </div>
          );
        })}
      </div>
    </>
  );
}
