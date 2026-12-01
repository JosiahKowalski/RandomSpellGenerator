import {
  AbilityKey,
  CastingAbilityKey,
  SavedRollCategory,
  SavedRollEntry,
  TableSheetState,
} from "../types/spell";

export const ABILITY_KEYS: AbilityKey[] = [
  "str",
  "dex",
  "con",
  "int",
  "wis",
  "cha",
];

export const CASTING_ABILITY_KEYS: CastingAbilityKey[] = ["int", "wis", "cha"];

export const ABILITY_META: Record<
  AbilityKey,
  { short: string; label: string }
> = {
  str: { short: "STR", label: "Strength" },
  dex: { short: "DEX", label: "Dexterity" },
  con: { short: "CON", label: "Constitution" },
  int: { short: "INT", label: "Intelligence" },
  wis: { short: "WIS", label: "Wisdom" },
  cha: { short: "CHA", label: "Charisma" },
};

export const SAVED_ROLL_CATEGORIES: Array<{
  id: SavedRollCategory;
  label: string;
}> = [
  { id: "attack", label: "Attack" },
  { id: "damage", label: "Damage" },
  { id: "check", label: "Check" },
  { id: "other", label: "Other" },
];

export const MAX_SAVED_ROLLS = 24;
const LEGACY_CASTER_STATS_KEY = "arcane_ledger_spellcast_stats_v1";

export const DEFAULT_TABLE_SHEET: TableSheetState = {
  name: "",
  abilities: {
    str: 8,
    dex: 14,
    con: 14,
    int: 12,
    wis: 10,
    cha: 18,
  },
  saveProficiencies: ["con", "cha"],
  spellcastingAbility: "cha",
  overrides: {
    spellAttack: null,
    saveDC: null,
    spellMod: null,
    initiativeBonus: null,
  },
  armorClass: 13,
  hp: {
    max: 32,
    current: 32,
    temp: 0,
  },
  deathSaves: {
    successes: 0,
    failures: 0,
  },
  warCaster: false,
  savedRolls: [],
};

export const STARTER_SAVED_ROLLS: Array<Omit<SavedRollEntry, "id">> = [
  {
    name: "Dagger",
    category: "attack",
    formula: "1d20+DEX+PB",
    secondaryLabel: "Damage",
    secondaryFormula: "1d4+DEX",
  },
  {
    name: "Quarterstaff",
    category: "attack",
    formula: "1d20+STR+PB",
    secondaryLabel: "Damage",
    secondaryFormula: "1d6+STR",
  },
  {
    name: "Healing Potion",
    category: "other",
    formula: "2d4+2",
    secondaryLabel: "",
    secondaryFormula: "",
  },
  {
    name: "Perception",
    category: "check",
    formula: "1d20+WIS+PB",
    secondaryLabel: "",
    secondaryFormula: "",
  },
  {
    name: "Stealth",
    category: "check",
    formula: "1d20+DEX+PB",
    secondaryLabel: "",
    secondaryFormula: "",
  },
  {
    name: "Wild Magic Surge",
    category: "other",
    formula: "1d100",
    secondaryLabel: "",
    secondaryFormula: "",
  },
];

export function cloneTableSheet(sheet: TableSheetState): TableSheetState {
  return {
    name: sheet.name,
    abilities: { ...sheet.abilities },
    saveProficiencies: [...sheet.saveProficiencies],
    spellcastingAbility: sheet.spellcastingAbility,
    overrides: { ...sheet.overrides },
    armorClass: sheet.armorClass,
    hp: { ...sheet.hp },
    deathSaves: { ...sheet.deathSaves },
    warCaster: sheet.warCaster,
    savedRolls: sheet.savedRolls.map((r) => ({ ...r })),
  };
}

export function getAbilityMod(score: number): number {
  return Math.floor((score - 10) / 2);
}

export function getProficiencyBonus(level: number): number {
  const clamped = Math.max(1, Math.min(20, Math.round(level)));
  return Math.floor((clamped - 1) / 4) + 2;
}

export function getConcentrationDC(damage: number): number {
  const clean = Math.max(0, Math.floor(damage));
  return Math.max(10, Math.floor(clean / 2));
}

