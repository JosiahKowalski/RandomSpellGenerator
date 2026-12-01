import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Dices,
  Loader2,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Spell, SpellSlotState, TableSheetState } from "../types/spell";
import { SPELL_LEVELS } from "../lib/constants";
import { getEffectiveMaxSlots } from "../lib/spellEngine";
import {
  ABILITY_META,
  formatSigned,
  getDerivedSheetStats,
} from "../lib/sheetEngine";
import {
  buildSpellRollFormula,
  getCantripTierMultiplier,
  parseSpellRolls,
  shouldSuggestAiFallback,
} from "../lib/spellRollParser";
import {
  analyzeSpellRollsWithAi,
  clearCachedAiSpellProfile,
  getCachedAiSpellProfile,
} from "../lib/aiSpellRollCache";
import { useAiAvailability } from "../lib/useAiAvailability";

export interface SpellCastTrayPanelProps {
  catalog: Spell[];
  knownSpells: Spell[];
  rolledSpells: Spell[];
  casterLevel: number;
  slotState: SpellSlotState;
  sheet: TableSheetState;
  onUpdateSheet: (updater: (prev: TableSheetState) => TableSheetState) => void;
  onOpenSheet: () => void;
  advMode: "normal" | "advantage" | "disadvantage";
  onChangeAdvMode: (mode: "normal" | "advantage" | "disadvantage") => void;
  selectedSpell: Spell | null;
  onSelectSpell: (spell: Spell | null) => void;
  initialCastLevel?: number | null;
  castAlreadySpent?: boolean;
  handoffSeq?: number;
  onRollFormula: (
    formula: string,
    label: string,
    options?: { showHalf?: boolean }
  ) => void;
  onCastSpell: (spell: Spell, slotLevel: number | null) => void;
  onOpenSpell: (spell: Spell) => void;
}

