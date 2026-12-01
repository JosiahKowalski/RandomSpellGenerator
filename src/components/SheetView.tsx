import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  Dices,
  Heart,
  Moon,
  Pencil,
  Plus,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  AbilityKey,
  CastingAbilityKey,
  DiceQuickRollHandoff,
  SavedRollCategory,
  SavedRollEntry,
  Spell,
  TableSheetState,
} from "../types/spell";
import {
  ABILITY_KEYS,
  ABILITY_META,
  applyAdvModeToFormula,
  CASTING_ABILITY_KEYS,
  formatSigned,
  getConcentrationDC,
  getDerivedSheetStats,
  MAX_SAVED_ROLLS,
  resolveFormulaTokens,
  SAVED_ROLL_CATEGORIES,
  STARTER_SAVED_ROLLS,
  validateRollFormula,
} from "../lib/sheetEngine";

type RollMode = "normal" | "advantage" | "disadvantage";

interface SheetViewProps {
  sheet: TableSheetState;
  casterLevel: number;
  concentrationSpell: string | null;
  concentrationSpellObj: Spell | null;
  onUpdateSheet: (updater: (prev: TableSheetState) => TableSheetState) => void;
  onChangeLevel: (nextLevel: number) => void;
  onQuickRoll: (handoff: Omit<DiceQuickRollHandoff, "id">) => void;
  onDropConcentration: () => void;
  onOpenSpell: (spell: Spell) => void;
  onLongRest: () => void;
}

const FORMULA_TOKEN_CHIPS = [
  "+STR",
  "+DEX",
  "+CON",
  "+INT",
  "+WIS",
  "+CHA",
  "+PB",
  "+SPELL",
];

function buildD20Formula(bonus: number, mode: RollMode): string {
  const prefix =
    mode === "advantage"
      ? "2d20kh1"
      : mode === "disadvantage"
      ? "2d20kl1"
      : "1d20";
  if (bonus === 0) return prefix;
  return `${prefix}${formatSigned(bonus)}`;
}

function modeSuffix(mode: RollMode): string {
  return mode === "advantage"
    ? " (Adv)"
    : mode === "disadvantage"
    ? " (Dis)"
    : "";
}