export function formatSigned(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

export interface DerivedSheetStats {
  proficiencyBonus: number;
  abilityMods: Record<AbilityKey, number>;
  saveBonuses: Record<AbilityKey, number>;
  autoInitiativeBonus: number;
  initiativeBonus: number;
  autoSpellMod: number;
  spellMod: number;
  autoSpellAttack: number;
  spellAttack: number;
  autoSaveDC: number;
  saveDC: number;
  hasAnyOverride: boolean;
}

export function getDerivedSheetStats(
  sheet: TableSheetState,
  casterLevel: number
): DerivedSheetStats {
  const proficiencyBonus = getProficiencyBonus(casterLevel);
  const profSet = new Set(sheet.saveProficiencies);

  const abilityMods = {} as Record<AbilityKey, number>;
  const saveBonuses = {} as Record<AbilityKey, number>;
  for (const key of ABILITY_KEYS) {
    const mod = getAbilityMod(sheet.abilities[key]);
    abilityMods[key] = mod;
    saveBonuses[key] = mod + (profSet.has(key) ? proficiencyBonus : 0);
  }

  const autoInitiativeBonus = abilityMods.dex;
  const initiativeBonus =
    sheet.overrides.initiativeBonus !== null
      ? autoInitiativeBonus + sheet.overrides.initiativeBonus
      : autoInitiativeBonus;

  const autoSpellMod = abilityMods[sheet.spellcastingAbility];
  const spellMod =
    sheet.overrides.spellMod !== null ? sheet.overrides.spellMod : autoSpellMod;

  const autoSpellAttack = proficiencyBonus + spellMod;
  const spellAttack =
    sheet.overrides.spellAttack !== null
      ? sheet.overrides.spellAttack
      : autoSpellAttack;

  const autoSaveDC = 8 + proficiencyBonus + spellMod;
  const saveDC =
    sheet.overrides.saveDC !== null ? sheet.overrides.saveDC : autoSaveDC;

  const hasAnyOverride =
    sheet.overrides.spellAttack !== null ||
    sheet.overrides.saveDC !== null ||
    sheet.overrides.spellMod !== null ||
    sheet.overrides.initiativeBonus !== null;

  return {
    proficiencyBonus,
    abilityMods,
    saveBonuses,
    autoInitiativeBonus,
    initiativeBonus,
    autoSpellMod,
    spellMod,
    autoSpellAttack,
    spellAttack,
    autoSaveDC,
    saveDC,
    hasAnyOverride,
  };
}

/**
 * Resolve dynamic stat tokens (STR, DEX, CON, INT, WIS, CHA, PB, SPELL)
 * inside a custom roll formula into a clean standard dice formula.
 */
export function resolveFormulaTokens(
  rawFormula: string,
  sheet: TableSheetState,
  casterLevel: number
): string {
  const derived = getDerivedSheetStats(sheet, casterLevel);
  const tokenValues: Record<string, number> = {
    STR: derived.abilityMods.str,
    DEX: derived.abilityMods.dex,
    CON: derived.abilityMods.con,
    INT: derived.abilityMods.int,
    WIS: derived.abilityMods.wis,
    CHA: derived.abilityMods.cha,
    PB: derived.proficiencyBonus,
    PROF: derived.proficiencyBonus,
    SPELL: derived.spellMod,
    SPELLATK: derived.spellAttack,
  };

  let out = rawFormula.replace(/\s+/g, "");
  // Replace signed tokens like +DEX, -STR, +PB, +SPELL
  out = out.replace(
    /([+-]?)\b(SPELLATK|SPELL|PROF|STR|DEX|CON|INT|WIS|CHA|PB)\b/gi,
    (_match, sign: string, tokenName: string) => {
      const val = tokenValues[tokenName.toUpperCase()] ?? 0;
      const effective = sign === "-" ? -val : val;
      if (effective === 0) return "+0";
      return effective > 0 ? `+${effective}` : `${effective}`;
    }
  );

  // Normalize double signs and leading +
  out = out
    .replace(/\+\+/g, "+")
    .replace(/\+-/g, "-")
    .replace(/-\+/g, "-")
    .replace(/--/g, "+")
    .replace(/^\+/, "");

  // Fold trailing or repeated flat integers into a single clean flat modifier if possible
  const rawTokens = out.match(/([+-]?[^+-]+)/g);
  if (!rawTokens) return out;

  const diceParts: string[] = [];
  let flatMod = 0;
  for (const tok of rawTokens) {
    if (/^[+-]?\d+$/.test(tok)) {
      flatMod += parseInt(tok, 10);
    } else {
      diceParts.push(tok);
    }
  }

  if (diceParts.length === 0) return out;
  const diceStr = diceParts
    .map((p, idx) => (idx === 0 ? p.replace(/^\+/, "") : /^[+-]/.test(p) ? p : `+${p}`))
    .join("");
  if (flatMod === 0) return diceStr;
  return `${diceStr}${flatMod > 0 ? `+${flatMod}` : `${flatMod}`}`;
}

export function applyAdvModeToFormula(
  resolvedFormula: string,
  advMode: "normal" | "advantage" | "disadvantage"
): string {
  if (advMode === "normal") return resolvedFormula;
  // Only upgrade a single leading 1d20 / d20 (not already 2d20kh1/kl1)
  if (/^1?d20(?![a-z0-9])/i.test(resolvedFormula)) {
    const replacement = advMode === "advantage" ? "2d20kh1" : "2d20kl1";
    return resolvedFormula.replace(/^1?d20/i, replacement);
  }
  return resolvedFormula;
}

export function validateRollFormula(
  rawFormula: string,
  sheet: TableSheetState,
  casterLevel: number
): { valid: boolean; resolved: string; error?: string } {
  const trimmed = rawFormula.trim();
  if (!trimmed) {
    return { valid: false, resolved: "", error: "Enter a dice formula (e.g. 1d20+DEX+PB)." };
  }

  const resolved = resolveFormulaTokens(trimmed, sheet, casterLevel).toLowerCase();
  const rawTokens = resolved.match(/([+-]?[^+-]+)/g);
  if (!rawTokens || rawTokens.length === 0) {
    return { valid: false, resolved, error: "Could not read that formula." };
  }

  let physicalDice = 0;
  let hasDieTerm = false;

  for (const token of rawTokens) {
    const diceMatch = token.match(
      /^([+-]?)(\d*)d(4|6|8|10|12|20|100)(?:(kh|kl)(\d+))?$/
    );
    if (diceMatch) {
      hasDieTerm = true;
      const count = diceMatch[2] ? parseInt(diceMatch[2], 10) : 1;
      const sides = diceMatch[3];
      const keepCount = diceMatch[5] ? parseInt(diceMatch[5], 10) : undefined;
      if (!Number.isFinite(count) || count < 1 || count > 24) {
        return { valid: false, resolved, error: "Dice count must be 1–24." };
      }
      if (keepCount !== undefined && (keepCount < 1 || keepCount > count)) {
        return { valid: false, resolved, error: `Keep count must be 1–${count}.` };
      }
      physicalDice += sides === "100" ? count * 2 : count;
      continue;
    }

    if (/^[+-]?\d+$/.test(token)) {
      const val = parseInt(token, 10);
      if (!Number.isFinite(val) || Math.abs(val) > 999) {
        return { valid: false, resolved, error: "Modifier is out of range." };
      }
      continue;
    }

    return {
      valid: false,
      resolved,
      error: `Unrecognized term "${token}". Use dice (d4–d20, d100) or tokens (STR, DEX, CON, INT, WIS, CHA, PB, SPELL).`,
    };
  }

  if (!hasDieTerm) {
    return {
      valid: false,
      resolved,
      error: "Formula needs at least one die (e.g. 1d20+DEX+PB or 2d4+2).",
    };
  }

  if (physicalDice > 24) {
    return {
      valid: false,
      resolved,
      error: "Tray supports up to 24 physical dice at once.",
    };
  }

  return { valid: true, resolved };
}

function clampInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function clampNullableInt(
  raw: unknown,
  min: number,
  max: number
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

const VALID_ABILITY_SET = new Set<string>(ABILITY_KEYS);
const VALID_CASTING_SET = new Set<string>(CASTING_ABILITY_KEYS);
const VALID_CATEGORY_SET = new Set<string>(["attack", "damage", "check", "other"]);

export function sanitizeSavedRolls(raw: unknown): SavedRollEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedRollEntry[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;

    const name =
      typeof obj.name === "string" ? obj.name.trim().slice(0, 60) : "";
    const formula =
      typeof obj.formula === "string" ? obj.formula.trim().slice(0, 60) : "";
    if (!name || !formula) continue;

    const category: SavedRollCategory =
      typeof obj.category === "string" && VALID_CATEGORY_SET.has(obj.category)
        ? (obj.category as SavedRollCategory)
        : "other";

    const secondaryFormula =
      typeof obj.secondaryFormula === "string"
        ? obj.secondaryFormula.trim().slice(0, 60)
        : "";
    const secondaryLabel =
      secondaryFormula && typeof obj.secondaryLabel === "string"
        ? obj.secondaryLabel.trim().slice(0, 40) || "Damage"
        : "";

    let id =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim().slice(0, 80)
        : `roll-${i}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    if (seenIds.has(id)) {
      id = `${id.slice(0, 70)}-${i}`;
    }
    seenIds.add(id);

    out.push({
      id,
      name,
      category,
      formula,
      secondaryLabel,
      secondaryFormula,
    });

    if (out.length >= MAX_SAVED_ROLLS) break;
  }

  return out;
}

export function sanitizeTableSheet(raw: unknown): TableSheetState {
  if (!raw || typeof raw !== "object") {
    return cloneTableSheet(DEFAULT_TABLE_SHEET);
  }
  const obj = raw as Record<string, unknown>;

  const name =
    typeof obj.name === "string" ? obj.name.trim().slice(0, 60) : "";

  const rawAbilities =
    obj.abilities && typeof obj.abilities === "object"
      ? (obj.abilities as Record<string, unknown>)
      : {};
  const abilities = {} as Record<AbilityKey, number>;
  for (const key of ABILITY_KEYS) {
    abilities[key] = clampInt(
      rawAbilities[key],
      1,
      30,
      DEFAULT_TABLE_SHEET.abilities[key]
    );
  }

  const saveProficiencies: AbilityKey[] = [];
  if (Array.isArray(obj.saveProficiencies)) {
    const seen = new Set<string>();
    for (const item of obj.saveProficiencies) {
      if (typeof item !== "string") continue;
      const lower = item.trim().toLowerCase();
      if (!VALID_ABILITY_SET.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      saveProficiencies.push(lower as AbilityKey);
      if (saveProficiencies.length >= 6) break;
    }
  } else {
    saveProficiencies.push(...DEFAULT_TABLE_SHEET.saveProficiencies);
  }

  const spellcastingAbility: CastingAbilityKey =
    typeof obj.spellcastingAbility === "string" &&
    VALID_CASTING_SET.has(obj.spellcastingAbility.toLowerCase())
      ? (obj.spellcastingAbility.toLowerCase() as CastingAbilityKey)
      : DEFAULT_TABLE_SHEET.spellcastingAbility;

  const rawOverrides =
    obj.overrides && typeof obj.overrides === "object"
      ? (obj.overrides as Record<string, unknown>)
      : {};
  const overrides = {
    spellAttack: clampNullableInt(rawOverrides.spellAttack, -10, 30),
    saveDC: clampNullableInt(rawOverrides.saveDC, 1, 40),
    spellMod: clampNullableInt(rawOverrides.spellMod, -10, 20),
    initiativeBonus: clampNullableInt(rawOverrides.initiativeBonus, -15, 25),
  };

  const armorClass = clampInt(
    obj.armorClass,
    1,
    40,
    DEFAULT_TABLE_SHEET.armorClass
  );

  const rawHp =
    obj.hp && typeof obj.hp === "object"
      ? (obj.hp as Record<string, unknown>)
      : {};
  const hpMax = clampInt(rawHp.max, 1, 999, DEFAULT_TABLE_SHEET.hp.max);
  const hpCurrent = clampInt(rawHp.current, 0, hpMax, hpMax);
  const hpTemp = clampInt(rawHp.temp, 0, 999, 0);

  const rawDeath =
    obj.deathSaves && typeof obj.deathSaves === "object"
      ? (obj.deathSaves as Record<string, unknown>)
      : {};
  const deathSaves = {
    successes: clampInt(rawDeath.successes, 0, 3, 0),
    failures: clampInt(rawDeath.failures, 0, 3, 0),
  };

  return {
    name,
    abilities,
    saveProficiencies,
    spellcastingAbility,
    overrides,
    armorClass,
    hp: {
      max: hpMax,
      current: hpCurrent,
      temp: hpTemp,
    },
    deathSaves,
    warCaster: Boolean(obj.warCaster),
    savedRolls: sanitizeSavedRolls(obj.savedRolls),
  };
}

/**
 * One-time migration helper for users who previously saved custom Spell Attack,
 * Save DC, or Spell Mod in the old standalone Cast Spell localStorage key.
 */
export function buildInitialSheetWithLegacyMigration(
  rawSheet: unknown,
  casterLevel: number
): TableSheetState {
  if (rawSheet && typeof rawSheet === "object") {
    return sanitizeTableSheet(rawSheet);
  }

  const base = cloneTableSheet(DEFAULT_TABLE_SHEET);
  try {
    const legacyRaw = localStorage.getItem(LEGACY_CASTER_STATS_KEY);
    if (!legacyRaw) return base;
    const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
    const legacyAtk = clampNullableInt(parsed.spellAttack, -10, 30);
    const legacyDC = clampNullableInt(parsed.saveDC, 1, 40);
    const legacyMod = clampNullableInt(parsed.spellMod, -10, 20);

    // Only migrate if the user changed values away from the old hardcoded defaults (7 / 15 / 4)
    const isOldDefault =
      legacyAtk === 7 && legacyDC === 15 && legacyMod === 4;
    if (isOldDefault) return base;

    const auto = getDerivedSheetStats(base, casterLevel);
    return {
      ...base,
      overrides: {
        ...base.overrides,
        spellMod:
          legacyMod !== null && legacyMod !== auto.autoSpellMod
            ? legacyMod
            : null,
        spellAttack:
          legacyAtk !== null && legacyAtk !== auto.autoSpellAttack
            ? legacyAtk
            : null,
        saveDC:
          legacyDC !== null && legacyDC !== auto.autoSaveDC ? legacyDC : null,
      },
    };
  } catch {
    return base;
  }
}
