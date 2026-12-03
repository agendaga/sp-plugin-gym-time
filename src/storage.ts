import {
  DEFAULT_EXERCISES,
  ParseError,
  parseExerciseDef,
  parseProfile,
  parseUserSettings,
  parseWorkoutPlan,
  parseWorkoutSplit,
  type ExerciseDef,
  type Profile,
  type UserSettings,
  type WorkoutPlan,
  type WorkoutSplit,
} from './domain.js';
import { PluginAPI, snack } from './plugin.js';
import { DEFAULT_PROFILE, state } from './state.js';

const EX_PREFIX = 'ex:';
const PLAN_PREFIX = 'plan:';
const PROFILE_PREFIX = 'profile:';
const SPLIT_PREFIX = 'split:';
const SETTINGS_PREFIX = 'settings:';

function exKey(id: string): string {
  return EX_PREFIX + id;
}

function profileKey(profileId: string): string {
  return PROFILE_PREFIX + profileId;
}

function planKey(id: string, profileId: string): string {
  return recordPrefix(PLAN_PREFIX, profileId) + id;
}

function splitKeyPrefix(profileId: string): string {
  return `${SPLIT_PREFIX}${profileId}:`;
}

function splitKey(profileId: string, splitId: string): string {
  return `${splitKeyPrefix(profileId)}${splitId}`;
}

function settingsKey(profileId: string): string {
  return `${SETTINGS_PREFIX}${profileId}`;
}

function recordPrefix(kind: string, profileId: string): string {
  return profileId === DEFAULT_PROFILE ? kind : `user:${profileId}:${kind}`;
}

export interface ProfileRecordKeys {
  profile: string;
  plans: string;
  legacyExercises: string | null;
  splits: string;
  settings: string;
}

export function profileRecordKeys(profileId: string): ProfileRecordKeys {
  return {
    profile: profileKey(profileId),
    plans: recordPrefix(PLAN_PREFIX, profileId),
    legacyExercises: profileId === DEFAULT_PROFILE ? null : recordPrefix(EX_PREFIX, profileId),
    splits: splitKeyPrefix(profileId),
    settings: settingsKey(profileId),
  };
}

export function isProfileRecordKey(key: string, profileId: string): boolean {
  const keys = profileRecordKeys(profileId);
  return key === keys.profile ||
    key.startsWith(keys.plans) ||
    (keys.legacyExercises !== null && key.startsWith(keys.legacyExercises)) ||
    key === keys.settings ||
    key.startsWith(keys.splits);
}

export function dayKey(a: WorkoutPlan): string {
  return a.day + a.id;
}

interface LegacyExerciseMigration {
  exercise: ExerciseDef;
  sharedKey: string;
}

interface StoreReadResult {
  profiles: Profile[];
  store: typeof state.store;
  unit: 'kg' | 'lb';
  unreadable: number;
  legacyMigrations: LegacyExerciseMigration[];
}

export async function loadStore(profileId = state.activeProfile): Promise<number> {
  if (typeof PluginAPI.listSyncedDataKeys !== 'function') {
    state.storageSupported = false;
    return 0;
  }
  const { profiles, store, unit, unreadable, legacyMigrations } = await readStore(profileId);
  await migrateLegacyProfileExercises(legacyMigrations);
  state.profiles = profiles;
  state.store = store;
  state.unit = unit;
  if (unreadable > 0) {
    snack(`Skipped ${unreadable} unreadable synced record(s)`, 'WARNING');
  }
  return unreadable;
}