export const SheetView: React.FC<SheetViewProps> = ({
  sheet,
  casterLevel,
  concentrationSpell,
  concentrationSpellObj,
  onUpdateSheet,
  onChangeLevel,
  onQuickRoll,
  onDropConcentration,
  onOpenSpell,
  onLongRest,
}) => {
  const [rollMode, setRollMode] = useState<RollMode>("normal");
  const [isEditingStats, setIsEditingStats] = useState<boolean>(false);

  // Hit Points quick adjustment state
  const [hpDeltaInput, setHpDeltaInput] = useState<string>("");
  const [editingHpMeta, setEditingHpMeta] = useState<boolean>(false);
  const [maxHpDraft, setMaxHpDraft] = useState<string>(String(sheet.hp.max));
  const [tempHpDraft, setTempHpDraft] = useState<string>(String(sheet.hp.temp));

  // Local string drafts for optional numeric overrides (allows typing "-" smoothly)
  const [overrideDrafts, setOverrideDrafts] = useState<
    Record<keyof TableSheetState["overrides"], string>
  >({
    spellAttack:
      sheet.overrides.spellAttack === null
        ? ""
        : String(sheet.overrides.spellAttack),
    saveDC:
      sheet.overrides.saveDC === null ? "" : String(sheet.overrides.saveDC),
    spellMod:
      sheet.overrides.spellMod === null ? "" : String(sheet.overrides.spellMod),
    initiativeBonus:
      sheet.overrides.initiativeBonus === null
        ? ""
        : String(sheet.overrides.initiativeBonus),
  });

  // Concentration Check helper state
  const [concPromptDamage, setConcPromptDamage] = useState<number | null>(null);
  const [concDamageInput, setConcDamageInput] = useState<string>("10");
  const [concCheckOpen, setConcCheckOpen] = useState<boolean>(false);

  // Saved Custom Roll form state
  const [isRollFormOpen, setIsRollFormOpen] = useState<boolean>(false);
  const [editingRollId, setEditingRollId] = useState<string | null>(null);
  const [rollName, setRollName] = useState<string>("");
  const [rollCategory, setRollCategory] = useState<SavedRollCategory>("attack");
  const [rollFormula, setRollFormula] = useState<string>("1d20+DEX+PB");
  const [rollSecondaryLabel, setRollSecondaryLabel] = useState<string>("");
  const [rollSecondaryFormula, setRollSecondaryFormula] = useState<string>("");
  const [activeFormulaField, setActiveFormulaField] = useState<
    "primary" | "secondary"
  >("primary");
  const [rollFormError, setRollFormError] = useState<string | null>(null);

  const derived = useMemo(
    () => getDerivedSheetStats(sheet, casterLevel),
    [sheet, casterLevel]
  );

  // Keep HP draft inputs synced when HP changes externally (e.g. Long Rest or Cloud Sync)
  useEffect(() => {
    setMaxHpDraft(String(sheet.hp.max));
    setTempHpDraft(String(sheet.hp.temp));
  }, [sheet.hp.max, sheet.hp.temp]);

  // Keep override string drafts synced when overrides change externally (e.g. Cloud Sync or Clear Overrides)
  useEffect(() => {
    setOverrideDrafts({
      spellAttack:
        sheet.overrides.spellAttack === null
          ? ""
          : String(sheet.overrides.spellAttack),
      saveDC:
        sheet.overrides.saveDC === null ? "" : String(sheet.overrides.saveDC),
      spellMod:
        sheet.overrides.spellMod === null
          ? ""
          : String(sheet.overrides.spellMod),
      initiativeBonus:
        sheet.overrides.initiativeBonus === null
          ? ""
          : String(sheet.overrides.initiativeBonus),
    });
  }, [
    sheet.overrides.spellAttack,
    sheet.overrides.saveDC,
    sheet.overrides.spellMod,
    sheet.overrides.initiativeBonus,
  ]);

  // Clear concentration check prompt if concentration drops
  useEffect(() => {
    if (!concentrationSpell) {
      setConcPromptDamage(null);
      setConcCheckOpen(false);
    }
  }, [concentrationSpell]);

  const profSet = useMemo(
    () => new Set<AbilityKey>(sheet.saveProficiencies),
    [sheet.saveProficiencies]
  );

  const parsedDelta = useMemo(() => {
    const num = parseInt(hpDeltaInput.replace(/[^\d]/g, ""), 10);
    return Number.isFinite(num) && num > 0 ? Math.min(999, num) : 0;
  }, [hpDeltaInput]);

  const applyDamage = (amount: number) => {
    if (amount <= 0) return;
    onUpdateSheet((prev) => {
      const fromTemp = Math.min(prev.hp.temp, amount);
      const remaining = amount - fromTemp;
      const nextCurrent = Math.max(0, prev.hp.current - remaining);
      return {
        ...prev,
        hp: {
          ...prev.hp,
          temp: prev.hp.temp - fromTemp,
          current: nextCurrent,
        },
      };
    });
    setHpDeltaInput("");

    if (concentrationSpell) {
      setConcPromptDamage(amount);
      setConcDamageInput(String(amount));
      setConcCheckOpen(true);
    }
  };

  const applyHeal = (amount: number) => {
    if (amount <= 0) return;
    onUpdateSheet((prev) => {
      const nextCurrent = Math.min(prev.hp.max, prev.hp.current + amount);
      const recoveredFromZero = prev.hp.current === 0 && nextCurrent > 0;
      return {
        ...prev,
        hp: {
          ...prev.hp,
          current: nextCurrent,
        },
        deathSaves: recoveredFromZero
          ? { successes: 0, failures: 0 }
          : prev.deathSaves,
      };
    });
    setHpDeltaInput("");
  };

  const commitHpMeta = () => {
    const parsedMax = parseInt(maxHpDraft, 10);
    const parsedTemp = parseInt(tempHpDraft, 10);
    const cleanMax = Number.isFinite(parsedMax)
      ? Math.max(1, Math.min(999, parsedMax))
      : sheet.hp.max;
    const cleanTemp = Number.isFinite(parsedTemp)
      ? Math.max(0, Math.min(999, parsedTemp))
      : sheet.hp.temp;

    setMaxHpDraft(String(cleanMax));
    setTempHpDraft(String(cleanTemp));
    onUpdateSheet((prev) => ({
      ...prev,
      hp: {
        max: cleanMax,
        current: Math.min(cleanMax, prev.hp.current),
        temp: cleanTemp,
      },
    }));
  };

  const handleTriggerConcentrationCheck = () => {
    if (!concentrationSpell) return;
    const dmg = Math.max(0, parseInt(concDamageInput, 10) || 0);
    const dc = getConcentrationDC(dmg);
    const effectiveMode: RollMode =
      rollMode === "disadvantage"
        ? "disadvantage"
        : sheet.warCaster
        ? "advantage"
        : rollMode;
    const conSaveBonus = derived.saveBonuses.con;
    const formula = buildD20Formula(conSaveBonus, effectiveMode);

    onQuickRoll({
      label: `Concentration · ${concentrationSpell} (DC ${dc})${modeSuffix(
        effectiveMode
      )}`,
      formula,
      advMode: effectiveMode,
      check: {
        kind: "concentration",
        dc,
        spellName: concentrationSpell,
        damage: dmg,
      },
    });
    setConcPromptDamage(null);
    setConcCheckOpen(false);
  };

  const handleRollAbilityCheck = (key: AbilityKey) => {
    const mod = derived.abilityMods[key];
    const meta = ABILITY_META[key];
    onQuickRoll({
      label: `${meta.label} Check${modeSuffix(rollMode)}`,
      formula: buildD20Formula(mod, rollMode),
      advMode: rollMode,
    });
  };

  const handleRollSavingThrow = (key: AbilityKey) => {
    const bonus = derived.saveBonuses[key];
    const meta = ABILITY_META[key];
    onQuickRoll({
      label: `${meta.short} Save${modeSuffix(rollMode)}`,
      formula: buildD20Formula(bonus, rollMode),
      advMode: rollMode,
    });
  };

  const handleRollInitiative = () => {
    onQuickRoll({
      label: `Initiative${modeSuffix(rollMode)}`,
      formula: buildD20Formula(derived.initiativeBonus, rollMode),
      advMode: rollMode,
    });
  };

  const handleRollSpellAttack = () => {
    onQuickRoll({
      label: `Spell Attack${modeSuffix(rollMode)}`,
      formula: buildD20Formula(derived.spellAttack, rollMode),
      advMode: rollMode,
    });
  };

  const handleRollDeathSave = () => {
    onQuickRoll({
      label: "Death Saving Throw",
      formula: "1d20",
      advMode: "normal",
      check: { kind: "death-save" },
    });
  };

  const handleAdjustAbility = (key: AbilityKey, delta: number) => {
    onUpdateSheet((prev) => ({
      ...prev,
      abilities: {
        ...prev.abilities,
        [key]: Math.max(1, Math.min(30, prev.abilities[key] + delta)),
      },
    }));
  };

  const handleToggleSaveProf = (key: AbilityKey) => {
    onUpdateSheet((prev) => {
      const exists = prev.saveProficiencies.includes(key);
      return {
        ...prev,
        saveProficiencies: exists
          ? prev.saveProficiencies.filter((k) => k !== key)
          : [...prev.saveProficiencies, key],
      };
    });
  };

  const OVERRIDE_LIMITS: Record<
    keyof TableSheetState["overrides"],
    [number, number]
  > = {
    spellAttack: [-10, 30],
    saveDC: [1, 40],
    spellMod: [-10, 20],
    initiativeBonus: [-15, 25],
  };

  const handleOverrideChange = (
    field: keyof TableSheetState["overrides"],
    rawValue: string
  ) => {
    const filtered = rawValue.replace(/[^0-9+-]/g, "");
    setOverrideDrafts((prev) => ({ ...prev, [field]: filtered }));

    const trimmed = filtered.trim();
    if (trimmed === "") {
      onUpdateSheet((prev) => ({
        ...prev,
        overrides: { ...prev.overrides, [field]: null },
      }));
      return;
    }
    if (trimmed === "-" || trimmed === "+") return;
    if (!/^[+-]?\d+$/.test(trimmed)) return;
    const parsed = parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return;
    const [min, max] = OVERRIDE_LIMITS[field];
    const clamped = Math.max(min, Math.min(max, parsed));
    onUpdateSheet((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [field]: clamped,
      },
    }));
  };

  const handleOverrideBlur = (field: keyof TableSheetState["overrides"]) => {
    const current = sheet.overrides[field];
    setOverrideDrafts((prev) => ({
      ...prev,
      [field]: current === null ? "" : String(current),
    }));
  };

  const handleResetOverrides = () => {
    onUpdateSheet((prev) => ({
      ...prev,
      overrides: {
        spellAttack: null,
        saveDC: null,
        spellMod: null,
        initiativeBonus: null,
      },
    }));
  };

  // Saved Custom Roll handlers
  const openNewRollForm = () => {
    setEditingRollId(null);
    setRollName("");
    setRollCategory("attack");
    setRollFormula("1d20+DEX+PB");
    setRollSecondaryLabel("");
    setRollSecondaryFormula("");
    setRollFormError(null);
    setActiveFormulaField("primary");
    setIsRollFormOpen(true);
  };

  const openEditRollForm = (entry: SavedRollEntry) => {
    setEditingRollId(entry.id);
    setRollName(entry.name);
    setRollCategory(entry.category);
    setRollFormula(entry.formula);
    setRollSecondaryLabel(entry.secondaryLabel);
    setRollSecondaryFormula(entry.secondaryFormula);
    setRollFormError(null);
    setActiveFormulaField("primary");
    setIsRollFormOpen(true);
  };

  const handleInsertToken = (token: string) => {
    setRollFormError(null);
    if (activeFormulaField === "secondary") {
      setRollSecondaryFormula((prev) => `${prev.trim()}${token}`);
    } else {
      setRollFormula((prev) => `${prev.trim()}${token}`);
    }
  };

  const handleSaveCustomRoll = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = rollName.trim().slice(0, 60);
    if (!cleanName) {
      setRollFormError("Give this roll a short name (e.g. Dagger or Healing Potion).");
      return;
    }

    const primaryCheck = validateRollFormula(rollFormula, sheet, casterLevel);
    if (!primaryCheck.valid) {
      setRollFormError(primaryCheck.error ?? "Invalid roll formula.");
      return;
    }

    const cleanSecondaryFormula = rollSecondaryFormula.trim().slice(0, 60);
    if (cleanSecondaryFormula) {
      const secCheck = validateRollFormula(
        cleanSecondaryFormula,
        sheet,
        casterLevel
      );
      if (!secCheck.valid) {
        setRollFormError(
          `Secondary roll: ${secCheck.error ?? "Invalid formula."}`
        );
        return;
      }
    }

    const cleanSecondaryLabel = cleanSecondaryFormula
      ? rollSecondaryLabel.trim().slice(0, 40) || "Damage"
      : "";

    onUpdateSheet((prev) => {
      if (editingRollId) {
        return {
          ...prev,
          savedRolls: prev.savedRolls.map((r) =>
            r.id === editingRollId
              ? {
                  ...r,
                  name: cleanName,
                  category: rollCategory,
                  formula: rollFormula.trim().slice(0, 60),
                  secondaryLabel: cleanSecondaryLabel,
                  secondaryFormula: cleanSecondaryFormula,
                }
              : r
          ),
        };
      }
      if (prev.savedRolls.length >= MAX_SAVED_ROLLS) return prev;
      const newEntry: SavedRollEntry = {
        id: `roll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        category: rollCategory,
        formula: rollFormula.trim().slice(0, 60),
        secondaryLabel: cleanSecondaryLabel,
        secondaryFormula: cleanSecondaryFormula,
      };
      return {
        ...prev,
        savedRolls: [...prev.savedRolls, newEntry],
      };
    });

    setIsRollFormOpen(false);
    setEditingRollId(null);
    setRollFormError(null);
  };

  const handleDeleteSavedRoll = (id: string) => {
    onUpdateSheet((prev) => ({
      ...prev,
      savedRolls: prev.savedRolls.filter((r) => r.id !== id),
    }));
    if (editingRollId === id) {
      setIsRollFormOpen(false);
      setEditingRollId(null);
    }
  };

  const handleAddStarterRoll = (template: Omit<SavedRollEntry, "id">) => {
    onUpdateSheet((prev) => {
      if (prev.savedRolls.length >= MAX_SAVED_ROLLS) return prev;
      const exists = prev.savedRolls.some(
        (r) => r.name.toLowerCase() === template.name.toLowerCase()
      );
      if (exists) return prev;
      return {
        ...prev,
        savedRolls: [
          ...prev.savedRolls,
          {
            ...template,
            id: `roll-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          },
        ],
      };
    });
  };

  const handleRunSavedRoll = (
    entry: SavedRollEntry,
    which: "primary" | "secondary"
  ) => {
    const raw = which === "secondary" ? entry.secondaryFormula : entry.formula;
    const resolved = resolveFormulaTokens(raw, sheet, casterLevel);
    const withMode =
      which === "primary"
        ? applyAdvModeToFormula(resolved, rollMode)
        : resolved;
    const suffix =
      which === "primary" && withMode !== resolved ? modeSuffix(rollMode) : "";
    const label =
      which === "secondary"
        ? `${entry.name} · ${entry.secondaryLabel || "Damage"}`
        : `${entry.name}${suffix}`;

    onQuickRoll({
      label,
      formula: withMode,
      advMode: which === "primary" ? rollMode : "normal",
    });
  };

  const primaryPreview = useMemo(() => {
    if (!rollFormula.trim()) return null;
    return validateRollFormula(rollFormula, sheet, casterLevel);
  }, [rollFormula, sheet, casterLevel]);

  const secondaryPreview = useMemo(() => {
    if (!rollSecondaryFormula.trim()) return null;
    return validateRollFormula(rollSecondaryFormula, sheet, casterLevel);
  }, [rollSecondaryFormula, sheet, casterLevel]);

  const hpPercent = Math.max(
    0,
    Math.min(100, Math.round((sheet.hp.current / Math.max(1, sheet.hp.max)) * 100))
  );
  const hpBarTone =
    sheet.hp.current === 0
      ? "bg-sienna dark:bg-brass"
      : hpPercent <= 25
      ? "bg-sienna dark:bg-orange-400"
      : hpPercent <= 50
      ? "bg-amber-600 dark:bg-amber-400"
      : "bg-lapis dark:bg-lapis-dark";

  const concDcPreview = getConcentrationDC(
    Math.max(0, parseInt(concDamageInput, 10) || 0)
  );
  const isAtZeroHp = sheet.hp.current === 0;
  const hasDeathSaveMarks =
    sheet.deathSaves.successes > 0 || sheet.deathSaves.failures > 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
      {/* LEFT COLUMN (7 cols): Combat Bar, Abilities & Saves, Saved Rolls */}
      <div className="lg:col-span-7 space-y-7">
        {/* Header & Roll Mode Bar */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-limestone dark:border-charcoal-border">
          <div className="min-w-0">
            <p className="text-xs font-mono tabular-nums text-ink-muted dark:text-ash">
              Lv. {casterLevel} · PB {formatSigned(derived.proficiencyBonus)} ·{" "}
              {ABILITY_META[sheet.spellcastingAbility].short} Caster
              {sheet.warCaster ? " · War Caster" : ""}
            </p>
            <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-ink dark:text-parchment mt-1 truncate">
              {sheet.name || "Character Sheet"}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="Roll mode for sheet checks and attacks"
              className="inline-flex items-center rounded-md border border-limestone dark:border-charcoal-border bg-linen dark:bg-soot p-0.5"
            >
              {(
                [
                  { id: "advantage", label: "Adv" },
                  { id: "normal", label: "Normal" },
                  { id: "disadvantage", label: "Dis" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setRollMode(m.id)}
                  className={`h-8 px-2.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    rollMode === m.id
                      ? "bg-lapis text-white dark:bg-lapis-dark dark:text-obsidian shadow-xs"
                      : "text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setIsEditingStats((prev) => !prev)}
              className={`h-9 px-3 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
                isEditingStats
                  ? "bg-lapis text-white border-lapis dark:bg-lapis-dark dark:text-obsidian dark:border-lapis-dark"
                  : "border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>{isEditingStats ? "Done" : "Edit Stats"}</span>
            </button>
          </div>
        </section>

        {/* Combat & Spellcasting Strip */}
        <section
          aria-label="Combat and spellcasting numbers"
          className="rounded-lg border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian overflow-hidden"
        >
          <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-limestone dark:divide-charcoal-border">
            {/* AC */}
            <div className="px-3.5 py-3 flex flex-col justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash flex items-center gap-1">
                <Shield className="w-3 h-3" />
                <span>AC</span>
              </span>
              {isEditingStats ? (
                <div className="flex items-center gap-1.5 mt-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        armorClass: Math.max(1, prev.armorClass - 1),
                      }))
                    }
                    aria-label="Decrease Armor Class"
                    className="h-7 w-7 rounded border border-limestone dark:border-charcoal-border font-mono text-xs hover:bg-linen dark:hover:bg-soot"
                  >
                    −
                  </button>
                  <span className="font-mono tabular-nums text-lg font-semibold text-ink dark:text-parchment min-w-[2ch] text-center">
                    {sheet.armorClass}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        armorClass: Math.min(40, prev.armorClass + 1),
                      }))
                    }
                    aria-label="Increase Armor Class"
                    className="h-7 w-7 rounded border border-limestone dark:border-charcoal-border font-mono text-xs hover:bg-linen dark:hover:bg-soot"
                  >
                    +
                  </button>
                </div>
              ) : (
                <span className="font-serif text-2xl font-semibold tabular-nums text-ink dark:text-parchment mt-1">
                  {sheet.armorClass}
                </span>
              )}
            </div>

            {/* Initiative (Click to Roll) */}
            <button
              type="button"
              onClick={handleRollInitiative}
              title={`Roll Initiative (${buildD20Formula(
                derived.initiativeBonus,
                rollMode
              )})`}
              className="group px-3.5 py-3 text-left hover:bg-linen/70 dark:hover:bg-soot/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark"
            >
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash flex items-center justify-between gap-1">
                <span>
                  Initiative
                  {sheet.overrides.initiativeBonus !== null && (
                    <span className="text-sienna dark:text-brass ml-0.5">*</span>
                  )}
                </span>
                <Dices className="w-3.5 h-3.5 text-lapis dark:text-lapis-dark opacity-60 group-hover:opacity-100 transition-opacity" />
              </span>
              <span className="block font-serif text-2xl font-semibold tabular-nums text-lapis dark:text-lapis-dark mt-1">
                {formatSigned(derived.initiativeBonus)}
              </span>
            </button>

            {/* Spell Attack (Click to Roll) */}
            <button
              type="button"
              onClick={handleRollSpellAttack}
              title={`Roll Spell Attack (${buildD20Formula(
                derived.spellAttack,
                rollMode
              )})`}
              className="group px-3.5 py-3 text-left hover:bg-linen/70 dark:hover:bg-soot/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark"
            >
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash flex items-center justify-between gap-1">
                <span>
                  Spell Atk
                  {sheet.overrides.spellAttack !== null && (
                    <span className="text-sienna dark:text-brass ml-0.5">*</span>
                  )}
                </span>
                <Dices className="w-3.5 h-3.5 text-lapis dark:text-lapis-dark opacity-60 group-hover:opacity-100 transition-opacity" />
              </span>
              <span className="block font-serif text-2xl font-semibold tabular-nums text-lapis dark:text-lapis-dark mt-1">
                {formatSigned(derived.spellAttack)}
              </span>
            </button>

            {/* Save DC */}
            <div className="px-3.5 py-3">
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash block">
                Save DC
                {sheet.overrides.saveDC !== null && (
                  <span className="text-sienna dark:text-brass ml-0.5">*</span>
                )}
              </span>
              <span className="block font-serif text-2xl font-semibold tabular-nums text-ink dark:text-parchment mt-1">
                {derived.saveDC}
              </span>
            </div>

            {/* Spell Mod */}
            <div className="px-3.5 py-3 col-span-2 sm:col-span-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash block">
                Spell Mod
                {sheet.overrides.spellMod !== null && (
                  <span className="text-sienna dark:text-brass ml-0.5">*</span>
                )}
              </span>
              <span className="block font-serif text-2xl font-semibold tabular-nums text-ink dark:text-parchment mt-1">
                {formatSigned(derived.spellMod)}
              </span>
            </div>
          </div>

          {/* Inline Edit Stats & Overrides Drawer */}
          {isEditingStats && (
            <div className="p-4 border-t border-limestone dark:border-charcoal-border bg-linen/50 dark:bg-soot/80 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5 space-y-1">
                  <label
                    htmlFor="sheet-char-name"
                    className="block text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash"
                  >
                    Character Name
                  </label>
                  <input
                    id="sheet-char-name"
                    type="text"
                    maxLength={60}
                    value={sheet.name}
                    onChange={(e) =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        name: e.target.value,
                      }))
                    }
                    placeholder="Optional label (e.g. Lyra)"
                    className="w-full h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-sm text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  />
                </div>

                <div className="sm:col-span-3 space-y-1">
                  <label
                    htmlFor="sheet-char-level"
                    className="block text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash"
                  >
                    Level
                  </label>
                  <select
                    id="sheet-char-level"
                    value={casterLevel}
                    onChange={(e) => onChangeLevel(Number(e.target.value))}
                    className="w-full h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-sm font-mono tabular-nums text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  >
                    {Array.from({ length: 20 }, (_, i) => i + 1).map((lvl) => (
                      <option key={lvl} value={lvl}>
                        Lv. {lvl} (PB +{Math.floor((lvl - 1) / 4) + 2})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4 space-y-1">
                  <span className="block text-[11px] font-medium uppercase tracking-wider text-ink-muted dark:text-ash">
                    Casting Ability
                  </span>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian">
                    {CASTING_ABILITY_KEYS.map((key: CastingAbilityKey) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() =>
                          onUpdateSheet((prev) => ({
                            ...prev,
                            spellcastingAbility: key,
                          }))
                        }
                        className={`h-8 rounded text-xs font-mono font-semibold transition-colors ${
                          sheet.spellcastingAbility === key
                            ? "bg-lapis text-white dark:bg-lapis-dark dark:text-obsidian"
                            : "text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                        }`}
                      >
                        {ABILITY_META[key].short}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-limestone/70 dark:border-charcoal-border/70">
                <label className="inline-flex items-center gap-2 text-xs text-ink dark:text-parchment cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sheet.warCaster}
                    onChange={(e) =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        warCaster: e.target.checked,
                      }))
                    }
                    className="rounded border-limestone dark:border-charcoal-border accent-lapis dark:accent-lapis-dark"
                  />
                  <span>
                    <strong>War Caster</strong> · Advantage on Concentration
                    saves
                  </span>
                </label>

                {derived.hasAnyOverride && (
                  <button
                    type="button"
                    onClick={handleResetOverrides}
                    className="inline-flex items-center gap-1 text-xs font-medium text-sienna dark:text-brass hover:underline"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Clear Overrides</span>
                  </button>
                )}
              </div>

              {/* Optional Manual Overrides */}
              <div className="space-y-1.5">
                <p className="text-[11px] text-ink-muted dark:text-ash">
                  Optional overrides (leave blank to auto-calculate from level
                  and casting ability):
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      {
                        field: "spellAttack",
                        label: "Spell Atk",
                        placeholder: `Auto ${formatSigned(
                          derived.autoSpellAttack
                        )}`,
                      },
                      {
                        field: "saveDC",
                        label: "Save DC",
                        placeholder: `Auto ${derived.autoSaveDC}`,
                      },
                      {
                        field: "spellMod",
                        label: "Spell Mod",
                        placeholder: `Auto ${formatSigned(
                          derived.autoSpellMod
                        )}`,
                      },
                      {
                        field: "initiativeBonus",
                        label: "Extra Init",
                        placeholder: "+0 (+DEX)",
                      },
                    ] as const
                  ).map((item) => (
                    <div key={item.field} className="space-y-1">
                      <label
                        htmlFor={`override-${item.field}`}
                        className="block text-[11px] font-medium text-ink-muted dark:text-ash"
                      >
                        {item.label}
                      </label>
                      <input
                        id={`override-${item.field}`}
                        type="text"
                        inputMode="numeric"
                        value={overrideDrafts[item.field]}
                        onChange={(e) =>
                          handleOverrideChange(item.field, e.target.value)
                        }
                        onBlur={() => handleOverrideBlur(item.field)}
                        placeholder={item.placeholder}
                        className="w-full h-8 px-2 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-mono tabular-nums text-ink dark:text-parchment placeholder:text-ink-muted/65 dark:placeholder:text-ash/55 focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Ability Checks & Saving Throws Grid */}
        <section aria-label="Ability checks and saving throws" className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-serif text-xl font-semibold text-ink dark:text-parchment">
              Abilities &amp; Saves
            </h2>
            <span className="text-xs text-ink-muted dark:text-ash">
              {isEditingStats
                ? "Adjust scores and toggle save proficiency"
                : "Click modifier or save to roll"}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {ABILITY_KEYS.map((key) => {
              const meta = ABILITY_META[key];
              const score = sheet.abilities[key];
              const mod = derived.abilityMods[key];
              const saveBonus = derived.saveBonuses[key];
              const isProf = profSet.has(key);
              const isCastingStat = sheet.spellcastingAbility === key;

              return (
                <div
                  key={key}
                  className="rounded-lg border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian overflow-hidden flex flex-col"
                >
                  {/* Top Header: Ability label + Score (or stepper in Edit mode) */}
                  <div className="px-3 py-2 border-b border-limestone/70 dark:border-charcoal-border/70 flex items-center justify-between gap-2 bg-linen/45 dark:bg-soot/60">
                    <span className="font-mono text-xs font-semibold tracking-wider text-ink dark:text-parchment">
                      {meta.short}
                      {isCastingStat && (
                        <span
                          title="Spellcasting ability"
                          className="ml-1 text-lapis dark:text-lapis-dark"
                        >
                          ·
                        </span>
                      )}
                    </span>

                    {isEditingStats ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleAdjustAbility(key, -1)}
                          disabled={score <= 1}
                          aria-label={`Decrease ${meta.label} score`}
                          className="h-6 w-6 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-mono hover:bg-linen dark:hover:bg-soot disabled:opacity-35"
                        >
                          −
                        </button>
                        <span className="w-6 text-center font-mono tabular-nums text-xs font-semibold text-ink dark:text-parchment">
                          {score}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAdjustAbility(key, 1)}
                          disabled={score >= 30}
                          aria-label={`Increase ${meta.label} score`}
                          className="h-6 w-6 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-mono hover:bg-linen dark:hover:bg-soot disabled:opacity-35"
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <span className="font-mono tabular-nums text-xs text-ink-muted dark:text-ash">
                        {score}
                      </span>
                    )}
                  </div>

                  {/* Click-to-Roll Ability Check */}
                  <button
                    type="button"
                    onClick={() => handleRollAbilityCheck(key)}
                    title={`Roll ${meta.label} Check (${buildD20Formula(
                      mod,
                      rollMode
                    )})`}
                    className="group px-3 py-3 text-left flex items-baseline justify-between gap-2 hover:bg-linen/60 dark:hover:bg-soot/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark"
                  >
                    <span className="font-serif text-2xl font-semibold tabular-nums text-ink dark:text-parchment group-hover:text-lapis dark:group-hover:text-lapis-dark transition-colors">
                      {formatSigned(mod)}
                    </span>
                    <span className="text-[11px] text-ink-muted dark:text-ash group-hover:text-lapis dark:group-hover:text-lapis-dark transition-colors">
                      Check
                    </span>
                  </button>

                  {/* Click-to-Roll Save (or Toggle Proficiency in Edit Mode) */}
                  <button
                    type="button"
                    onClick={() =>
                      isEditingStats
                        ? handleToggleSaveProf(key)
                        : handleRollSavingThrow(key)
                    }
                    title={
                      isEditingStats
                        ? `Toggle ${meta.short} saving throw proficiency`
                        : `Roll ${meta.short} Save (${buildD20Formula(
                            saveBonus,
                            rollMode
                          )})`
                    }
                    className={`px-3 py-2 border-t border-limestone/70 dark:border-charcoal-border/70 flex items-center justify-between gap-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark ${
                      isEditingStats
                        ? isProf
                          ? "bg-lapis/10 dark:bg-lapis-dark/15 text-lapis dark:text-lapis-dark"
                          : "text-ink-muted dark:text-ash hover:bg-linen/60 dark:hover:bg-soot"
                        : "hover:bg-linen/70 dark:hover:bg-soot/80 text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={`h-2.5 w-2.5 rounded-[2px] border transition-colors ${
                          isProf
                            ? "bg-lapis border-lapis dark:bg-lapis-dark dark:border-lapis-dark"
                            : "border-ink-muted/50 dark:border-ash/50"
                        }`}
                      />
                      <span>{isEditingStats ? "Prof. Save" : "Save"}</span>
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        isProf
                          ? "text-lapis dark:text-lapis-dark"
                          : "text-ink dark:text-parchment"
                      }`}
                    >
                      {formatSigned(saveBonus)}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Saved Custom Rolls Section */}
        <section aria-label="Saved custom rolls" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h2 className="font-serif text-xl font-semibold text-ink dark:text-parchment">
                Saved Rolls
              </h2>
              <span className="text-xs font-mono tabular-nums text-ink-muted dark:text-ash">
                {sheet.savedRolls.length}/{MAX_SAVED_ROLLS}
              </span>
            </div>

            {!isRollFormOpen && sheet.savedRolls.length < MAX_SAVED_ROLLS && (
              <button
                type="button"
                onClick={openNewRollForm}
                className="h-8 px-3 inline-flex items-center gap-1.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-medium text-ink dark:text-parchment hover:border-lapis hover:text-lapis dark:hover:border-lapis-dark dark:hover:text-lapis-dark transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Roll</span>
              </button>
            )}
          </div>

          {/* Add / Edit Saved Roll Inline Form */}
          {isRollFormOpen && (
            <form
              onSubmit={handleSaveCustomRoll}
              className="rounded-lg border border-limestone dark:border-charcoal-border bg-linen/60 dark:bg-soot p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink dark:text-parchment">
                  {editingRollId ? "Edit Saved Roll" : "New Saved Roll"}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setIsRollFormOpen(false);
                    setEditingRollId(null);
                    setRollFormError(null);
                  }}
                  aria-label="Close roll editor"
                  className="p-1 text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <div className="sm:col-span-7 space-y-1">
                  <label
                    htmlFor="saved-roll-name"
                    className="block text-[11px] font-medium text-ink-muted dark:text-ash"
                  >
                    Name
                  </label>
                  <input
                    id="saved-roll-name"
                    type="text"
                    maxLength={60}
                    value={rollName}
                    onChange={(e) => {
                      setRollName(e.target.value);
                      if (rollFormError) setRollFormError(null);
                    }}
                    placeholder="e.g. Dagger, Healing Potion, Perception"
                    className="w-full h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-sm text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  />
                </div>

                <div className="sm:col-span-5 space-y-1">
                  <label
                    htmlFor="saved-roll-category"
                    className="block text-[11px] font-medium text-ink-muted dark:text-ash"
                  >
                    Category
                  </label>
                  <select
                    id="saved-roll-category"
                    value={rollCategory}
                    onChange={(e) =>
                      setRollCategory(e.target.value as SavedRollCategory)
                    }
                    className="w-full h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-sm text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  >
                    {SAVED_ROLL_CATEGORIES.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <div className="sm:col-span-6 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="saved-roll-formula"
                      className="text-[11px] font-medium text-ink-muted dark:text-ash"
                    >
                      Formula
                    </label>
                    {primaryPreview?.valid && (
                      <span className="text-[11px] font-mono text-lapis dark:text-lapis-dark">
                        → {primaryPreview.resolved}
                      </span>
                    )}
                  </div>
                  <input
                    id="saved-roll-formula"
                    type="text"
                    maxLength={60}
                    value={rollFormula}
                    onFocus={() => setActiveFormulaField("primary")}
                    onChange={(e) => {
                      setRollFormula(e.target.value);
                      if (rollFormError) setRollFormError(null);
                    }}
                    placeholder="e.g. 1d20+DEX+PB or 2d4+2"
                    className="w-full h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-mono text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  />
                </div>

                <div className="sm:col-span-6 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <label
                      htmlFor="saved-roll-secondary"
                      className="text-[11px] font-medium text-ink-muted dark:text-ash"
                    >
                      Paired Roll (optional, e.g. Damage)
                    </label>
                    {secondaryPreview?.valid && (
                      <span className="text-[11px] font-mono text-sienna dark:text-brass">
                        → {secondaryPreview.resolved}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      maxLength={40}
                      value={rollSecondaryLabel}
                      onChange={(e) => setRollSecondaryLabel(e.target.value)}
                      placeholder="Damage"
                      aria-label="Paired roll label"
                      className="w-24 h-9 px-2 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                    />
                    <input
                      id="saved-roll-secondary"
                      type="text"
                      maxLength={60}
                      value={rollSecondaryFormula}
                      onFocus={() => setActiveFormulaField("secondary")}
                      onChange={(e) => {
                        setRollSecondaryFormula(e.target.value);
                        if (rollFormError) setRollFormError(null);
                      }}
                      placeholder="1d4+DEX"
                      className="flex-1 min-w-0 h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-mono text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                    />
                  </div>
                </div>
              </div>

              {/* Dynamic Stat Token Helper Buttons */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-ink-muted dark:text-ash mr-1">
                  Insert stat:
                </span>
                {FORMULA_TOKEN_CHIPS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => handleInsertToken(tok)}
                    className="h-6 px-2 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-[11px] font-mono text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:border-lapis dark:hover:border-lapis-dark transition-colors"
                  >
                    {tok}
                  </button>
                ))}
              </div>

              {rollFormError && (
                <p className="text-xs text-sienna dark:text-brass">
                  {rollFormError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsRollFormOpen(false);
                    setEditingRollId(null);
                    setRollFormError(null);
                  }}
                  className="h-8 px-3 rounded-md border border-limestone dark:border-charcoal-border text-xs font-medium text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-md bg-lapis text-white hover:bg-blue-800 dark:bg-lapis-dark dark:text-obsidian dark:hover:bg-blue-300 text-xs font-medium transition-colors"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{editingRollId ? "Save Changes" : "Save Roll"}</span>
                </button>
              </div>
            </form>
          )}

          {/* Saved Rolls List or Starter Empty State */}
          {sheet.savedRolls.length === 0 ? (
            <div className="rounded-lg border border-dashed border-limestone dark:border-charcoal-border p-5 space-y-3">
              <p className="text-sm text-ink-muted dark:text-ash leading-relaxed">
                Save your weapons, healing potions, or frequent checks for
                one-click rolling here and inside the Dice tray.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-ink-muted dark:text-ash mr-1">
                  Quick add:
                </span>
                {STARTER_SAVED_ROLLS.map((tpl) => (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => handleAddStarterRoll(tpl)}
                    className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-medium text-ink dark:text-parchment hover:border-lapis hover:text-lapis dark:hover:border-lapis-dark dark:hover:text-lapis-dark transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{tpl.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian divide-y divide-limestone/80 dark:divide-charcoal-border/80">
              {sheet.savedRolls.map((entry) => {
                const resolvedPrimary = resolveFormulaTokens(
                  entry.formula,
                  sheet,
                  casterLevel
                );
                const resolvedSecondary = entry.secondaryFormula
                  ? resolveFormulaTokens(
                      entry.secondaryFormula,
                      sheet,
                      casterLevel
                    )
                  : "";
                const categoryLabel =
                  SAVED_ROLL_CATEGORIES.find((c) => c.id === entry.category)
                    ?.label ?? "Roll";

                return (
                  <div
                    key={entry.id}
                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-ink dark:text-parchment truncate">
                        {entry.name}
                      </p>
                      <p className="text-xs text-ink-muted dark:text-ash font-mono truncate">
                        {categoryLabel} · {entry.formula}
                        {entry.secondaryFormula
                          ? ` / ${entry.secondaryFormula}`
                          : ""}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleRunSavedRoll(entry, "primary")}
                        title={`Roll ${entry.name} (${resolvedPrimary})`}
                        className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-limestone dark:border-charcoal-border bg-linen/70 dark:bg-soot text-xs font-mono font-semibold text-lapis dark:text-lapis-dark hover:border-lapis dark:hover:border-lapis-dark transition-colors whitespace-nowrap"
                      >
                        <Dices className="w-3.5 h-3.5" />
                        <span>{resolvedPrimary}</span>
                      </button>

                      {resolvedSecondary && (
                        <button
                          type="button"
                          onClick={() => handleRunSavedRoll(entry, "secondary")}
                          title={`Roll ${entry.name} ${
                            entry.secondaryLabel || "Damage"
                          } (${resolvedSecondary})`}
                          className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-sienna/45 dark:border-brass/45 bg-linen/50 dark:bg-soot text-xs font-mono font-semibold text-sienna dark:text-brass hover:border-sienna dark:hover:border-brass transition-colors whitespace-nowrap"
                        >
                          <span>
                            {entry.secondaryLabel || "Dmg"}{" "}
                            {resolvedSecondary}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openEditRollForm(entry)}
                        aria-label={`Edit ${entry.name}`}
                        title="Edit roll"
                        className="h-8 w-8 inline-flex items-center justify-center rounded text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment hover:bg-linen dark:hover:bg-soot transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteSavedRoll(entry.id)}
                        aria-label={`Delete ${entry.name}`}
                        title="Delete roll"
                        className="h-8 w-8 inline-flex items-center justify-center rounded text-ink-muted dark:text-ash hover:text-sienna dark:hover:text-brass hover:bg-linen dark:hover:bg-soot transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* RIGHT COLUMN (5 cols, sticky): Hit Points, Concentration Check, Death Saves */}
      <aside className="lg:col-span-5 lg:sticky lg:top-24 space-y-4">
        <section
          aria-label="Hit points, concentration, and death saves"
          className="rounded-lg border border-limestone dark:border-charcoal-border bg-linen/60 dark:bg-soot overflow-hidden"
        >
          {/* 1. Hit Points Header */}
          <div className="px-4 py-3 border-b border-limestone dark:border-charcoal-border flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Heart className="w-4 h-4 text-sienna dark:text-brass shrink-0" />
              <h2 className="font-serif text-base font-semibold text-ink dark:text-parchment whitespace-nowrap">
                Hit Points
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-expanded={editingHpMeta}
                title={
                  editingHpMeta
                    ? "Save Max HP and Temp HP"
                    : "Edit Max HP and Temp HP"
                }
                onClick={() => {
                  if (editingHpMeta) {
                    commitHpMeta();
                    setEditingHpMeta(false);
                  } else {
                    setMaxHpDraft(String(sheet.hp.max));
                    setTempHpDraft(String(sheet.hp.temp));
                    setEditingHpMeta(true);
                  }
                }}
                className={`h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border text-xs font-medium shadow-xs cursor-pointer active:scale-[0.98] transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark ${
                  editingHpMeta
                    ? "bg-lapis text-white border-lapis dark:bg-lapis-dark dark:text-obsidian dark:border-lapis-dark"
                    : "border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-ink dark:text-parchment hover:border-lapis dark:hover:border-lapis-dark hover:text-lapis dark:hover:text-lapis-dark hover:bg-linen/50 dark:hover:bg-soot"
                }`}
              >
                {editingHpMeta ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Done</span>
                  </>
                ) : (
                  <>
                    <Pencil className="w-3 h-3 opacity-80" />
                    <span>Max / Temp</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onLongRest}
                title="Long Rest: restore HP, spell slots, sorcery points, clear Temp HP & death saves, and drop concentration"
                className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-medium text-ink dark:text-parchment shadow-xs cursor-pointer active:scale-[0.98] hover:border-lapis dark:hover:border-lapis-dark hover:text-lapis dark:hover:text-lapis-dark hover:bg-linen/50 dark:hover:bg-soot transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lapis dark:focus-visible:ring-lapis-dark"
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Long Rest</span>
              </button>
            </div>
          </div>

          {/* 2. HP Readout + Progress + Damage/Heal Controls */}
          <div className="p-4 space-y-3.5">
            <div className="flex items-baseline justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <span
                  className={`font-serif text-4xl font-semibold tabular-nums leading-none ${
                    isAtZeroHp
                      ? "text-sienna dark:text-brass"
                      : "text-ink dark:text-parchment"
                  }`}
                >
                  {sheet.hp.current}
                </span>
                <span className="font-mono tabular-nums text-base text-ink-muted dark:text-ash">
                  / {sheet.hp.max}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {sheet.hp.temp > 0 && (
                  <span className="font-mono tabular-nums text-xs font-semibold text-lapis dark:text-lapis-dark">
                    +{sheet.hp.temp} Temp
                  </span>
                )}
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => applyDamage(1)}
                    aria-label="Take 1 damage"
                    title="Take 1 damage"
                    className="h-7 w-7 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian font-mono text-xs text-ink dark:text-parchment hover:border-sienna hover:text-sienna dark:hover:border-brass dark:hover:text-brass transition-colors"
                  >
                    −1
                  </button>
                  <button
                    type="button"
                    onClick={() => applyHeal(1)}
                    disabled={sheet.hp.current >= sheet.hp.max}
                    aria-label="Heal 1 HP"
                    title="Heal 1 HP"
                    className="h-7 w-7 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian font-mono text-xs text-ink dark:text-parchment hover:border-lapis hover:text-lapis dark:hover:border-lapis-dark dark:hover:text-lapis-dark disabled:opacity-40 transition-colors"
                  >
                    +1
                  </button>
                </div>
              </div>
            </div>

            {/* Thin semantic HP bar */}
            <div
              className="h-1.5 w-full rounded-full bg-limestone/80 dark:bg-charcoal-border overflow-hidden"
              role="progressbar"
              aria-valuenow={sheet.hp.current}
              aria-valuemin={0}
              aria-valuemax={sheet.hp.max}
              aria-label={`Hit points: ${sheet.hp.current} of ${sheet.hp.max}`}
            >
              <div
                className={`h-full transition-all duration-200 ${hpBarTone}`}
                style={{ width: `${hpPercent}%` }}
              />
            </div>

            {/* Inline Max HP & Temp HP Editor */}
            {editingHpMeta && (
              <div className="p-3 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label
                    htmlFor="sheet-max-hp"
                    className="block text-[11px] font-medium text-ink-muted dark:text-ash"
                  >
                    Max HP
                  </label>
                  <input
                    id="sheet-max-hp"
                    type="number"
                    min={1}
                    max={999}
                    value={maxHpDraft}
                    onChange={(e) => setMaxHpDraft(e.target.value)}
                    onBlur={commitHpMeta}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitHpMeta();
                        setEditingHpMeta(false);
                      }
                    }}
                    className="w-full h-8 px-2 rounded border border-limestone dark:border-charcoal-border bg-linen/50 dark:bg-soot font-mono tabular-nums text-xs text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="sheet-temp-hp"
                    className="block text-[11px] font-medium text-ink-muted dark:text-ash"
                  >
                    Temp HP
                  </label>
                  <input
                    id="sheet-temp-hp"
                    type="number"
                    min={0}
                    max={999}
                    value={tempHpDraft}
                    onChange={(e) => setTempHpDraft(e.target.value)}
                    onBlur={commitHpMeta}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitHpMeta();
                        setEditingHpMeta(false);
                      }
                    }}
                    className="w-full h-8 px-2 rounded border border-limestone dark:border-charcoal-border bg-linen/50 dark:bg-soot font-mono tabular-nums text-xs text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                  />
                </div>
              </div>
            )}

            {/* Quick Damage / Heal Input Row */}
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={999}
                value={hpDeltaInput}
                onChange={(e) => setHpDeltaInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && parsedDelta > 0) {
                    e.preventDefault();
                    applyDamage(parsedDelta);
                  }
                }}
                placeholder="Amount"
                aria-label="Damage or heal amount"
                className="w-24 h-9 px-2.5 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian font-mono tabular-nums text-sm text-ink dark:text-parchment placeholder:text-ink-muted/65 dark:placeholder:text-ash/55 focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
              />
              <button
                type="button"
                disabled={parsedDelta <= 0}
                onClick={() => applyDamage(parsedDelta)}
                className="flex-1 h-9 px-3 rounded-md border border-sienna/55 dark:border-brass/55 bg-paper dark:bg-obsidian text-xs font-semibold text-sienna dark:text-brass hover:bg-sienna hover:text-white dark:hover:bg-brass dark:hover:text-obsidian disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                Damage
              </button>
              <button
                type="button"
                disabled={parsedDelta <= 0 || sheet.hp.current >= sheet.hp.max}
                onClick={() => applyHeal(parsedDelta)}
                className="flex-1 h-9 px-3 rounded-md border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian text-xs font-semibold text-ink dark:text-parchment hover:border-lapis hover:text-lapis dark:hover:border-lapis-dark dark:hover:text-lapis-dark disabled:opacity-40 transition-colors whitespace-nowrap"
              >
                Heal
              </button>
            </div>
          </div>

          {/* 3. Concentration & Auto-Prompted Check Helper */}
          <div
            className={`px-4 py-3 border-t border-limestone dark:border-charcoal-border space-y-2.5 ${
              concentrationSpell ? "bg-paper dark:bg-obsidian" : "bg-transparent"
            }`}
          >
            {concentrationSpell ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold text-sienna dark:text-brass">
                      Concentrating
                    </p>
                    {concentrationSpellObj ? (
                      <button
                        type="button"
                        onClick={() => onOpenSpell(concentrationSpellObj)}
                        className="font-serif text-base font-semibold text-ink dark:text-parchment hover:text-lapis dark:hover:text-lapis-dark hover:underline underline-offset-2 truncate text-left block max-w-full"
                      >
                        {concentrationSpell}
                      </button>
                    ) : (
                      <p className="font-serif text-base font-semibold text-ink dark:text-parchment truncate">
                        {concentrationSpell}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setConcCheckOpen((prev) => !prev);
                        if (!concPromptDamage) setConcDamageInput("10");
                      }}
                      className={`h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap ${
                        concCheckOpen
                          ? "border-lapis text-lapis bg-linen dark:border-lapis-dark dark:text-lapis-dark dark:bg-soot"
                          : "border-limestone dark:border-charcoal-border text-ink dark:text-parchment hover:border-lapis dark:hover:border-lapis-dark"
                      }`}
                    >
                      Check
                    </button>
                    <button
                      type="button"
                      onClick={onDropConcentration}
                      className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-sienna/40 dark:border-brass/40 text-xs font-medium text-sienna dark:text-brass hover:bg-linen dark:hover:bg-soot transition-colors whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Drop</span>
                    </button>
                  </div>
                </div>

                {concCheckOpen && (
                  <div className="rounded-md border border-sienna/40 dark:border-brass/40 bg-linen/65 dark:bg-soot p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-ink dark:text-parchment">
                        {concPromptDamage !== null
                          ? `Took ${concPromptDamage} damage`
                          : "Concentration Check"}
                      </span>
                      <span className="font-mono tabular-nums text-sienna dark:text-brass font-semibold">
                        DC {concDcPreview}
                        {sheet.warCaster ? " · War Caster" : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs text-ink-muted dark:text-ash shrink-0">
                        <span>Dmg</span>
                        <input
                          type="number"
                          min={0}
                          max={999}
                          value={concDamageInput}
                          onChange={(e) => setConcDamageInput(e.target.value)}
                          className="w-16 h-8 px-2 rounded border border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian font-mono tabular-nums text-xs text-ink dark:text-parchment focus:outline-none focus:ring-2 focus:ring-lapis dark:focus:ring-lapis-dark"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={handleTriggerConcentrationCheck}
                        className="flex-1 h-8 px-3 inline-flex items-center justify-center gap-1.5 rounded-md bg-lapis text-white hover:bg-blue-800 dark:bg-lapis-dark dark:text-obsidian dark:hover:bg-blue-300 text-xs font-medium transition-colors whitespace-nowrap"
                      >
                        <Dices className="w-3.5 h-3.5" />
                        <span>
                          Roll CON {formatSigned(derived.saveBonuses.con)}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-ink-muted dark:text-ash">
                <span className="font-medium text-ink dark:text-parchment">
                  Concentration:
                </span>{" "}
                None active
              </p>
            )}
          </div>

          {/* 4. Death Saves (Active when at 0 HP or has existing marks) */}
          {(isAtZeroHp || hasDeathSaveMarks) && (
            <div className="px-4 py-3.5 border-t border-limestone dark:border-charcoal-border bg-paper dark:bg-obsidian space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-serif text-base font-semibold text-ink dark:text-parchment">
                    Death Saves
                  </h3>
                  <p className="text-xs text-ink-muted dark:text-ash">
                    {sheet.deathSaves.failures >= 3
                      ? "3 failures recorded"
                      : sheet.deathSaves.successes >= 3
                      ? "Stabilized at 0 HP"
                      : "10+ success · Nat 20 regains 1 HP · Nat 1 adds 2 failures"}
                  </p>
                </div>

                {hasDeathSaveMarks && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSheet((prev) => ({
                        ...prev,
                        deathSaves: { successes: 0, failures: 0 },
                      }))
                    }
                    className="text-xs font-medium text-ink-muted dark:text-ash hover:text-ink dark:hover:text-parchment whitespace-nowrap"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                {/* Successes */}
                <div className="flex items-center justify-between gap-2 rounded-md border border-limestone dark:border-charcoal-border bg-linen/45 dark:bg-soot px-2.5 py-2">
                  <span className="text-xs font-medium text-ink dark:text-parchment">
                    Successes
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3].map((pip) => {
                      const filled = sheet.deathSaves.successes >= pip;
                      return (
                        <button
                          key={pip}
                          type="button"
                          onClick={() =>
                            onUpdateSheet((prev) => ({
                              ...prev,
                              deathSaves: {
                                ...prev.deathSaves,
                                successes:
                                  prev.deathSaves.successes === pip
                                    ? pip - 1
                                    : pip,
                              },
                            }))
                          }
                          aria-label={`Set death save successes to ${pip}`}
                          className={`h-4 w-4 rounded-full border transition-colors ${
                            filled
                              ? "bg-lapis border-lapis dark:bg-lapis-dark dark:border-lapis-dark"
                              : "bg-paper dark:bg-obsidian border-limestone dark:border-charcoal-border hover:border-lapis dark:hover:border-lapis-dark"
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Failures */}
                <div className="flex items-center justify-between gap-2 rounded-md border border-limestone dark:border-charcoal-border bg-linen/45 dark:bg-soot px-2.5 py-2">
                  <span className="text-xs font-medium text-ink dark:text-parchment">
                    Failures
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3].map((pip) => {
                      const filled = sheet.deathSaves.failures >= pip;
                      return (
                        <button
                          key={pip}
                          type="button"
                          onClick={() =>
                            onUpdateSheet((prev) => ({
                              ...prev,
                              deathSaves: {
                                ...prev.deathSaves,
                                failures:
                                  prev.deathSaves.failures === pip
                                    ? pip - 1
                                    : pip,
                              },
                            }))
                          }
                          aria-label={`Set death save failures to ${pip}`}
                          className={`h-4 w-4 rounded-full border transition-colors ${
                            filled
                              ? "bg-sienna border-sienna dark:bg-brass dark:border-brass"
                              : "bg-paper dark:bg-obsidian border-limestone dark:border-charcoal-border hover:border-sienna dark:hover:border-brass"
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRollDeathSave}
                className="w-full h-9 px-3 inline-flex items-center justify-center gap-2 rounded-md bg-lapis text-white hover:bg-blue-800 dark:bg-lapis-dark dark:text-obsidian dark:hover:bg-blue-300 text-xs font-medium transition-colors"
              >
                <Dices className="w-4 h-4" />
                <span>Roll Death Save (1d20)</span>
              </button>
            </div>
          )}
        </section>
      </aside>
    </div>
  );
};
