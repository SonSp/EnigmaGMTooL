import { useMemo, useState } from "react";
import { t, tf } from "../i18n";
import { Btn, Card, Chip, Stars, img, inputCls, numCls } from "../components/ui";
import { DexChar, Hero, Pending } from "../types";

type Props = {
  uid: string;
  setUid: (v: string) => void;
  saveUid: (v: string) => Promise<void>;
  loadOnline: () => Promise<void>;
  loadOwned: () => Promise<void>;
  ownedHeroes: Hero[];
  charById: Record<string, DexChar>;
  dn: (cn: string, en: string) => string;
  ask: (p: Pending) => void;
  pushGmLog: (line: string) => void;
};

type HeroEditMap = Record<
  number,
  { level?: string; rank?: string; reso?: string; portrait?: string; destiny?: string; destinyRank?: string; stone?: string }
>;

export function AccountPage({
  uid,
  setUid,
  saveUid,
  loadOnline,
  loadOwned,
  ownedHeroes,
  charById,
  dn,
  ask,
  pushGmLog,
}: Props) {
  const [aRare, setARare] = useState(0);
  const [aQuery, setAQuery] = useState("");
  const [heroEdit, setHeroEdit] = useState<HeroEditMap>({});
  const [loadingOwned, setLoadingOwned] = useState(false);

  const shownOwned = useMemo(() => {
    const q = aQuery.trim().toLowerCase();
    return ownedHeroes
      .filter((h) => {
        const cn = charById[String(h.id)];
        if (aRare && Number(cn?.rare ?? 0) !== aRare) return false;
        if (!q) return true;
        return (
          (cn?.name_cn ?? "").toLowerCase().includes(q) ||
          (cn?.name_en ?? h.name).toLowerCase().includes(q) ||
          String(h.id).includes(q)
        );
      })
      .sort((a, b) => a.id - b.id);
  }, [ownedHeroes, aRare, aQuery, charById]);

  const ownedRareCount = useMemo(() => {
    const m: Record<number, number> = {};
    for (const h of ownedHeroes) {
      const r = Number(charById[String(h.id)]?.rare ?? 0);
      if (r) m[r] = (m[r] ?? 0) + 1;
    }
    return m;
  }, [ownedHeroes, charById]);

  const rankOf = (h: Hero, rank: number) => h.ranks?.find((r) => r.rank === rank) ?? h.ranks?.[0];
  const dispLevelOf = (h: Hero) => Math.max(1, h.level);

  const submitHeroEdit = (h: Hero, mode: "set" | "materials" = "set") => {
    const e = heroEdit[h.id] ?? {};
    const targetRank = Number(e.rank ?? h.rank);
    const rk = rankOf(h, targetRank);
    const currentDispLv = dispLevelOf(h);
    const currentDbLevel = (rankOf(h, h.rank)?.levelOffset ?? 0) + currentDispLv;
    const maxLv = rk?.maxLevel ?? 60;
    const rawLv = e.level !== undefined && e.level !== "" ? Number(e.level) : Math.min(currentDispLv, maxLv);
    const dispLv = Math.max(1, Math.min(maxLv, Number.isFinite(rawLv) ? rawLv : 1));
    const dbLevel = (rk?.levelOffset ?? 0) + dispLv;
    const reso = Number(e.reso ?? h.resonance);
    const portrait = Number(e.portrait ?? h.portraitLevel);
    const name = charById[String(h.id)]?.name_cn || h.name;
    const cmds: string[] = [];
    const lines: string[] = [];

    const wantDestiny = Number(e.destinyRank ?? h.destinyRank) || 0;
    const wantStone = Number(e.stone ?? h.destinyStone) || 0;

    if (mode === "materials") {
      const destinyArgs = h.maxDestinyRank > 0 && wantDestiny >= 1 ? ` ${wantDestiny} ${wantStone}` : "";
      cmds.push(`hero upgrade materials ${h.id} ${dbLevel} ${reso}${destinyArgs}`);
      lines.push(`${name}: ${t("acc.fillHint")}`);
      lines.push(
        `洞悉 ${targetRank} / Lv${dispLv} / ${t("acc.reso")} ${reso}` +
          (destinyArgs ? ` / ${t("acc.destiny")} ${wantDestiny}` : ""),
      );
    } else {
      if (dbLevel !== currentDbLevel) {
        cmds.push(`hero level ${h.id} ${dbLevel}`);
        lines.push(`${name}: ${t("acc.level")} ${currentDispLv} → ${dispLv}（洞悉 ${h.rank} → ${targetRank}）`);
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
        <Btn
          tone="load"
          disabled={loadingOwned}
          onClick={async () => {
            setLoadingOwned(true);
            try {
              await loadOwned();
            } finally {
              setLoadingOwned(false);
            }
          }}
          className="shrink-0"
        >
          {t("acc.load")}
        </Btn>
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
          <input
            className={inputCls + " ml-auto max-w-[220px]"}
            value={aQuery}
            placeholder={t("acc.searchPlaceholder")}
            onChange={(e) => setAQuery(e.target.value)}
          />
        </div>
      </Card>

      <Card className="p-0">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2">
          <div className="text-xs text-slate-400">
            {shownOwned.length !== ownedHeroes.length
              ? tf("acc.countFiltered", { n: shownOwned.length, total: ownedHeroes.length })
              : tf("acc.count", { n: shownOwned.length })}
          </div>
          <div className="text-[11px] text-slate-600">{t("acc.hint")}</div>
        </div>
        <div className="max-h-[60vh] overflow-auto">
          {shownOwned.map((h) => {
            const cn = charById[String(h.id)];
            const e = heroEdit[h.id] ?? {};
            const hasEdit = Object.values(e).some((v) => v !== undefined && v !== "");
            return (
              <div
                key={h.id}
                className={`flex flex-col gap-2 border-b border-white/5 px-3 py-2.5 last:border-0 ${
                  hasEdit ? "border-l-2 border-l-emerald-400 bg-emerald-500/5" : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full bg-black/30">
                    {cn?.avatar_path ? <img src={img(cn.avatar_path)} alt="" loading="lazy" className="h-10 w-10 object-cover" /> : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-slate-200">{dn(cn?.name_cn || "", h.name)}</span>
                      <Stars rare={cn?.rare ?? 0} />
                      <span className="text-[10px] text-slate-500">id {h.id}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Lv<b className="text-slate-200">{dispLevelOf(h)}</b>/{rankOf(h, h.rank)?.maxLevel ?? "?"} ·{" "}
                      {t("acc.rank")} <b className="text-slate-200">{h.rank}</b> · {t("acc.reso")}{" "}
                      <b className="text-slate-200">{h.resonance}</b> · {t("acc.portrait")}{" "}
                      <b className="text-slate-200">{h.portraitLevel}</b>
                    </div>
                  </div>
                  {hasEdit && (
                    <Btn
                      tone="ghost"
                      className="!px-2 !py-0.5 text-[10px]"
                      onClick={() => setHeroEdit((prev) => ({ ...prev, [h.id]: {} }))}
                    >
                      {t("acc.resetRow")}
                    </Btn>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pl-[52px]">
                  <label className="text-[10px] text-slate-500">{t("acc.rank")}</label>
                  <select
                    className={`${numCls} !w-14`}
                    value={e.rank ?? String(h.rank)}
                    onChange={(ev) => {
                      const nextRank = Number(ev.target.value);
                      const nextMax = rankOf(h, nextRank)?.maxLevel ?? 60;
                      const nextLv = String(Math.min(dispLevelOf(h), nextMax));
                      setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], rank: ev.target.value, level: nextLv } }));
                    }}
                  >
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
                    className={`${numCls} !w-14`}
                    value={
                      e.level && e.level !== ""
                        ? e.level
                        : String(Math.min(dispLevelOf(h), rankOf(h, Number(e.rank ?? h.rank))?.maxLevel ?? 60))
                    }
                    onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], level: ev.target.value } }))}
                  >
                    {Array.from({ length: rankOf(h, Number(e.rank ?? h.rank))?.maxLevel ?? 60 }, (_, i) => i + 1).map((lv) => (
                      <option key={lv} value={lv}>
                        {lv}
                      </option>
                    ))}
                  </select>
                  <label className="text-[10px] text-slate-500">{t("acc.reso")}</label>
                  <select
                    className={`${numCls} !w-14`}
                    value={e.reso ?? String(h.resonance)}
                    onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], reso: ev.target.value } }))}
                  >
                    {Array.from({ length: h.maxEditableResonance ?? 15 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                  <label className="text-[10px] text-slate-500">{t("acc.portrait")}</label>
                  <select
                    className={`${numCls} !w-12`}
                    value={e.portrait ?? String(h.portraitLevel)}
                    onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], portrait: ev.target.value } }))}
                  >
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
                        className={`${numCls} !w-12`}
                        value={e.destinyRank ?? String(h.destinyRank)}
                        onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], destinyRank: ev.target.value } }))}
                      >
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
                        onChange={(ev) => setHeroEdit((p) => ({ ...p, [h.id]: { ...p[h.id], stone: ev.target.value } }))}
                      >
                        <option value="0">{t("acc.stoneNone")}</option>
                        {(h.destinyStones ?? []).map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name.length > 12 ? st.name.slice(0, 12) + "…" : st.name}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  <div className="ml-auto flex items-center gap-1.5">
                    <Btn tone="ghost" className="!px-2 !py-1 text-[11px]" onClick={() => submitHeroEdit(h, "materials")}>
                      {t("acc.fillMaterials")}
                    </Btn>
                    <Btn tone={hasEdit ? "primary" : "default"} className="!px-2 !py-1 text-[11px]" onClick={() => submitHeroEdit(h, "set")}>
                      {t("common.modify")}
                    </Btn>
                  </div>
                </div>
              </div>
            );
          })}
          {ownedHeroes.length === 0 && <div className="px-3 py-6 text-center text-xs text-slate-600">{t("acc.emptyHint")}</div>}
        </div>
      </Card>
    </>
  );
}