export const SpellCastTrayPanel: React.FC<SpellCastTrayPanelProps> = ({
  catalog,
  knownSpells,
  rolledSpells,
  casterLevel,
  slotState,
  sheet,
  onUpdateSheet,
  onOpenSheet,
  advMode,
  onChangeAdvMode,
  selectedSpell,
  onSelectSpell,
  initialCastLevel,
  castAlreadySpent,
  handoffSeq,
  onRollFormula,
  onCastSpell,
  onOpenSpell,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [editingStats, setEditingStats] = useState<boolean>(false);
  const [castLevel, setCastLevel] = useState<number>(() => {
    if (!selectedSpell) return 1;
    const minLevel = Math.max(1, selectedSpell.levelIndex);
    if (
      typeof initialCastLevel === "number" &&
      initialCastLevel >= minLevel &&
      initialCastLevel <= 9
    ) {
      return initialCastLevel;
    }
    return minLevel;
  });
  const [isCrit, setIsCrit] = useState<boolean>(false);
  const [slotSpentFeedback, setSlotSpentFeedback] = useState<boolean>(false);
  const [handoffSpentLevel, setHandoffSpentLevel] = useState<
    number | "cantrip" | null
  >(() => {
    if (!selectedSpell || !castAlreadySpent) return null;
    if (selectedSpell.levelIndex === 0) return "cantrip";
    const minLevel = Math.max(1, selectedSpell.levelIndex);
    return typeof initialCastLevel === "number" &&
      initialCastLevel >= minLevel &&
      initialCastLevel <= 9
      ? initialCastLevel
      : minLevel;
  });

  const derived = useMemo(
    () => getDerivedSheetStats(sheet, casterLevel),
    [sheet, casterLevel]
  );
  const stats = {
    spellAttack: derived.spellAttack,
    saveDC: derived.saveDC,
    spellMod: derived.spellMod,
  };
  const hasSpellOverride =
    sheet.overrides.spellAttack !== null ||
    sheet.overrides.saveDC !== null ||
    sheet.overrides.spellMod !== null;

  const aiAvailable = useAiAvailability();
  const showAiFeatures = aiAvailable === true;
  const [aiCacheVersion, setAiCacheVersion] = useState<number>(0);
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Sync cast level, crit, spent cue, and in-flight AI parse whenever selected spell or handoff changes
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setAiLoading(false);
    setAiError(null);
    if (selectedSpell) {
      const minLevel = Math.max(1, selectedSpell.levelIndex);
      const resolvedLevel =
        typeof initialCastLevel === "number" &&
        initialCastLevel >= minLevel &&
        initialCastLevel <= 9
          ? initialCastLevel
          : minLevel;
      setCastLevel(resolvedLevel);
      setIsCrit(false);
      setSlotSpentFeedback(false);
      if (castAlreadySpent) {
        setHandoffSpentLevel(
          selectedSpell.levelIndex === 0 ? "cantrip" : resolvedLevel
        );
      } else {
        setHandoffSpentLevel(null);
      }
    } else {
      setHandoffSpentLevel(null);
    }
  }, [selectedSpell, initialCastLevel, castAlreadySpent, handoffSeq]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Combine Known + Rolled spells into deduplicated quick picks, prioritizing spells with detected rolls
  const spellbookPicks = useMemo(() => {
    const seen = new Set<string>();
    const combined: Array<{ spell: Spell; rollable: boolean }> = [];
    for (const s of [...knownSpells, ...rolledSpells]) {
      const k = s.name.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        const profile =
          (showAiFeatures ? getCachedAiSpellProfile(s) : null) ??
          parseSpellRolls(s);
        combined.push({ spell: s, rollable: profile.hasAnyRoll });
      }
    }
    combined.sort((a, b) => Number(b.rollable) - Number(a.rollable));
    return combined;
    // aiCacheVersion refreshes grouping if an AI parse newly finds rolls for a spell
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [knownSpells, rolledSpells, aiCacheVersion, showAiFeatures]);

  // Search full catalog
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const exactOrPrefix: Spell[] = [];
    const contains: Spell[] = [];
    for (const s of catalog) {
      const lower = s.name.toLowerCase();
      if (lower.startsWith(q)) exactOrPrefix.push(s);
      else if (lower.includes(q)) contains.push(s);
    }
    return [...exactOrPrefix, ...contains].slice(0, 7);
  }, [catalog, searchQuery]);

  const effectiveMax = useMemo(
    () => getEffectiveMaxSlots(slotState, casterLevel),
    [slotState, casterLevel]
  );

  const parsedProfile = useMemo(() => {
    if (!selectedSpell) return null;
    return (
      (showAiFeatures ? getCachedAiSpellProfile(selectedSpell) : null) ??
      parseSpellRolls(selectedSpell)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSpell, aiCacheVersion, showAiFeatures]);

  const suggestAiFallback = useMemo(() => {
    if (!showAiFeatures || !selectedSpell || !parsedProfile) return false;
    return shouldSuggestAiFallback(selectedSpell, parsedProfile);
  }, [showAiFeatures, selectedSpell, parsedProfile]);

  const handleAnalyzeWithAi = async (forceRefresh = false) => {
    if (!showAiFeatures || !selectedSpell || aiLoading) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setAiLoading(true);
    setAiError(null);

    try {
      await analyzeSpellRollsWithAi(selectedSpell, controller.signal, {
        forceRefresh,
      });
      if (controller.signal.aborted) return;
      setAiCacheVersion((v) => v + 1);
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error ? err.message : "Could not analyze spell rolls.";
      setAiError(msg);
    } finally {
      if (!controller.signal.aborted) {
        setAiLoading(false);
      }
    }
  };

  const handleResetAiProfile = () => {
    if (!selectedSpell) return;
    clearCachedAiSpellProfile(selectedSpell);
    setAiError(null);
    setAiCacheVersion((v) => v + 1);
  };

  const handlePickSpell = (spell: Spell) => {
    onSelectSpell(spell);
    setSearchQuery("");
  };

  const handleRollAttack = () => {
    if (!selectedSpell || !parsedProfile?.attackType) return;
    const dicePrefix =
      advMode === "advantage"
        ? "2d20kh1"
        : advMode === "disadvantage"
        ? "2d20kl1"
        : "1d20";
    const modStr =
      stats.spellAttack >= 0
        ? `+${stats.spellAttack}`
        : `${stats.spellAttack}`;
    const modeTag =
      advMode === "advantage"
        ? " (Adv)"
        : advMode === "disadvantage"
        ? " (Dis)"
        : "";
    onRollFormula(
      `${dicePrefix}${modStr}`,
      `${selectedSpell.name} · Attack${modeTag}`
    );
  };

  const handleSpendSlot = () => {
    if (!selectedSpell || selectedSpell.levelIndex === 0) return;
    onCastSpell(selectedSpell, castLevel);
    setHandoffSpentLevel(null);
    setSlotSpentFeedback(true);
    window.setTimeout(() => setSlotSpentFeedback(false), 750);
  };

  const slotInfoForCastLevel = useMemo(() => {
    if (!selectedSpell || selectedSpell.levelIndex === 0) return null;
    const key = String(castLevel);
    const max = effectiveMax[key] ?? 0;
    const used = Math.min(max, Math.max(0, slotState.used[key] ?? 0));
    const remaining = Math.max(0, max - used);
    return { max, remaining };
  }, [selectedSpell, castLevel, effectiveMax, slotState.used]);

  return (
    <div className="space-y-4">
      {/* Compact Caster Stats Summary (Synced with Sheet) + Inline Overrides */}
      <div className="rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian px-3 py-2 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-muted dark:text-ash">
            <span>
              Atk{" "}
              <strong className="font-mono text-ink dark:text-parchment">
                {formatSigned(stats.spellAttack)}
              </strong>
              {sheet.overrides.spellAttack !== null && (
                <span className="text-sienna dark:text-brass ml-0.5">*</span>
              )}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              DC{" "}
              <strong className="font-mono text-ink dark:text-parchment">
                {stats.saveDC}
              </strong>
              {sheet.overrides.saveDC !== null && (
                <span className="text-sienna dark:text-brass ml-0.5">*</span>
              )}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Mod{" "}
              <strong className="font-mono text-ink dark:text-parchment">
                {formatSigned(stats.spellMod)}
              </strong>
              {sheet.overrides.spellMod !== null && (
                <span className="text-sienna dark:text-brass ml-0.5">*</span>
              )}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setEditingStats((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-lapis dark:text-lapis-dark hover:underline whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>{editingStats ? "Done" : "Override"}</span>
          </button>
        </div>

        {editingStats && (
          <div className="space-y-2.5 pt-2 border-t border-limestone/70 dark:border-charcoal-border/70">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {
                    key: "spellAttack",
                    label: "Attack",
                    current: stats.spellAttack,
                    autoVal: derived.autoSpellAttack,
                    format: (v: number) => formatSigned(v),
                    min: -10,
                    max: 30,
                  },
                  {
                    key: "saveDC",
                    label: "Save DC",
                    current: stats.saveDC,
                    autoVal: derived.autoSaveDC,
                    format: (v: number) => String(v),
                    min: 1,
                    max: 40,
                  },
                  {
                    key: "spellMod",
                    label: "Mod",
                    current: stats.spellMod,
                    autoVal: derived.autoSpellMod,
                    format: (v: number) => formatSigned(v),
                    min: -10,
                    max: 20,
                  },
                ] as const
              ).map((item) => {
                const step = (delta: number) => {
                  const next = Math.max(
                    item.min,
                    Math.min(item.max, item.current + delta)
                  );
                  onUpdateSheet((prev) => ({
                    ...prev,
                    overrides: {
                      ...prev.overrides,
                      [item.key]: next === item.autoVal ? null : next,
                    },
                  }));
                };
                return (
                  <div key={item.key} className="space-y-1">
                    <span className="block text-[11px] text-ink-muted dark:text-ash">
                      {item.label}
                    </span>
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => step(-1)}
                        aria-label={`Decrease ${item.label}`}
                        className="h-6 w-6 rounded border border-limestone dark:border-charcoal-border font-mono text-xs text-ink dark:text-parchment hover:bg-linen dark:hover:bg-soot"
                      >
                        −
                      </button>
                      <span className="font-mono tabular-nums text-xs font-semibold text-ink dark:text-parchment">
                        {item.format(item.current)}
                      </span>
                      <button
                        type="button"
                        onClick={() => step(1)}
                        aria-label={`Increase ${item.label}`}
                        className="h-6 w-6 rounded border border-limestone dark:border-charcoal-border font-mono text-xs text-ink dark:text-parchment hover:bg-linen dark:hover:bg-soot"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted dark:text-ash">
              <span>
                Auto from Lv.{casterLevel} {ABILITY_META[sheet.spellcastingAbility].short}
              </span>
              <div className="flex items-center gap-2.5 shrink-0">
                {hasSpellOverride && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        overrides: {
                          ...prev.overrides,
                          spellAttack: null,
                          saveDC: null,
                          spellMod: null,
                        },
                      }))
                    }
                    className="font-medium text-sienna dark:text-brass hover:underline"
                  >
                    Reset Auto
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenSheet}
                  className="font-medium text-lapis dark:text-lapis-dark hover:underline"
                >
                  Edit on Sheet
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Spell Search */}
      <div className="relative">
        <Search className="w-4 h-4 text-ink-muted dark:text-ash absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search any spell (e.g. Synaptic Static)..."
          aria-label="Search any spell"
          className="w-full h-9 pl-9 pr-8 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-sm text-ink dark:text-parchment placeholder:text-ink-muted/70 dark:placeholder:text-ash/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        {searchResults.length > 0 && (
          <div className="absolute left-0 right-0 mt-1 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian shadow-lg z-20 divide-y divide-limestone/60 dark:divide-charcoal-border/60 overflow-hidden">
            {searchResults.map((spell) => (
              <button
                key={spell.id}
                type="button"
                onClick={() => handlePickSpell(spell)}
                className="w-full px-3 py-2 text-left hover:bg-linen dark:hover:bg-soot flex items-baseline justify-between gap-2 transition-colors"
              >
                <span className="text-sm font-medium text-ink dark:text-parchment truncate">
                  {spell.name}
                </span>
                <span className="text-xs font-mono text-ink-muted dark:text-ash shrink-0">
                  {SPELL_LEVELS[spell.levelIndex]?.shortLabel}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Selected Spell Roll Card */}
      {selectedSpell && parsedProfile && (
        <div className="rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian p-3.5 space-y-3">
          {/* Header */}
          <div className="flex items-start justify-between gap-2 border-b border-limestone/80 dark:border-charcoal-border/80 pb-2.5">
            <div className="min-w-0">
              <h3 className="font-serif text-lg font-semibold text-ink dark:text-parchment leading-snug">
                {selectedSpell.name}
              </h3>
              <p className="text-xs text-ink-muted dark:text-ash mt-0.5 flex flex-wrap items-center gap-x-1.5">
                <span className="font-mono">
                  {SPELL_LEVELS[selectedSpell.levelIndex]?.shortLabel}
                </span>
                {parsedProfile.saveAbility && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-ink dark:text-parchment">
                      {parsedProfile.saveAbility} DC {stats.saveDC}
                    </span>
                    {parsedProfile.halfOnSave && <span>(half)</span>}
                  </>
                )}
                {selectedSpell.levelIndex === 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Lv.{casterLevel} (×{getCantripTierMultiplier(casterLevel)})
                    </span>
                  </>
                )}
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {showAiFeatures && parsedProfile.source !== "ai" && (
                <button
                  type="button"
                  onClick={() => void handleAnalyzeWithAi(false)}
                  disabled={aiLoading}
                  title="Analyze complex or missing spell rolls with AI"
                  className={`h-7 px-2 inline-flex items-center gap-1 rounded border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-60 ${
                    suggestAiFallback
                      ? "border-sienna/55 dark:border-brass/55 text-sienna dark:text-brass bg-linen/70 dark:bg-soot hover:border-sienna dark:hover:border-brass"
                      : "border-limestone dark:border-charcoal-border text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:bg-linen dark:hover:bg-soot"
                  }`}
                >
                  {aiLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>{aiLoading ? "Parsing..." : "AI Parse"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenSpell(selectedSpell)}
                title="Read full spell description"
                className="h-7 px-2 inline-flex items-center gap-1 rounded border border-limestone dark:border-charcoal-border text-xs text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:bg-linen dark:hover:bg-soot transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Read</span>
              </button>
              <button
                type="button"
                onClick={() => onSelectSpell(null)}
                aria-label="Clear selected spell"
                className="h-7 w-7 inline-flex items-center justify-center rounded text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:bg-linen dark:hover:bg-soot transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Quiet confirmation cue when routed directly from Cast & Roll */}
          {handoffSpentLevel !== null && (
            <div className="flex items-center gap-1.5 text-xs text-lapis dark:text-lapis-dark">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>
                {handoffSpentLevel === "cantrip"
                  ? "Cast as cantrip · ready to roll"
                  : `Cast at ${SPELL_LEVELS[handoffSpentLevel]?.shortLabel} level · slot spent`}
              </span>
            </div>
          )}

          {/* Slot Level & Expend Slot (for leveled spells) */}
          {selectedSpell.levelIndex > 0 && (
            <div className="flex items-center justify-between gap-2">
              <select
                aria-label="Cast spell at slot level"
                value={castLevel}
                onChange={(e) => {
                  setCastLevel(Number(e.target.value));
                  setHandoffSpentLevel(null);
                }}
                className="flex-1 h-8 px-2 rounded-md border border-limestone dark:border-charcoal-border bg-linen/60 dark:bg-soot text-xs font-mono tabular-nums text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
              >
                {SPELL_LEVELS.slice(selectedSpell.levelIndex).map((lvl) => {
                  const max = effectiveMax[lvl.key] ?? 0;
                  const used = Math.min(
                    max,
                    Math.max(0, slotState.used[lvl.key] ?? 0)
                  );
                  const rem = Math.max(0, max - used);
                  return (
                    <option key={lvl.key} value={lvl.index}>
                      {lvl.shortLabel}-level slot
                      {max > 0 ? ` (${rem}/${max} left)` : ""}
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                onClick={handleSpendSlot}
                disabled={
                  !slotInfoForCastLevel || slotInfoForCastLevel.remaining <= 0
                }
                className={`h-8 px-2.5 inline-flex items-center gap-1 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  slotSpentFeedback
                    ? "border-lapis bg-lapis text-white dark:border-lapis-dark dark:bg-lapis-dark dark:text-obsidian animate-cast-confirm"
                    : slotInfoForCastLevel && slotInfoForCastLevel.remaining > 0
                    ? "border-limestone dark:border-charcoal-border bg-linen/70 dark:bg-soot text-ink dark:text-parchment hover:border-lapis dark:hover:border-lapis-dark hover:text-lapis dark:hover:text-lapis-dark"
                    : "border-limestone/60 dark:border-charcoal-border/60 text-ink-muted/50 dark:text-ash/40 cursor-not-allowed"
                }`}
              >
                {slotSpentFeedback ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Used</span>
                  </>
                ) : (
                  <span>Use Slot</span>
                )}
              </button>
            </div>
          )}

          {/* Attack Row (with inline Adv / Normal / Dis) */}
          {parsedProfile.attackType && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRollAttack}
                  className="flex-1 h-9 px-3 inline-flex items-center justify-center gap-2 rounded-md bg-lapis text-white hover:bg-blue-800 dark:bg-lapis-dark dark:text-obsidian dark:hover:bg-blue-300 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <Dices className="w-4 h-4" />
                  <span>
                    Roll Attack ·{" "}
                    {advMode === "advantage"
                      ? "2d20kh1"
                      : advMode === "disadvantage"
                      ? "2d20kl1"
                      : "1d20"}
                    {stats.spellAttack >= 0
                      ? `+${stats.spellAttack}`
                      : stats.spellAttack}
                  </span>
                </button>

                <div
                  role="group"
                  aria-label="Attack roll mode"
                  className="inline-flex rounded-md border border-limestone dark:border-charcoal-border bg-linen/60 dark:bg-soot p-0.5 shrink-0"
                >
                  {(
                    [
                      { id: "advantage", label: "Adv" },
                      { id: "normal", label: "Std" },
                      { id: "disadvantage", label: "Dis" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeAdvMode(m.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                        advMode === m.id
                          ? "bg-paper dark:bg-obsidian text-ink dark:text-parchment shadow-xs"
                          : "text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Damage / Healing / Effect Roll Buttons */}
          {parsedProfile.rolls.length > 0 ? (
            <div className="space-y-2">
              {parsedProfile.rolls.map((action) => {
                const built = buildSpellRollFormula(action, {
                  baseSpellLevel: selectedSpell.levelIndex,
                  castLevel,
                  casterLevel,
                  spellMod: stats.spellMod,
                  isCrit,
                });
                const exceedsTray = built.totalDiceCount > 24;

                return (
                  <button
                    key={action.id}
                    type="button"
                    disabled={exceedsTray}
                    onClick={() =>
                      onRollFormula(
                        built.formula,
                        `${selectedSpell.name} · ${built.displayLabel}${
                          isCrit && action.canCrit ? " (Crit)" : ""
                        }`,
                        {
                          showHalf:
                            parsedProfile.halfOnSave &&
                            action.kind === "damage",
                        }
                      )
                    }
                    className={`w-full px-3 py-2.5 rounded-md border flex items-center justify-between gap-3 text-left transition-colors disabled:opacity-45 ${
                      action.kind === "damage"
                        ? "border-sienna/50 dark:border-brass/50 bg-linen/50 dark:bg-soot hover:border-sienna dark:hover:border-brass"
                        : "border-limestone dark:border-charcoal-border bg-linen/30 dark:bg-soot/60 hover:border-lapis dark:hover:border-lapis-dark"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-ink dark:text-parchment leading-tight">
                        {built.displayLabel}
                      </span>
                      {action.sublabel && (
                        <span className="block text-[11px] text-ink-muted dark:text-ash mt-0.5">
                          {action.sublabel}
                        </span>
                      )}
                    </span>

                    <span className="font-mono text-sm font-semibold tabular-nums text-sienna dark:text-brass whitespace-nowrap shrink-0">
                      {built.formula}
                    </span>
                  </button>
                );
              })}

              {parsedProfile.attackType &&
                parsedProfile.rolls.some((r) => r.canCrit) && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-ink-muted dark:text-ash cursor-pointer select-none pt-0.5">
                    <input
                      type="checkbox"
                      checked={isCrit}
                      onChange={(e) => setIsCrit(e.target.checked)}
                      className="rounded border-limestone dark:border-charcoal-border accent-sienna dark:accent-brass"
                    />
                    <span>Critical Hit (double damage dice)</span>
                  </label>
                )}
            </div>
          ) : parsedProfile.saveAbility ? (
            <div className="space-y-2.5">
              <p className="text-xs text-ink-muted dark:text-ash">
                Targets make a {parsedProfile.saveAbility} save (DC {stats.saveDC}
                ). No direct damage dice detected.
              </p>
              {showAiFeatures && parsedProfile.source !== "ai" && (
                <button
                  type="button"
                  onClick={() => void handleAnalyzeWithAi(false)}
                  disabled={aiLoading}
                  className="w-full h-9 px-3 inline-flex items-center justify-center gap-1.5 rounded-md border border-sienna/50 dark:border-brass/50 bg-linen/60 dark:bg-soot text-xs font-medium text-sienna dark:text-brass hover:border-sienna dark:hover:border-brass disabled:opacity-60 transition-colors"
                >
                  {aiLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {aiLoading
                      ? "Analyzing spell text..."
                      : "Analyze Spell Rolls with AI"}
                  </span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs text-ink-muted dark:text-ash">
                {parsedProfile.source === "ai"
                  ? "No dice rolls needed for this spell."
                  : "No direct attack or damage dice detected in this spell's text."}
              </p>
              {showAiFeatures && parsedProfile.source !== "ai" && (
                <button
                  type="button"
                  onClick={() => void handleAnalyzeWithAi(false)}
                  disabled={aiLoading}
                  className="w-full h-9 px-3 inline-flex items-center justify-center gap-1.5 rounded-md border border-limestone dark:border-charcoal-border bg-linen/60 dark:bg-soot text-xs font-medium text-ink dark:text-parchment hover:border-sienna hover:text-sienna dark:hover:border-brass dark:hover:text-brass disabled:opacity-60 transition-colors"
                >
                  {aiLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {aiLoading
                      ? "Analyzing spell text..."
                      : "Analyze Spell Rolls with AI"}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* AI Notes, Subtle Fallback Suggestion, or Error State */}
          {showAiFeatures && aiError && (
            <div className="pt-2 border-t border-limestone/70 dark:border-charcoal-border/70 flex items-start justify-between gap-2 text-xs text-sienna dark:text-brass">
              <span className="leading-snug">{aiError}</span>
              <button
                type="button"
                onClick={() => void handleAnalyzeWithAi(true)}
                className="font-medium underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {showAiFeatures && parsedProfile.source === "ai" ? (
            <div className="pt-2 border-t border-limestone/70 dark:border-charcoal-border/70 space-y-1.5">
              {parsedProfile.notes && (
                <p className="text-xs text-ink-muted dark:text-ash leading-relaxed">
                  {parsedProfile.notes}
                </p>
              )}
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted dark:text-ash">
                <span>AI-parsed rolls · cached locally</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleAnalyzeWithAi(true)}
                    disabled={aiLoading}
                    className="hover:text-ink dark:hover:text-parchment underline underline-offset-2 disabled:opacity-50"
                  >
                    {aiLoading ? "Analyzing..." : "Re-run"}
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={handleResetAiProfile}
                    disabled={aiLoading}
                    className="hover:text-sienna dark:hover:text-brass underline underline-offset-2 disabled:opacity-50"
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>
          ) : (
            showAiFeatures &&
            suggestAiFallback &&
            parsedProfile.rolls.length > 0 && (
              <div className="pt-2 border-t border-limestone/70 dark:border-charcoal-border/70 flex items-center justify-between gap-2 text-[11px] text-ink-muted dark:text-ash">
                <span>Complex spell wording detected</span>
                <button
                  type="button"
                  onClick={() => void handleAnalyzeWithAi(false)}
                  disabled={aiLoading}
                  className="font-medium text-sienna dark:text-brass hover:underline underline-offset-2 whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {aiLoading ? "Analyzing..." : "Refine with AI"}
                </button>
              </div>
            )
          )}
        </div>
      )}

      {/* Compact Spellbook Quick-Select List */}
      {spellbookPicks.length > 0 ? (
        <div className="space-y-3">
          {(() => {
            const rollableSpells = spellbookPicks.filter((p) => p.rollable);
            const utilitySpells = spellbookPicks.filter((p) => !p.rollable);

            const renderSpellButton = (spell: Spell, mutedStyle: boolean) => {
              const isActive =
                selectedSpell?.id === spell.id ||
                selectedSpell?.name.toLowerCase() === spell.name.toLowerCase();
              return (
                <button
                  key={spell.id}
                  type="button"
                  onClick={() => handlePickSpell(spell)}
                  className={`h-7 px-2.5 inline-flex items-center gap-1 rounded border text-xs font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? "border-lapis bg-lapis text-white dark:border-lapis-dark dark:bg-lapis-dark dark:text-obsidian"
                      : mutedStyle
                      ? "border-limestone/65 dark:border-charcoal-border/65 bg-paper/55 dark:bg-obsidian/55 text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:border-limestone dark:hover:border-charcoal-border"
                      : "border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-ink dark:text-parchment hover:border-lapis dark:hover:border-lapis-dark"
                  }`}
                >
                  <span>{spell.name}</span>
                </button>
              );
            };

            return (
              <>
                {rollableSpells.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-ink-muted dark:text-ash">
                      Your Spellbook · With dice or saves (
                      <span className="font-mono tabular-nums">
                        {rollableSpells.length}
                      </span>
                      )
                    </p>
                    <div className="max-h-44 overflow-y-auto flex flex-wrap gap-1.5 pr-1">
                      {rollableSpells.map(({ spell }) =>
                        renderSpellButton(spell, false)
                      )}
                    </div>
                  </div>
                )}

                {utilitySpells.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-ink-muted/80 dark:text-ash/75">
                      Utility · No dice detected (
                      <span className="font-mono tabular-nums">
                        {utilitySpells.length}
                      </span>
                      )
                    </p>
                    <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1.5 pr-1">
                      {utilitySpells.map(({ spell }) =>
                        renderSpellButton(spell, true)
                      )}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      ) : (
        !selectedSpell && (
          <p className="text-xs text-ink-muted dark:text-ash">
            No spells in your Spellbook yet — search any 5e spell above to roll
            it.
          </p>
        )
      )}
    </div>
  );
};
