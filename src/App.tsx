import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User as FirebaseUser,
} from "firebase/auth";
import { X } from "lucide-react";
import {
  AppView,
  DiceCastHandoff,
  DiceQuickRollHandoff,
  GrimoireSnapshot,
  LevelShortfall,
  RandomizerConfig,
  RollHistoryEntry,
  SorceryState,
  Spell,
  SpellSlotState,
  StoredRingSpell,
  TableSheetState,
  ThemeMode,
} from "./types/spell";
import {
  casterLevelToMaxSpellLevel,
  createZeroSlotMap,
  CUSTOM_CATALOG_KEY,
  DEFAULT_CONFIG,
  DEFAULT_SORCERY,
  DEFAULT_SPELL_SLOTS,
  getDefaultSorceryPoints,
  getDefaultSpellSlots,
  LOCAL_STORAGE_KEY,
  SPELL_LEVELS,
  THEME_STORAGE_KEY,
} from "./lib/constants";
import {
  filterSpellPool,
  getBaseMaxSlots,
  getEffectiveMaxSlots,
  getRingUsedLevels,
  MAX_ROLL_HISTORY,
  parseSpellsCSV,
  rerollSingleSpell,
  RING_MAX_LEVELS,
  rollRandomSpells,
  sanitizeConcentrationSpell,
  sanitizeConfig,
  sanitizeRingSpells,
  sanitizeRollHistory,
  sanitizeSorcery,
  sanitizeSpellSlots,
  sanitizeStringList,
  validateImportPayload,
} from "./lib/spellEngine";
import {
  buildInitialSheetWithLegacyMigration,
  cloneTableSheet,
  DEFAULT_TABLE_SHEET,
  formatSigned,
  getConcentrationDC,
  getDerivedSheetStats,
} from "./lib/sheetEngine";
import {
  auth,
  isCloudSyncConfigured,
  isUnauthorizedDomainError,
  loadCloudGrimoire,
  loadLegacyPermanentSpells,
  saveCloudGrimoire,
  testFirestoreConnection,
} from "./lib/firebaseClient";
import { TopBar, WorkspaceSubNav } from "./components/TopBar";
import { SheetView } from "./components/SheetView";
import { SpellbookView } from "./components/SpellbookView";
import { MetamagicView } from "./components/MetamagicView";
import { DiceRollerView } from "./components/DiceRollerView";
import { RingOfSpellStoringView } from "./components/RingOfSpellStoringView";
import { RulesView } from "./components/RulesView";
import { SpellPoolView } from "./components/SpellPoolView";
import { SpellReaderModal } from "./components/SpellReaderModal";
import { RulesAssistantDrawer } from "./components/RulesAssistantDrawer";
import { useAiAvailability } from "./lib/useAiAvailability";

interface ToastMessage {
  id: number;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

function areSpellListsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].toLowerCase() !== b[i].toLowerCase()) return false;
  }
  return true;
}