async function readStore(profileId: string): Promise<StoreReadResult> {
  const exercises: ExerciseDef[] = [];
  const plans: WorkoutPlan[] = [];
  const loadedSplits: WorkoutSplit[] = [];
  const loadedProfiles: Profile[] = [];
  const legacyMigrations: LegacyExerciseMigration[] = [];
  let loadedUnit: 'kg' | 'lb' = 'kg';
  const profileKeys = profileRecordKeys(profileId);
  const keys = await PluginAPI.listSyncedDataKeys();
  const sharedExerciseKeys = new Set(keys.filter((key) => key.startsWith(EX_PREFIX)));
  let unreadable = 0;
  const matchingKeys = keys.filter((key) =>
    key.startsWith(PROFILE_PREFIX) ||
    key.startsWith(EX_PREFIX) ||
    /^user:[\w-]+:ex:.+$/.test(key) ||
    key.startsWith(profileKeys.plans) ||
    key.startsWith(profileKeys.splits) ||
    key === profileKeys.settings);
  const records = await Promise.all(matchingKeys.map(async (key) => ({
    key,
    raw: await PluginAPI.loadSyncedData(key),
  })));
  for (const { key, raw } of records) {
    const isProfile = key.startsWith(PROFILE_PREFIX);
    const isSharedExercise = key.startsWith(EX_PREFIX);
    const isLegacyProfileExercise = /^user:[\w-]+:ex:.+$/.test(key);
    const isExercise = isSharedExercise || isLegacyProfileExercise;
    const isPlan = key.startsWith(profileKeys.plans);
    const isSplit = key.startsWith(profileKeys.splits);
    const isSettings = key === profileKeys.settings;
    if (!isProfile && !isExercise && !isPlan && !isSplit && !isSettings) continue;
    if (raw === null || raw === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      unreadable++;
      continue;
    }
    if (isExercise) {
      let exercise: ExerciseDef;
      try {
        exercise = parseExerciseDef(parsed);
      } catch {
        unreadable++;
        continue;
      }
      if (isSharedExercise ? key !== exKey(exercise.id) : !key.endsWith(`:ex:${exercise.id}`)) {
        unreadable++;
        continue;
      }
      const sharedKey = EX_PREFIX + exercise.id;
      if (isLegacyProfileExercise && !sharedExerciseKeys.has(sharedKey)) {
        legacyMigrations.push({ exercise, sharedKey });
        sharedExerciseKeys.add(sharedKey);
      }
      const index = exercises.findIndex((item) => item.id === exercise.id);
      if (isSharedExercise || index < 0) {
        if (index >= 0) exercises[index] = exercise;
        else exercises.push(exercise);
      }
      continue;
    }
    try {
      if (isProfile) {
        const profile = parseProfile(parsed);
        if (key !== profileKey(profile.id)) throw new ParseError('User key does not match');
        loadedProfiles.push(profile);
      } else if (isPlan) {
        const plan = parseWorkoutPlan(parsed);
        if (key !== planKey(plan.id, profileId)) throw new ParseError('Plan key does not match');
        plans.push(plan);
      } else if (isSplit) {
        const split = parseWorkoutSplit(parsed);
        if (key !== splitKey(profileId, split.id)) throw new ParseError('Split key does not match');
        loadedSplits.push(split);
      } else if (isSettings) {
        loadedUnit = parseUserSettings(parsed).unit;
      }
    } catch {
      unreadable++;
    }
  }
  plans.sort((a, b) => dayKey(b).localeCompare(dayKey(a)));
  const defaultProfile = loadedProfiles.find((profile) => profile.id === DEFAULT_PROFILE);
  const profiles = [defaultProfile ?? { id: DEFAULT_PROFILE, name: 'My workouts' },
    ...loadedProfiles.filter((profile) => profile.id !== DEFAULT_PROFILE)];
  const store = { exercises, plans, splits: loadedSplits };
  return { profiles, store, unit: loadedUnit, unreadable, legacyMigrations };
}

async function migrateLegacyProfileExercises(migrations: LegacyExerciseMigration[]): Promise<void> {
  await Promise.all(migrations.map(({ exercise, sharedKey }) =>
    PluginAPI.persistDataSynced(JSON.stringify(exercise), sharedKey)));
}

export async function saveExercise(def: ExerciseDef): Promise<void> {
  await PluginAPI.persistDataSynced(JSON.stringify(def), exKey(def.id));
}

export async function deleteExercise(id: string): Promise<void> {
  await PluginAPI.persistDataSynced('', exKey(id));
}

export async function savePlan(plan: WorkoutPlan, profileId: string): Promise<void> {
  await PluginAPI.persistDataSynced(JSON.stringify(plan), planKey(plan.id, profileId));
}

export async function saveSplit(split: WorkoutSplit, profileId: string): Promise<void> {
  await PluginAPI.persistDataSynced(JSON.stringify(split), splitKey(profileId, split.id));
}

export async function saveProfile(profile: Profile): Promise<void> {
  await PluginAPI.persistDataSynced(JSON.stringify(profile), profileKey(profile.id));
}

export async function saveUserSettings(profileId: string, settings: UserSettings): Promise<void> {
  await PluginAPI.persistDataSynced(JSON.stringify(settings), settingsKey(profileId));
}

export async function deletePlanRecord(planId: string, profileId: string): Promise<void> {
  await PluginAPI.persistDataSynced('', planKey(planId, profileId));
}

export async function deleteSplitRecord(id: string, profileId: string): Promise<void> {
  await PluginAPI.persistDataSynced('', splitKey(profileId, id));
}

export async function deleteUserRecords(profileId: string): Promise<void> {
  const keys = await PluginAPI.listSyncedDataKeys();
  const profileRecord = profileKey(profileId);
  const profilePresent = keys.includes(profileRecord);
  const dataKeys = keys.filter((key) => key !== profileRecord && isProfileRecordKey(key, profileId));
  const results = await Promise.allSettled(dataKeys.map((key) => PluginAPI.persistDataSynced('', key)));
  const failures = results.filter((result) => result.status === 'rejected').length;
  if (failures > 0) {
    throw new Error(
      `Failed to delete ${failures} of ${dataKeys.length} user data record(s); the profile was kept. Please retry.`,
    );
  }
  if (profilePresent) await PluginAPI.persistDataSynced('', profileRecord);
}

export async function seedDefaults(): Promise<void> {
  // Deleted-everything is the one edge: reopening re-seeds the defaults.
  if (state.store.exercises.length === 0) {
    for (const def of DEFAULT_EXERCISES) {
      await saveExercise(def);
    }
    state.store.exercises = [...DEFAULT_EXERCISES];
  }
}
