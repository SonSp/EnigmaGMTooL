import { useMemo, useState } from "react";
import { t, tf } from "../i18n";
import { Btn, Card, Chip, Modal, Stars, img, inputCls, rareTopCls } from "../components/ui";
import { DexChar, DexSkin, Pending, kindToken } from "../types";

type Props = {
  chars: DexChar[];
  skins: DexSkin[];
  uid: string;
  ownedHeroIds: Set<string>;
  ownedSkinIds: Set<string>;
  loadOwned: () => Promise<void>;
  dn: (cn: string, en: string) => string;
  ask: (p: Pending) => void;
};

const nid = (s: string) => Number(s) || 0;

export function CharsPage({ chars, skins, uid, ownedHeroIds, ownedSkinIds, loadOwned, dn, ask }: Props) {
  const [cQuery, setCQuery] = useState("");
  const [cRare, setCRare] = useState(0);
  const [selChar, setSelChar] = useState<DexChar | null>(null);
  const [loadingOwned, setLoadingOwned] = useState(false);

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

  return (
    <>
      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input className={inputCls} value={cQuery} placeholder={t("common.search")} onChange={(e) => setCQuery(e.target.value)} />
          <Btn
            tone="load"
            disabled={loadingOwned}
            className="shrink-0 !px-3 !py-1 text-xs"
            onClick={async () => {
              setLoadingOwned(true);
              try {
                await loadOwned();
              } finally {
                setLoadingOwned(false);
              }
            }}
          >
            {t("chars.loadOwned")}
          </Btn>
          <span className="shrink-0 text-[11px] text-slate-500">
            {shownChars.length} / {chars.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          <Chip active={cRare === 0} onClick={() => setCRare(0)}>
            {t("common.allStars")}
          </Chip>
          {[6, 5, 4, 3, 2].map((r) => (
            <Chip key={r} active={cRare === r} onClick={() => setCRare(r)}>
              {r}★
            </Chip>
          ))}
        </div>
      </Card>

      {selChar && (
        <Modal onClose={() => setSelChar(null)}>
          <div className="flex gap-3 p-4">
            <div className="w-40 shrink-0 overflow-hidden rounded-lg bg-black/30">
              {selChar.splash_path ? (
                <img src={img(selChar.splash_path)} alt="" className="h-72 w-full object-cover object-top" />
              ) : (
                <div className="flex h-72 items-center justify-center text-xs text-slate-600">{t("chars.noSplash")}</div>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-baseline gap-2">
                <span className="text-base font-semibold text-slate-100">{dn(selChar.name_cn, selChar.name_en)}</span>
                <span className="text-xs text-slate-400">{selChar.name_en}</span>
                <Stars rare={selChar.rare} />
                <span className="text-[11px] text-slate-500">id={selChar.id}</span>
                <button className="ml-auto text-[11px] text-slate-500 hover:text-slate-300" onClick={() => setSelChar(null)}>
                  {t("common.close")}
                </button>
              </div>
              <div className="flex gap-2">
                <Btn
                  tone="primary"
                  className="!px-3 !py-1 text-xs"
                  onClick={() =>
                    ask({
                      title: tf("dlg.addCharTitle", { uid }),
                      lines: [`${dn(selChar.name_cn, selChar.name_en)} ${selChar.name_en}（id ${selChar.id}）× 1`],
                      warn: t("chars.addDupWarn"),
                      commands: [`material hero ${selChar.id} 1`],
                    })
                  }
                >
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
                        {s.image_path ? (
                          <img src={img(s.image_path)} alt="" loading="lazy" className="h-32 w-full object-cover object-top" />
                        ) : (
                          <div className="flex h-32 items-center justify-center text-[10px] text-slate-600">{t("common.noImage")}</div>
                        )}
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
                      <Btn
                        className="mt-1 w-full !px-1 !py-0.5 text-[10px]"
                        disabled={!!s.note || owned || isPortrait}
                        onClick={() =>
                          ask({
                            title: tf("dlg.addSkinTitle", { uid }),
                            lines: [`${dn(selChar.name_cn, selChar.name_en)} · ${dn(s.name_cn, s.name_en)}（skin ${s.id}）`],
                            warn: s.note ? t("chars.skinNotInData") : t("chars.skinWarn"),
                            commands: [`material ${kindToken("heroSkin")} ${s.id} 1`],
                          })
                        }
                      >
                        {s.note ? t("common.notInData") : owned ? t("common.owned") : isPortrait ? t("chars.portraitSkin") : t("common.add")}
                      </Btn>
                    </div>
                  );
                })}
                {selSkins.length === 0 && <div className="text-[11px] text-slate-600">{t("chars.noSkinData")}</div>}
              </div>
            </div>
          </div>
        </Modal>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
        {shownChars.map((c) => (
          <div
            key={c.id}
            className={`flex flex-col items-center gap-1 rounded-xl border p-2 transition-colors ${rareTopCls(c.rare)} ${
              selChar?.id === c.id ? "border-emerald-400/50 bg-emerald-500/10" : "border-[var(--line)] bg-[var(--card)]"
            }`}
          >
            <button className="flex flex-col items-center gap-1" onClick={() => setSelChar(c)}>
              <div className="relative h-16 w-16 overflow-hidden rounded-full bg-black/30">
                {c.avatar_path ? (
                  <img src={img(c.avatar_path)} alt="" loading="lazy" className="h-16 w-16 object-cover" />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center text-[10px] text-slate-600">
                    {c.note ? t("common.notReleased") : t("common.noImage")}
                  </div>
                )}
                {ownedHeroIds.has(c.id) && (
                  <span className="absolute inset-x-0 bottom-0 bg-emerald-500/80 text-center text-[8px] text-black">
                    {t("common.have")}
                  </span>
                )}
              </div>
              <div className="line-clamp-1 text-center text-[11px] text-slate-200">{dn(c.name_cn, c.name_en)}</div>
              <Stars rare={c.rare} />
            </button>
            <Btn
              className="w-full !px-1 !py-0.5 text-[10px]"
              disabled={!!c.note || ownedHeroIds.has(c.id)}
              onClick={() =>
                ask({
                  title: tf("dlg.addCharTitle", { uid }),
                  lines: [`${dn(c.name_cn, c.name_en)} ${c.name_en}（id ${c.id}）× 1`],
                  warn: t("chars.charWarn"),
                  commands: [`material hero ${c.id} 1`],
                })
              }
            >
              {c.note ? t("common.notReleased") : ownedHeroIds.has(c.id) ? t("common.owned") : t("common.add")}
            </Btn>
          </div>
        ))}
      </div>
    </>
  );
}