function pushRollSnapshot(
  history: RollHistoryEntry[],
  names: string[]
): RollHistoryEntry[] {
  if (names.length === 0) return history;
  if (
    history.length > 0 &&
    areSpellListsEqual(history[0].rolledSpellNames, names)
  ) {
    return history;
  }
  const entry: RollHistoryEntry = {
    id: `roll-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    rolledSpellNames: [...names],
    rolledAt: new Date().toISOString(),
  };
  return [entry, ...history].slice(0, MAX_ROLL_HISTORY);
}

function cloneSlotState(slots: SpellSlotState): SpellSlotState {
  return {
    useCustomMax: slots.useCustomMax,
    max: { ...slots.max },
    used: { ...slots.used },
    bonus: { ...slots.bonus },
  };
}

function cloneSorceryState(sorcery: SorceryState): SorceryState {
  return {
    useCustomMax: sorcery.useCustomMax,
    maxPoints: sorcery.maxPoints,
    usedPoints: sorcery.usedPoints,
    knownMetamagics: [...sorcery.knownMetamagics],
  };
}

function getInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "light";
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function createEmptyLocalSnapshot(): GrimoireSnapshot {
  return {
    knownSpellNames: [],
    rolledSpellNames: [],
    ringSpells: [],
    spellSlots: cloneSlotState(DEFAULT_SPELL_SLOTS),
    sorcery: cloneSorceryState(DEFAULT_SORCERY),
    concentrationSpell: null,
    rollHistory: [],
    config: { ...DEFAULT_CONFIG },
    sheet: buildInitialSheetWithLegacyMigration(
      undefined,
      DEFAULT_CONFIG.casterLevel
    ),
    updatedAt: new Date().toISOString(),
  };
}

function loadLocalSnapshot(): GrimoireSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) {
      return createEmptyLocalSnapshot();
    }
    const parsed = JSON.parse(raw);
    const cleanConfig = sanitizeConfig(parsed.config);
    return {
      knownSpellNames: sanitizeStringList(parsed.knownSpellNames, 400),
      rolledSpellNames: sanitizeStringList(parsed.rolledSpellNames, 100),
      ringSpells: sanitizeRingSpells(parsed.ringSpells),
      spellSlots: sanitizeSpellSlots(
        parsed.spellSlots,
        cleanConfig.casterLevel
      ),
      sorcery: sanitizeSorcery(parsed.sorcery, cleanConfig.casterLevel),
      concentrationSpell: sanitizeConcentrationSpell(parsed.concentrationSpell),
      rollHistory: sanitizeRollHistory(parsed.rollHistory),
      config: cleanConfig,
      sheet: buildInitialSheetWithLegacyMigration(
        parsed.sheet,
        cleanConfig.casterLevel
      ),
      updatedAt:
        typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return createEmptyLocalSnapshot();
  }
}

export default function App() {
  const initialLocal = useMemo(() => loadLocalSnapshot(), []);

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activeView, setActiveView] = useState<AppView>("spellbook");
  const aiAvailable = useAiAvailability();

  // Spell Catalog
  const [catalog, setCatalog] = useState<Spell[]>([]);
  const [isCatalogLoading, setIsCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [isCustomCatalog, setIsCustomCatalog] = useState(false);

  // Spellbook, Slots, History, Ring & Table Sheet State
  const [knownSpellNames, setKnownSpellNames] = useState<string[]>(
    initialLocal.knownSpellNames
  );
  const [rolledSpellNames, setRolledSpellNames] = useState<string[]>(
    initialLocal.rolledSpellNames
  );
  const [ringSpells, setRingSpells] = useState<StoredRingSpell[]>(
    initialLocal.ringSpells
  );
  const [spellSlots, setSpellSlots] = useState<SpellSlotState>(
    initialLocal.spellSlots
  );
  const [sorcery, setSorcery] = useState<SorceryState>(initialLocal.sorcery);
  const [concentrationSpell, setConcentrationSpell] = useState<string | null>(
    initialLocal.concentrationSpell
  );
  const [rollHistory, setRollHistory] = useState<RollHistoryEntry[]>(
    initialLocal.rollHistory
  );
  const [config, setConfig] = useState<RandomizerConfig>(initialLocal.config);
  const [sheet, setSheet] = useState<TableSheetState>(initialLocal.sheet);
  const [shortfalls, setShortfalls] = useState<LevelShortfall[]>([]);
  const [selectedSpell, setSelectedSpell] = useState<Spell | null>(null);
  const [pendingDiceCast, setPendingDiceCast] =
    useState<DiceCastHandoff | null>(null);
  const [pendingQuickRoll, setPendingQuickRoll] =
    useState<DiceQuickRollHandoff | null>(null);
  const [diceMounted, setDiceMounted] = useState<boolean>(false);
  const [lastSlotFlash, setLastSlotFlash] = useState<{
    level: number;
    seq: number;
  } | null>(null);

  // Cloud Auth & Sync State
  const [cloudSyncAvailable, setCloudSyncAvailable] = useState<boolean>(
    isCloudSyncConfigured
  );
  const [authUser, setAuthUser] = useState<FirebaseUser | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedLabel, setLastSyncedLabel] = useState<string | null>(null);
  const [legacyCloudSpells, setLegacyCloudSpells] = useState<string[] | null>(
    null
  );

  // Toast feedback
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const showToast = useCallback(
    (text: string, actionLabel?: string, onAction?: () => void) => {
      const id = Date.now();
      setToast({ id, text, actionLabel, onAction });
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Sync light/dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  // Start cleanly at the top when switching main navigation views
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [activeView]);

  // Latch DiceRollerView mounted once visited, and prewarm it during idle time after initial load
  // so clicking Roll on Sheet or Spells launches the 3D tray instantaneously with zero WebGL cold start.
  useEffect(() => {
    if (activeView === "dice") {
      setDiceMounted(true);
    }
  }, [activeView]);

  useEffect(() => {
    if (isCatalogLoading || catalogError || diceMounted) return;
    const win = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout: number }
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => setDiceMounted(true), {
        timeout: 400,
      });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setDiceMounted(true), 220);
    return () => window.clearTimeout(timer);
  }, [isCatalogLoading, catalogError, diceMounted]);

  // Load bundled or custom CSV catalog
  const loadBundledCatalog = useCallback(async () => {
    setIsCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}spells.csv`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const parsed = parseSpellsCSV(text);
      if (parsed.length === 0) {
        throw new Error("Bundled spells CSV did not contain any valid rows.");
      }
      setCatalog(parsed);
      setIsCustomCatalog(false);
    } catch (err) {
      console.error("Failed to load bundled spells CSV:", err);
      setCatalogError(
        "Unable to load the bundled spell catalog. You can retry or upload a 5eTools CSV in Rules."
      );
    } finally {
      setIsCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    const storedCsv = localStorage.getItem(CUSTOM_CATALOG_KEY);
    if (storedCsv) {
      try {
        const parsed = parseSpellsCSV(storedCsv);
        if (parsed.length > 0) {
          setCatalog(parsed);
          setIsCustomCatalog(true);
          setIsCatalogLoading(false);
          return;
        }
      } catch {
        localStorage.removeItem(CUSTOM_CATALOG_KEY);
      }
    }
    loadBundledCatalog();
  }, [loadBundledCatalog]);

  // Keep default spell slot table aligned with casterLevel when not customized
  useEffect(() => {
    setSpellSlots((prev) => {
      if (prev.useCustomMax) return prev;
      const nextMax = getDefaultSpellSlots(config.casterLevel);
      let changed = false;
      const nextUsed: Record<string, number> = { ...prev.used };
      for (let lvl = 1; lvl <= 9; lvl++) {
        const key = String(lvl);
        if (prev.max[key] !== nextMax[key]) changed = true;
        const totalCap = (nextMax[key] ?? 0) + Math.max(0, prev.bonus?.[key] ?? 0);
        const clampedUsed = Math.min(totalCap, Math.max(0, prev.used[key] ?? 0));
        if (clampedUsed !== (prev.used[key] ?? 0)) {
          nextUsed[key] = clampedUsed;
          changed = true;
        }
      }
      if (!changed) return prev;
      return {
        useCustomMax: false,
        max: nextMax,
        used: nextUsed,
        bonus: { ...prev.bonus },
      };
    });

    setSorcery((prev) => {
      if (prev.useCustomMax) return prev;
      const nextMax = getDefaultSorceryPoints(config.casterLevel);
      const nextUsed = Math.min(nextMax, Math.max(0, prev.usedPoints));
      if (prev.maxPoints === nextMax && prev.usedPoints === nextUsed) {
        return prev;
      }
      return {
        ...prev,
        maxPoints: nextMax,
        usedPoints: nextUsed,
      };
    });
  }, [config.casterLevel]);

  // Persist local state automatically
  useEffect(() => {
    const snapshot: GrimoireSnapshot = {
      knownSpellNames,
      rolledSpellNames,
      ringSpells,
      spellSlots,
      sorcery,
      concentrationSpell,
      rollHistory,
      config,
      sheet,
      updatedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snapshot));
    } catch (err) {
      console.error("Failed to save state locally:", err);
    }
  }, [
    knownSpellNames,
    rolledSpellNames,
    ringSpells,
    spellSlots,
    sorcery,
    concentrationSpell,
    rollHistory,
    config,
    sheet,
  ]);

  const localHasAnyDataRef = useRef(false);
  localHasAnyDataRef.current =
    knownSpellNames.length > 0 ||
    rolledSpellNames.length > 0 ||
    ringSpells.length > 0 ||
    sheet.savedRolls.length > 0 ||
    sheet.name.trim().length > 0 ||
    sheet.armorClass !== DEFAULT_TABLE_SHEET.armorClass ||
    sheet.hp.max !== DEFAULT_TABLE_SHEET.hp.max ||
    sheet.hp.current !== DEFAULT_TABLE_SHEET.hp.current ||
    sheet.hp.temp > 0;

  // Validate Firestore connection once on boot & subscribe to auth state
  useEffect(() => {
    if (!auth || !isCloudSyncConfigured) return;

    testFirestoreConnection();

    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      setLegacyCloudSpells(null);

      if (!user) {
        setLastSyncedLabel(null);
        return;
      }

      try {
        const [cloudSave, legacySpells] = await Promise.all([
          loadCloudGrimoire(user.uid),
          loadLegacyPermanentSpells(user.uid).catch(() => null),
        ]);

        if (legacySpells && legacySpells.length > 0) {
          setLegacyCloudSpells(legacySpells);
        }

        if (cloudSave) {
          const ts = new Date(cloudSave.updatedAt);
          setLastSyncedLabel(
            Number.isNaN(ts.getTime())
              ? "Cloud save found"
              : ts.toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })
          );

          // Auto-hydrate only if the live local workspace is still completely untouched
          if (!localHasAnyDataRef.current) {
            setKnownSpellNames(cloudSave.knownSpellNames);
            setRolledSpellNames(cloudSave.rolledSpellNames);
            setRingSpells(cloudSave.ringSpells);
            setSpellSlots(cloudSave.spellSlots);
            setSorcery(cloudSave.sorcery);
            setConcentrationSpell(cloudSave.concentrationSpell);
            setRollHistory(cloudSave.rollHistory);
            setConfig(cloudSave.config);
            setSheet(cloudSave.sheet);
            showToast("Loaded saved data from Google Cloud.");
          }
        }
      } catch (err) {
        console.error("Error checking cloud save:", err);
      }
    });

    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fast catalog lookup map by lowercase spell name
  const catalogByName = useMemo(() => {
    const map = new Map<string, Spell>();
    for (const spell of catalog) {
      const key = spell.name.toLowerCase();
      if (!map.has(key)) map.set(key, spell);
    }
    return map;
  }, [catalog]);

  const knownSpells = useMemo(() => {
    return knownSpellNames
      .map((name) => catalogByName.get(name.toLowerCase()))
      .filter((s): s is Spell => Boolean(s));
  }, [knownSpellNames, catalogByName]);

  const rolledSpells = useMemo(() => {
    const knownSet = new Set(knownSpellNames.map((n) => n.toLowerCase()));
    return rolledSpellNames
      .filter((name) => !knownSet.has(name.toLowerCase()))
      .map((name) => catalogByName.get(name.toLowerCase()))
      .filter((s): s is Spell => Boolean(s));
  }, [rolledSpellNames, knownSpellNames, catalogByName]);

  const eligiblePool = useMemo(
    () => filterSpellPool(catalog, config),
    [catalog, config]
  );

  const concentrationSpellObj = useMemo(() => {
    if (!concentrationSpell) return null;
    return catalogByName.get(concentrationSpell.toLowerCase()) ?? null;
  }, [concentrationSpell, catalogByName]);

  const derivedSheetStats = useMemo(
    () => getDerivedSheetStats(sheet, config.casterLevel),
    [sheet, config.casterLevel]
  );

  const needsHpRest =
    sheet.hp.current < sheet.hp.max ||
    sheet.hp.temp > 0 ||
    sheet.deathSaves.successes > 0 ||
    sheet.deathSaves.failures > 0;

  // Handlers
  const handleRollAll = () => {
    if (catalog.length === 0) {
      showToast("No spell catalog loaded yet.");
      return;
    }
    const previousRolled = [...rolledSpellNames];
    const previousShortfalls = [...shortfalls];
    const previousHistory = [...rollHistory];

    const result = rollRandomSpells(catalog, knownSpellNames, config);
    const nextHistory =
      previousRolled.length > 0
        ? pushRollSnapshot(rollHistory, previousRolled)
        : rollHistory;

    setRolledSpellNames(result.rolledNames);
    setShortfalls(result.shortfalls);
    setRollHistory(nextHistory);

    if (activeView !== "spellbook") {
      setActiveView("spellbook");
    }

    const undoRoll = () => {
      setRolledSpellNames(previousRolled);
      setShortfalls(previousShortfalls);
      setRollHistory(previousHistory);
    };

    if (result.rolledNames.length === 0) {
      if (previousRolled.length > 0) {
        showToast(
          "No spells rolled — check your level quotas or filters.",
          "Undo",
          undoRoll
        );
      } else {
        showToast("No spells rolled — check your level quotas or filters.");
      }
    } else {
      showToast(
        `Rolled ${result.rolledNames.length} spell${
          result.rolledNames.length === 1 ? "" : "s"
        }.`,
        "Undo",
        undoRoll
      );
    }
  };

  const handleClearRolled = () => {
    const previous = [...rolledSpellNames];
    const previousShortfalls = [...shortfalls];
    setRolledSpellNames([]);
    setShortfalls([]);
    showToast("Cleared rolled spells.", "Undo", () => {
      setRolledSpellNames(previous);
      setShortfalls(previousShortfalls);
    });
  };

  const handleRerollSingle = (spellName: string) => {
    const previousRolled = [...rolledSpellNames];
    const previousSelected = selectedSpell;

    const { nextRolledNames, replacedSpell } = rerollSingleSpell(
      catalog,
      knownSpellNames,
      rolledSpellNames,
      spellName,
      config
    );

    if (!replacedSpell) {
      showToast(
        `No other eligible spells remain at that level to replace ${spellName}.`
      );
      return;
    }

    setRolledSpellNames(nextRolledNames);
    const wasSelected = Boolean(
      selectedSpell &&
        selectedSpell.name.toLowerCase() === spellName.toLowerCase()
    );
    if (wasSelected) {
      setSelectedSpell(replacedSpell);
    }
    showToast(`Rerolled ${spellName} → ${replacedSpell.name}`, "Undo", () => {
      setRolledSpellNames(previousRolled);
      if (wasSelected && previousSelected) {
        setSelectedSpell((current) =>
          current &&
          current.name.toLowerCase() === replacedSpell.name.toLowerCase()
            ? previousSelected
            : current
        );
      }
    });
  };

  const handleRestoreRollHistory = (entryId: string) => {
    const target = rollHistory.find((entry) => entry.id === entryId);
    if (!target) return;

    const previousRolled = [...rolledSpellNames];
    const previousHistory = [...rollHistory];
    const remainingHistory = rollHistory.filter((entry) => entry.id !== entryId);
    const nextHistory =
      previousRolled.length > 0
        ? pushRollSnapshot(remainingHistory, previousRolled)
        : remainingHistory;

    setRolledSpellNames(target.rolledSpellNames);
    setShortfalls([]);
    setRollHistory(nextHistory);

    showToast(
      `Restored ${target.rolledSpellNames.length} rolled spell${
        target.rolledSpellNames.length === 1 ? "" : "s"
      }.`,
      "Undo",
      () => {
        setRolledSpellNames(previousRolled);
        setRollHistory(previousHistory);
      }
    );
  };

  const handleClearRollHistory = () => {
    const previousHistory = [...rollHistory];
    setRollHistory([]);
    showToast("Cleared roll history.", "Undo", () => {
      setRollHistory(previousHistory);
    });
  };

  const handleToggleKnown = (spellName: string) => {
    const lower = spellName.toLowerCase();
    const exists = knownSpellNames.some((n) => n.toLowerCase() === lower);

    if (exists) {
      setKnownSpellNames((prev) =>
        prev.filter((n) => n.toLowerCase() !== lower)
      );
      showToast(`Removed ${spellName} from Known Spells.`, "Undo", () => {
        setKnownSpellNames((prev) =>
          prev.some((n) => n.toLowerCase() === lower)
            ? prev
            : [...prev, spellName]
        );
      });
    } else {
      setKnownSpellNames((prev) => [...prev, spellName]);
      setRolledSpellNames((prev) =>
        prev.filter((n) => n.toLowerCase() !== lower)
      );
      showToast(`Locked ${spellName} as a Known Spell.`);
    }
  };

  const handleAddKnownSpell = (spellName: string) => {
    const lower = spellName.toLowerCase();
    if (knownSpellNames.some((n) => n.toLowerCase() === lower)) return;
    setKnownSpellNames((prev) => [...prev, spellName]);
    setRolledSpellNames((prev) =>
      prev.filter((n) => n.toLowerCase() !== lower)
    );
    showToast(`Added ${spellName} to Known Spells.`);
  };

  const triggerSlotFlash = (level: number) => {
    const seq = Date.now() + Math.random();
    setLastSlotFlash({ level, seq });
    window.setTimeout(() => {
      setLastSlotFlash((curr) => (curr?.seq === seq ? null : curr));
    }, 650);
  };

  // Spell Slot & Concentration Handlers
  const handleExpendSlot = (level: number) => {
    const key = String(level);
    const effectiveMax = getEffectiveMaxSlots(spellSlots, config.casterLevel);
    const max = effectiveMax[key] ?? 0;
    const currentUsed = Math.min(max, Math.max(0, spellSlots.used[key] ?? 0));
    if (currentUsed >= max) return;

    setSpellSlots((prev) => ({
      ...prev,
      used: {
        ...prev.used,
        [key]: currentUsed + 1,
      },
    }));
    triggerSlotFlash(level);
  };

  const handleRecoverSlot = (level: number) => {
    const key = String(level);
    setSpellSlots((prev) => {
      const currentUsed = prev.used[key] ?? 0;
      if (currentUsed <= 0) return prev;
      return {
        ...prev,
        used: {
          ...prev.used,
          [key]: currentUsed - 1,
        },
      };
    });
  };

  const handleSetCustomMaxSlot = (level: number, nextMax: number) => {
    const key = String(level);
    const clamped = Math.max(0, Math.min(9, Math.round(nextMax)));
    setSpellSlots((prev) => {
      const baseMax = getBaseMaxSlots(prev, config.casterLevel);
      const updatedMax = {
        ...baseMax,
        [key]: clamped,
      };
      const bonusCount = Math.max(0, prev.bonus?.[key] ?? 0);
      const updatedUsed = {
        ...prev.used,
        [key]: Math.min(clamped + bonusCount, Math.max(0, prev.used[key] ?? 0)),
      };
      return {
        useCustomMax: true,
        max: updatedMax,
        used: updatedUsed,
        bonus: { ...prev.bonus },
      };
    });
  };

  const handleResetSlotDefaults = () => {
    const nextMax = getDefaultSpellSlots(config.casterLevel);
    setSpellSlots((prev) => {
      const nextUsed: Record<string, number> = {};
      for (let lvl = 1; lvl <= 9; lvl++) {
        const key = String(lvl);
        const bonusCount = Math.max(0, prev.bonus?.[key] ?? 0);
        nextUsed[key] = Math.min(
          (nextMax[key] ?? 0) + bonusCount,
          Math.max(0, prev.used[key] ?? 0)
        );
      }
      return {
        useCustomMax: false,
        max: nextMax,
        used: nextUsed,
        bonus: { ...prev.bonus },
      };
    });
    showToast(`Reset max slots to Level ${config.casterLevel} defaults.`);
  };

  const handleLongRest = () => {
    const previousSlots = cloneSlotState(spellSlots);
    const previousSorcery = cloneSorceryState(sorcery);
    const previousConc = concentrationSpell;
    const previousSheet = cloneTableSheet(sheet);

    setSpellSlots((prev) => ({
      ...prev,
      used: createZeroSlotMap(),
      bonus: createZeroSlotMap(),
    }));
    setSorcery((prev) => ({
      ...prev,
      usedPoints: 0,
    }));
    setSheet((prev) => ({
      ...prev,
      hp: {
        max: prev.hp.max,
        current: prev.hp.max,
        temp: 0,
      },
      deathSaves: {
        successes: 0,
        failures: 0,
      },
    }));
    setConcentrationSpell(null);

    const msg = previousConc
      ? `Long rest complete — HP, slots & sorcery restored, dropped ${previousConc}.`
      : "Long rest complete — HP, spell slots & sorcery points restored.";
    showToast(msg, "Undo", () => {
      setSpellSlots(previousSlots);
      setSorcery(previousSorcery);
      setSheet(previousSheet);
      setConcentrationSpell(previousConc);
    });
  };

  // Sheet Level Sync + Quick Roll Handoff + Death Save Auto-Resolution
  const handleChangeLevelFromSheet = (nextLevel: number) => {
    const clamped = Math.max(1, Math.min(20, Math.round(nextLevel)));
    setConfig((prev) => ({
      ...prev,
      casterLevel: clamped,
      maxSpellLevel: casterLevelToMaxSpellLevel(clamped),
    }));
  };

  const handleQuickRoll = useCallback(
    (handoff: Omit<DiceQuickRollHandoff, "id">) => {
      setPendingDiceCast(null);
      setPendingQuickRoll({
        ...handoff,
        id: Date.now() + Math.random(),
      });
      setActiveView("dice");
    },
    []
  );

  const handleConcentrationCheckFromSpellbook = (damage: number) => {
    if (!concentrationSpell) return;
    const dc = getConcentrationDC(damage);
    const mode = sheet.warCaster ? "advantage" : "normal";
    const prefix = mode === "advantage" ? "2d20kh1" : "1d20";
    const conBonus = derivedSheetStats.saveBonuses.con;
    const formula =
      conBonus === 0 ? prefix : `${prefix}${formatSigned(conBonus)}`;
    handleQuickRoll({
      label: `Concentration · ${concentrationSpell} (DC ${dc})${
        mode === "advantage" ? " (Adv)" : ""
      }`,
      formula,
      advMode: mode,
      check: {
        kind: "concentration",
        dc,
        spellName: concentrationSpell,
        damage,
      },
    });
  };

  const handleResolveDeathSave = useCallback(
    (rawD20: number) => {
      setSheet((prev) => {
        const snapshotBefore = cloneTableSheet(prev);
        let next: TableSheetState;
        let notice: string;

        if (rawD20 === 20) {
          next = {
            ...prev,
            hp: { ...prev.hp, current: Math.max(1, prev.hp.current) },
            deathSaves: { successes: 0, failures: 0 },
          };
          notice = "Death Save: Natural 20 — regained 1 HP.";
        } else if (rawD20 === 1) {
          const failures = Math.min(3, prev.deathSaves.failures + 2);
          next = {
            ...prev,
            deathSaves: { ...prev.deathSaves, failures },
          };
          notice = `Death Save: Natural 1 — ${failures}/3 failures.`;
        } else if (rawD20 >= 10) {
          const successes = Math.min(3, prev.deathSaves.successes + 1);
          next = {
            ...prev,
            deathSaves: { ...prev.deathSaves, successes },
          };
          notice =
            successes >= 3
              ? "Death Save: Stabilized (3/3 successes)."
              : `Death Save: Success (${successes}/3).`;
        } else {
          const failures = Math.min(3, prev.deathSaves.failures + 1);
          next = {
            ...prev,
            deathSaves: { ...prev.deathSaves, failures },
          };
          notice = `Death Save: Failure (${failures}/3).`;
        }

        window.setTimeout(() => {
          showToast(notice, "Undo", () => setSheet(snapshotBefore));
        }, 0);

        return next;
      });
    },
    [showToast]
  );

  // Sorcery Points, Metamagic & Flexible Casting Handlers
  const getCurrentMaxSorcery = () =>
    sorcery.useCustomMax
      ? sorcery.maxPoints
      : getDefaultSorceryPoints(config.casterLevel);

  const handleSpendSorceryPoints = (amount: number, label?: string) => {
    const maxPts = getCurrentMaxSorcery();
    const currentUsed = Math.min(maxPts, Math.max(0, sorcery.usedPoints));
    const remaining = Math.max(0, maxPts - currentUsed);
    if (amount <= 0 || remaining < amount) {
      showToast("Not enough sorcery points remaining.");
      return;
    }
    const previousSorcery = cloneSorceryState(sorcery);
    setSorcery((prev) => ({
      ...prev,
      maxPoints: maxPts,
      usedPoints: currentUsed + amount,
    }));
    if (label) {
      showToast(`Used ${label} (−${amount} SP).`, "Undo", () => {
        setSorcery(previousSorcery);
      });
    }
  };

  const handleRegainSorceryPoints = (amount: number) => {
    const maxPts = getCurrentMaxSorcery();
    const currentUsed = Math.min(maxPts, Math.max(0, sorcery.usedPoints));
    if (amount <= 0 || currentUsed <= 0) return;
    setSorcery((prev) => ({
      ...prev,
      maxPoints: maxPts,
      usedPoints: Math.max(0, currentUsed - amount),
    }));
  };

  const handleSetCustomMaxSorcery = (nextMax: number) => {
    const clamped = Math.max(0, Math.min(30, Math.round(nextMax)));
    setSorcery((prev) => ({
      ...prev,
      useCustomMax: true,
      maxPoints: clamped,
      usedPoints: Math.min(clamped, Math.max(0, prev.usedPoints)),
    }));
  };

  const handleResetSorceryDefaults = () => {
    const defaultMax = getDefaultSorceryPoints(config.casterLevel);
    setSorcery((prev) => ({
      ...prev,
      useCustomMax: false,
      maxPoints: defaultMax,
      usedPoints: Math.min(defaultMax, Math.max(0, prev.usedPoints)),
    }));
    showToast(`Reset sorcery points max to Lv. ${config.casterLevel} default (${defaultMax}).`);
  };

  const handleRestoreSorcery = () => {
    const previousSorcery = cloneSorceryState(sorcery);
    setSorcery((prev) => ({
      ...prev,
      usedPoints: 0,
    }));
    showToast("Refilled all sorcery points.", "Undo", () => {
      setSorcery(previousSorcery);
    });
  };

  const handleToggleKnownMetamagic = (id: string) => {
    setSorcery((prev) => {
      const exists = prev.knownMetamagics.includes(id);
      return {
        ...prev,
        knownMetamagics: exists
          ? prev.knownMetamagics.filter((item) => item !== id)
          : [...prev.knownMetamagics, id],
      };
    });
  };

  const handleConvertSlotToSorcery = (level: number) => {
    const key = String(level);
    const effectiveMax = getEffectiveMaxSlots(spellSlots, config.casterLevel);
    const maxSlot = effectiveMax[key] ?? 0;
    const currentUsed = Math.min(maxSlot, Math.max(0, spellSlots.used[key] ?? 0));
    if (currentUsed >= maxSlot) {
      showToast(`No ${SPELL_LEVELS[level]?.shortLabel}-level slots left to convert.`);
      return;
    }

    const maxPts = getCurrentMaxSorcery();
    const currentUsedSp = Math.min(maxPts, Math.max(0, sorcery.usedPoints));
    if (currentUsedSp <= 0) {
      showToast("Sorcery points are already at maximum.");
      return;
    }

    const previousSlots = cloneSlotState(spellSlots);
    const previousSorcery = cloneSorceryState(sorcery);
    const gained = Math.min(level, currentUsedSp);

    setSpellSlots((prev) => ({
      ...prev,
      used: {
        ...prev.used,
        [key]: currentUsed + 1,
      },
    }));
    setSorcery((prev) => ({
      ...prev,
      maxPoints: maxPts,
      usedPoints: Math.max(0, currentUsedSp - level),
    }));
    triggerSlotFlash(level);

    showToast(
      `Converted ${SPELL_LEVELS[level]?.shortLabel}-level slot into +${gained} SP.`,
      "Undo",
      () => {
        setSpellSlots(previousSlots);
        setSorcery(previousSorcery);
      }
    );
  };

  const handleCreateSlotFromSorcery = (level: number, cost: number) => {
    const key = String(level);
    const maxPts = getCurrentMaxSorcery();
    const currentUsedSp = Math.min(maxPts, Math.max(0, sorcery.usedPoints));
    const remainingSp = Math.max(0, maxPts - currentUsedSp);

    if (remainingSp < cost) {
      showToast(`Need ${cost} sorcery points to create a ${SPELL_LEVELS[level]?.shortLabel}-level slot.`);
      return;
    }

    const previousSlots = cloneSlotState(spellSlots);
    const previousSorcery = cloneSorceryState(sorcery);
    const currentUsedSlot = Math.max(0, spellSlots.used[key] ?? 0);
    const restoredUsed = currentUsedSlot > 0;

    setSorcery((prev) => ({
      ...prev,
      maxPoints: maxPts,
      usedPoints: currentUsedSp + cost,
    }));

    if (restoredUsed) {
      setSpellSlots((prev) => ({
        ...prev,
        used: {
          ...prev.used,
          [key]: Math.max(0, (prev.used[key] ?? 0) - 1),
        },
      }));
    } else {
      setSpellSlots((prev) => ({
        ...prev,
        bonus: {
          ...prev.bonus,
          [key]: Math.min(9, (prev.bonus?.[key] ?? 0) + 1),
        },
      }));
    }
    triggerSlotFlash(level);

    showToast(
      restoredUsed
        ? `Spent ${cost} SP to restore a ${SPELL_LEVELS[level]?.shortLabel}-level slot.`
        : `Spent ${cost} SP to create a temporary ${SPELL_LEVELS[level]?.shortLabel}-level slot.`,
      "Undo",
      () => {
        setSpellSlots(previousSlots);
        setSorcery(previousSorcery);
      }
    );
  };

  const handleSetConcentration = (spellName: string | null) => {
    const previousConc = concentrationSpell;
    setConcentrationSpell(spellName);

    if (spellName) {
      const replaced =
        previousConc && previousConc.toLowerCase() !== spellName.toLowerCase();
      showToast(
        replaced
          ? `Concentrating on ${spellName} (dropped ${previousConc}).`
          : `Concentrating on ${spellName}.`,
        "Undo",
        () => setConcentrationSpell(previousConc)
      );
    } else if (previousConc) {
      showToast(`Dropped concentration on ${previousConc}.`, "Undo", () =>
        setConcentrationSpell(previousConc)
      );
    }
  };

  const handleDropConcentration = () => {
    handleSetConcentration(null);
  };

  const handleCastSpell = (
    spell: Spell,
    slotLevel: number | null
  ): boolean => {
    const previousSlots = cloneSlotState(spellSlots);
    const previousConc = concentrationSpell;

    if (slotLevel !== null) {
      const key = String(slotLevel);
      const effectiveMax = getEffectiveMaxSlots(spellSlots, config.casterLevel);
      const max = effectiveMax[key] ?? 0;
      const currentUsed = Math.min(max, Math.max(0, spellSlots.used[key] ?? 0));
      if (currentUsed >= max) {
        showToast(
          `No ${SPELL_LEVELS[slotLevel]?.shortLabel}-level spell slots remaining.`
        );
        return false;
      }
      setSpellSlots((prev) => ({
        ...prev,
        used: {
          ...prev.used,
          [key]: currentUsed + 1,
        },
      }));
      triggerSlotFlash(slotLevel);
    }

    if (spell.isConcentration) {
      setConcentrationSpell(spell.name);
    }

    const baseMessage =
      spell.levelIndex === 0
        ? `Cast ${spell.name} (cantrip).`
        : slotLevel === null
        ? `Cast ${spell.name} as a ritual.`
        : `Cast ${spell.name} (${SPELL_LEVELS[slotLevel]?.shortLabel}-level slot).`;
    const replacedConc =
      spell.isConcentration &&
      previousConc &&
      previousConc.toLowerCase() !== spell.name.toLowerCase();
    const fullMessage = replacedConc
      ? `${baseMessage} Dropped ${previousConc}.`
      : baseMessage;

    const stateChanged = slotLevel !== null || spell.isConcentration;
    if (stateChanged) {
      showToast(fullMessage, "Undo", () => {
        setSpellSlots(previousSlots);
        setConcentrationSpell(previousConc);
      });
    } else {
      showToast(fullMessage);
    }
    return true;
  };

  const handleCastAndRoll = (spell: Spell, slotLevel: number | null) => {
    const didCast = handleCastSpell(spell, slotLevel);
    if (!didCast) return;
    setSelectedSpell(null);
    setPendingDiceCast({
      spell,
      castLevel: spell.levelIndex === 0 ? null : slotLevel ?? spell.levelIndex,
      alreadyCast: true,
    });
    setActiveView("dice");
  };

  const handleOpenSpellInTray = (
    spell: Spell,
    castLevel?: number | null
  ) => {
    setSelectedSpell(null);
    setPendingDiceCast({
      spell,
      castLevel:
        spell.levelIndex === 0
          ? null
          : castLevel ?? Math.max(1, spell.levelIndex),
      alreadyCast: false,
    });
    setActiveView("dice");
  };

  // Ring of Spell Storing Handlers
  const ringUsedLevels = useMemo(
    () => getRingUsedLevels(ringSpells),
    [ringSpells]
  );
  const ringRemainingLevels = Math.max(0, RING_MAX_LEVELS - ringUsedLevels);

  const handleStoreRingSpell = (entry: Omit<StoredRingSpell, "id">) => {
    if (ringUsedLevels + entry.castLevel > RING_MAX_LEVELS) {
      showToast("Not enough spell levels left in the Ring of Spell Storing.");
      return;
    }
    const id = `ring-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setRingSpells((prev) => [...prev, { ...entry, id }]);
    showToast(`Stored ${entry.spellName} in Ring of Spell Storing.`);
  };

  const handleQuickStoreInRing = (spell: Spell) => {
    if (spell.levelIndex < 1 || spell.levelIndex > RING_MAX_LEVELS) return;
    if (spell.levelIndex > ringRemainingLevels) {
      showToast("Not enough spell levels left in the Ring of Spell Storing.");
      return;
    }
    handleStoreRingSpell({
      spellName: spell.name,
      castLevel: spell.levelIndex,
      casterName: "",
      saveDC: "",
      attackBonus: "",
      notes: "",
    });
  };

  const handleCastRingSpell = (entryId: string, openInTray = false) => {
    const target = ringSpells.find((s) => s.id === entryId);
    if (!target) return;
    const previousRing = [...ringSpells];
    const previousConc = concentrationSpell;
    const spellObj = catalogByName.get(target.spellName.toLowerCase());

    setRingSpells((prev) => prev.filter((s) => s.id !== entryId));
    if (spellObj?.isConcentration) {
      setConcentrationSpell(spellObj.name);
    }

    const replacedConc =
      spellObj?.isConcentration &&
      previousConc &&
      previousConc.toLowerCase() !== spellObj.name.toLowerCase();
    const message = replacedConc
      ? `Cast ${target.spellName} from the ring. Dropped ${previousConc}.`
      : spellObj?.isConcentration
      ? `Cast ${target.spellName} from the ring (concentrating).`
      : `Cast ${target.spellName} from the ring.`;

    showToast(message, "Undo", () => {
      setRingSpells(previousRing);
      setConcentrationSpell(previousConc);
    });

    if (openInTray && spellObj) {
      setSelectedSpell(null);
      setPendingDiceCast({
        spell: spellObj,
        castLevel: target.castLevel,
        alreadyCast: true,
      });
      setActiveView("dice");
    }
  };

  const handleClearRing = () => {
    const previous = [...ringSpells];
    setRingSpells([]);
    showToast("Cleared Ring of Spell Storing.", "Undo", () => {
      setRingSpells(previous);
    });
  };

  // CSV Upload & Reset
  const handleUploadCsv = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseSpellsCSV(text);
      if (parsed.length === 0) {
        showToast("That CSV didn't contain any recognized 5eTools spell rows.");
        return;
      }
      setCatalog(parsed);
      setIsCustomCatalog(true);
      try {
        localStorage.setItem(CUSTOM_CATALOG_KEY, text);
      } catch {
        // Large CSVs may exceed localStorage quota; keep in session memory
      }
      showToast(`Loaded ${parsed.length} spells from ${file.name}.`);
    } catch {
      showToast("Could not read that CSV file.");
    }
  };

  const handleResetCatalog = () => {
    localStorage.removeItem(CUSTOM_CATALOG_KEY);
    loadBundledCatalog();
    showToast("Restored bundled 5eTools spell catalog.");
  };

  // Cloud Sync Handlers
  const handleSignIn = async () => {
    if (!auth || !cloudSyncAvailable) return;
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      if (isUnauthorizedDomainError(err)) {
        setCloudSyncAvailable(false);
        showToast(
          "Google sign-in is not authorized for this domain. Local auto-save and JSON backup remain active."
        );
        return;
      }
      console.error("Google sign-in failed:", err);
      showToast("Google sign-in was cancelled or blocked.");
    }
  };

  const handleSignOut = async () => {
    if (!auth) return;
    await signOut(auth);
    showToast("Signed out. Local auto-save remains active.");
  };

  const handleSaveCloud = async () => {
    if (!authUser) return;
    setIsSyncing(true);
    try {
      await saveCloudGrimoire(authUser.uid, {
        knownSpellNames,
        rolledSpellNames,
        ringSpells,
        spellSlots,
        sorcery,
        concentrationSpell,
        rollHistory,
        config,
        sheet,
        updatedAt: new Date().toISOString(),
      });
      const nowLabel = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      setLastSyncedLabel(nowLabel);
      showToast("Saved to Google Cloud.");
    } catch (err) {
      console.error("Cloud save failed:", err);
      showToast("Cloud save failed. Check your connection and try again.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleLoadCloud = async () => {
    if (!authUser) return;
    setIsSyncing(true);
    try {
      const cloudSave = await loadCloudGrimoire(authUser.uid);
      if (!cloudSave) {
        showToast("No cloud save found yet. Save first to create one.");
        return;
      }
      setKnownSpellNames(cloudSave.knownSpellNames);
      setRolledSpellNames(cloudSave.rolledSpellNames);
      setRingSpells(cloudSave.ringSpells);
      setSpellSlots(cloudSave.spellSlots);
      setSorcery(cloudSave.sorcery);
      setConcentrationSpell(cloudSave.concentrationSpell);
      setRollHistory(cloudSave.rollHistory);
      setConfig(cloudSave.config);
      setSheet(cloudSave.sheet);
      setShortfalls([]);
      const ts = new Date(cloudSave.updatedAt);
      setLastSyncedLabel(
        Number.isNaN(ts.getTime())
          ? "Synced"
          : ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      );
      showToast("Loaded from Google Cloud.");
    } catch (err) {
      console.error("Cloud load failed:", err);
      showToast("Could not load cloud save.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleImportLegacyCloud = () => {
    if (!legacyCloudSpells || legacyCloudSpells.length === 0) return;
    const existingLower = new Set(knownSpellNames.map((n) => n.toLowerCase()));
    const toAdd = legacyCloudSpells.filter(
      (name) => !existingLower.has(name.toLowerCase())
    );
    if (toAdd.length === 0) {
      showToast("All legacy locked spells are already in your Known Spells.");
      return;
    }
    setKnownSpellNames((prev) => [...prev, ...toAdd]);
    showToast(
      `Imported ${toAdd.length} locked spell${
        toAdd.length === 1 ? "" : "s"
      } from your previous save.`
    );
  };

  // JSON Export & Import
  const handleExportJson = () => {
    const snapshot: GrimoireSnapshot = {
      knownSpellNames,
      rolledSpellNames,
      ringSpells,
      spellSlots,
      sorcery,
      concentrationSpell,
      rollHistory,
      config,
      sheet,
      updatedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `spell-randomizer-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Downloaded JSON backup.");
  };

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const validated = validateImportPayload(parsed);
      if (!validated) {
        showToast("That file is not a valid backup.");
        return;
      }
      setKnownSpellNames(validated.knownSpellNames);
      setRolledSpellNames(validated.rolledSpellNames);
      setRingSpells(validated.ringSpells);
      setSpellSlots(validated.spellSlots);
      setSorcery(validated.sorcery);
      setConcentrationSpell(validated.concentrationSpell);
      setRollHistory(validated.rollHistory);
      setConfig(validated.config);
      setSheet(validated.sheet);
      setShortfalls([]);
      showToast("Restored backup from JSON.");
    } catch {
      showToast("Could not parse that JSON backup file.");
    }
  };

  const selectedIsKnown = selectedSpell
    ? knownSpellNames.some(
        (n) => n.toLowerCase() === selectedSpell.name.toLowerCase()
      )
    : false;
  const selectedIsRolled = selectedSpell
    ? rolledSpellNames.some(
        (n) => n.toLowerCase() === selectedSpell.name.toLowerCase()
      )
    : false;

  return (
    <div className="min-h-screen bg-paper dark:bg-obsidian text-ink dark:text-parchment flex flex-col">
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onRollAll={handleRollAll}
        theme={theme}
        onToggleTheme={() =>
          setTheme((prev) => (prev === "dark" ? "light" : "dark"))
        }
        cloudSyncAvailable={cloudSyncAvailable}
        authUser={authUser}
        isSyncing={isSyncing}
        lastSyncedLabel={lastSyncedLabel}
        hasLegacyCloudSave={Boolean(
          legacyCloudSpells && legacyCloudSpells.length > 0
        )}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onSaveCloud={handleSaveCloud}
        onLoadCloud={handleLoadCloud}
        onImportLegacyCloud={handleImportLegacyCloud}
        onExportJson={handleExportJson}
        onImportJson={handleImportJson}
        poolCount={eligiblePool.length}
        ringUsedLevels={ringUsedLevels}
      />

      <main className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 py-8 sm:py-10">
        {isCatalogLoading ? (
          <div className="space-y-6 py-8" aria-busy="true">
            <div className="h-9 w-64 rounded bg-linen dark:bg-soot animate-pulse" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-24 rounded-lg border border-limestone dark:border-charcoal-border bg-linen/50 dark:bg-soot/60 animate-pulse"
                />
              ))}
            </div>
          </div>
        ) : catalogError ? (
          <div className="max-w-lg mx-auto my-12 p-6 rounded-lg border border-limestone dark:border-charcoal-border bg-linen dark:bg-soot space-y-4">
            <h2 className="font-serif text-xl font-semibold">
              Spell Catalog Unavailable
            </h2>
            <p className="text-sm text-ink-muted dark:text-ash leading-relaxed">
              {catalogError}
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={loadBundledCatalog}
                className="h-10 px-4 rounded-md bg-lapis text-white hover:bg-blue-800 dark:bg-lapis-dark dark:text-obsidian text-sm font-medium transition-colors"
              >
                Retry Loading
              </button>
              <button
                type="button"
                onClick={() => setActiveView("rules")}
                className="h-10 px-4 rounded-md border border-limestone dark:border-charcoal-border text-sm font-medium hover:bg-paper dark:hover:bg-obsidian transition-colors"
              >
                Upload Custom CSV
              </button>
            </div>
          </div>
        ) : (
          <>
            <WorkspaceSubNav
              activeView={activeView}
              onSelectView={setActiveView}
              poolCount={eligiblePool.length}
              ringUsedLevels={ringUsedLevels}
            />

            {activeView === "sheet" && (
              <SheetView
                sheet={sheet}
                casterLevel={config.casterLevel}
                concentrationSpell={concentrationSpell}
                concentrationSpellObj={concentrationSpellObj}
                onUpdateSheet={setSheet}
                onChangeLevel={handleChangeLevelFromSheet}
                onQuickRoll={handleQuickRoll}
                onDropConcentration={handleDropConcentration}
                onOpenSpell={setSelectedSpell}
                onLongRest={handleLongRest}
              />
            )}

            {activeView === "spellbook" && (
              <SpellbookView
                catalog={catalog}
                knownSpells={knownSpells}
                rolledSpells={rolledSpells}
                eligiblePoolCount={eligiblePool.length}
                config={config}
                shortfalls={shortfalls}
                slotState={spellSlots}
                sorcery={sorcery}
                concentrationSpell={concentrationSpell}
                conSaveBonus={derivedSheetStats.saveBonuses.con}
                warCaster={sheet.warCaster}
                needsHpRest={needsHpRest}
                rollHistory={rollHistory}
                lastSlotFlash={lastSlotFlash}
                onRollAll={handleRollAll}
                onClearRolled={handleClearRolled}
                onRerollSingle={handleRerollSingle}
                onToggleKnown={handleToggleKnown}
                onAddKnownSpell={handleAddKnownSpell}
                onOpenSpell={setSelectedSpell}
                onOpenRules={() => setActiveView("rules")}
                onOpenMetamagic={() => setActiveView("metamagic")}
                onCastSpell={handleCastSpell}
                onCastAndRoll={handleCastAndRoll}
                onExpendSlot={handleExpendSlot}
                onRecoverSlot={handleRecoverSlot}
                onSetCustomMaxSlot={handleSetCustomMaxSlot}
                onResetSlotDefaults={handleResetSlotDefaults}
                onSpendSorceryPoints={handleSpendSorceryPoints}
                onRegainSorceryPoints={handleRegainSorceryPoints}
                onLongRest={handleLongRest}
                onDropConcentration={handleDropConcentration}
                onConcentrationCheck={handleConcentrationCheckFromSpellbook}
                onRestoreRollHistory={handleRestoreRollHistory}
                onClearRollHistory={handleClearRollHistory}
              />
            )}

            {activeView === "metamagic" && (
              <MetamagicView
                casterLevel={config.casterLevel}
                slotState={spellSlots}
                sorcery={sorcery}
                concentrationSpell={concentrationSpell}
                needsHpRest={needsHpRest}
                onSpendSorceryPoints={handleSpendSorceryPoints}
                onRegainSorceryPoints={handleRegainSorceryPoints}
                onSetCustomMaxSorcery={handleSetCustomMaxSorcery}
                onResetSorceryDefaults={handleResetSorceryDefaults}
                onRestoreSorcery={handleRestoreSorcery}
                onLongRest={handleLongRest}
                onToggleKnownMetamagic={handleToggleKnownMetamagic}
                onConvertSlotToSorcery={handleConvertSlotToSorcery}
                onCreateSlotFromSorcery={handleCreateSlotFromSorcery}
              />
            )}

            {(diceMounted || activeView === "dice") && (
              <div
                className={activeView === "dice" ? undefined : "hidden"}
                aria-hidden={activeView !== "dice"}
              >
                <DiceRollerView
                  isActive={activeView === "dice"}
                  catalog={catalog}
                  knownSpells={knownSpells}
                  rolledSpells={rolledSpells}
                  casterLevel={config.casterLevel}
                  slotState={spellSlots}
                  sheet={sheet}
                  onUpdateSheet={setSheet}
                  onOpenSheet={() => setActiveView("sheet")}
                  concentrationSpell={concentrationSpell}
                  onDropConcentration={handleDropConcentration}
                  onResolveDeathSave={handleResolveDeathSave}
                  initialCastHandoff={pendingDiceCast}
                  onClearInitialCastHandoff={() => setPendingDiceCast(null)}
                  initialQuickRollHandoff={pendingQuickRoll}
                  onClearInitialQuickRollHandoff={() => setPendingQuickRoll(null)}
                  onCastSpell={handleCastSpell}
                  onOpenSpell={setSelectedSpell}
                />
              </div>
            )}

            {activeView === "ring" && (
              <RingOfSpellStoringView
                catalog={catalog}
                knownSpells={knownSpells}
                rolledSpells={rolledSpells}
                ringSpells={ringSpells}
                onStoreSpell={handleStoreRingSpell}
                onCastStoredSpell={(entryId) => handleCastRingSpell(entryId, false)}
                onCastAndRollStoredSpell={(entryId) =>
                  handleCastRingSpell(entryId, true)
                }
                onClearRing={handleClearRing}
                onOpenSpell={setSelectedSpell}
              />
            )}

            {activeView === "rules" && (
              <RulesView
                config={config}
                catalog={catalog}
                eligiblePool={eligiblePool}
                knownSpellNames={knownSpellNames}
                isCustomCatalog={isCustomCatalog}
                onUpdateConfig={setConfig}
                onUploadCsv={handleUploadCsv}
                onResetCatalog={handleResetCatalog}
              />
            )}

            {activeView === "pool" && (
              <SpellPoolView
                eligiblePool={eligiblePool}
                knownSpellNames={knownSpellNames}
                config={config}
                onOpenSpell={setSelectedSpell}
                onToggleKnown={handleToggleKnown}
              />
            )}
          </>
        )}
      </main>

      <footer className="border-t border-limestone dark:border-charcoal-border py-5 px-4 sm:px-6">
        <div className="max-w-[1320px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-ink-muted dark:text-ash">
          <p>D&amp;D 5e Spell Randomizer</p>
          <p className="font-mono tabular-nums">
            {catalog.length} spells loaded ·{" "}
            {authUser ? "Cloud Sync Ready" : "Saved Locally"}
            {aiAvailable === false && (
              <span className="opacity-70"> · AI features unavailable</span>
            )}
          </p>
        </div>
      </footer>

      <SpellReaderModal
        spell={selectedSpell}
        isKnown={selectedIsKnown}
        isRolled={selectedIsRolled}
        ringRemainingLevels={ringRemainingLevels}
        casterLevel={config.casterLevel}
        canRitualCast={config.canRitualCast}
        slotState={spellSlots}
        concentrationSpell={concentrationSpell}
        onClose={() => setSelectedSpell(null)}
        onToggleKnown={handleToggleKnown}
        onReroll={handleRerollSingle}
        onQuickStoreInRing={handleQuickStoreInRing}
        onCastSpell={handleCastSpell}
        onCastAndRoll={handleCastAndRoll}
        onSetConcentration={handleSetConcentration}
        onRollSpellInTray={handleOpenSpellInTray}
      />

      <RulesAssistantDrawer
        catalog={catalog}
        knownSpells={knownSpells}
        rolledSpells={rolledSpells}
        ringSpells={ringSpells}
        config={config}
        slotState={spellSlots}
        sorcery={sorcery}
        concentrationSpell={concentrationSpell}
        activeView={activeView}
        openSpell={selectedSpell}
      />

      {/* Non-intrusive Toast Notification */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className={`fixed right-5 z-50 max-w-sm rounded-lg border border-limestone dark:border-charcoal-border bg-ink text-paper dark:bg-parchment dark:text-obsidian shadow-xl px-4 py-3 flex items-center gap-3 text-sm animate-toast-in ${
            aiAvailable === true ? "bottom-16 sm:bottom-18" : "bottom-5"
          }`}
        >
          <span className="flex-1 leading-snug">{toast.text}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
              className="font-semibold underline underline-offset-2 whitespace-nowrap"
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
