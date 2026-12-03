import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import {
  DEFAULT_RIR,
  ParseError,
  assessProgress,
  bestSetOf,
  completedSessionsOfPlan,
  generatePlan,
  nextTarget,
  parseExerciseDef,
  parseLoggedSet,
  parseProfile,
  parseUserSettings,
  parseWorkoutSplit,
  parseWorkoutPlan,
  sessionOrm,
  setOrm,
  weightForOrm,
  type ExerciseDef,
  type LoggedSet,
  type SessionRecord,
  type WorkoutPlan,
} from './domain.js';

const EX: ExerciseDef = {
  id: 'bench-press',
  name: 'Bench Press',
  muscleGroup: 'Chest',
  overloadPct: 2.5,
  targetRepMin: 8,
  targetRepMax: 12,
  targetSets: 3,
  startWeight: 50,
};

function session(
  exerciseId: string,
  day: string,
  sets: Array<[reps: number, weight: number, rir?: number]>,
): SessionRecord {
  return {
    planId: 'p1',
    day,
    exerciseId,
    sets: sets.map(([reps, weight, rir]): LoggedSet => ({ reps, weight, rir: rir ?? DEFAULT_RIR })),
  };
}

test('range progression adds reps until the configured maximum', () => {
  const sessions = [session('bench-press', '2026-11-20', [[8, 50], [8, 50], [8, 50]])];
  // Best set ORM 50·9^0.10 = 62.2865, ×1.025 = 63.8437, inverted for the
  // next 9 reps at RIR 1 (÷ 10^0.10) = 50.71 → 50.5 kg.
  assert.deepEqual(nextTarget(EX, sessions), { targetReps: 9, weight: 50.5 });
});

test('range cap resets to minimum after a successful maximum session', () => {
  const range: ExerciseDef = { ...EX, targetRepMin: 8, targetRepMax: 10 };
  const one = session('bench-press', '2026-11-18', [[8, 50], [8, 50], [8, 50]]);
  const two = session('bench-press', '2026-11-19', [[9, 50], [9, 50], [9, 50]]);
  const three = session('bench-press', '2026-11-20', [[10, 50], [10, 50], [10, 50]]);
  // Every target inverts through the same Lombardi curve now: one extra
  // effective rep buys (n+1)^0.10 / n^0.10, about 1% at 8-10 reps, so the
  // 2.5% overload bump is no longer fully cancelled and the load creeps up.
  assert.deepEqual(nextTarget(range, [one]), { targetReps: 9, weight: 50.5 });
  assert.deepEqual(nextTarget(range, [one, two]), { targetReps: 10, weight: 51 });
  // Reset step, exactly: best set ORM 50·11^0.10 = 63.5491, times the
  // overload (×1.025) = 65.1378, inverted for 8 reps at RIR 1 (÷ 9^0.10) =
  // 52.285 → rounded to 52.5 kg.
  assert.deepEqual(nextTarget(range, [one, two, three]), { targetReps: 8, weight: 52.5 });
});

test('rep reset re-inverts the Lombardi ORM at the lower rep target', () => {
  const range: ExerciseDef = { ...EX, targetRepMin: 8, targetRepMax: 12 };
  const sessions = [
    session('bench-press', '2026-11-16', [[8, 50], [8, 50], [8, 50]]),
    session('bench-press', '2026-11-17', [[9, 50], [9, 50], [9, 50]]),
    session('bench-press', '2026-11-18', [[10, 50], [10, 50], [10, 50]]),
    session('bench-press', '2026-11-19', [[11, 54.5], [11, 54.5], [11, 54.5]]),
    session('bench-press', '2026-11-20', [[12, 55.5], [12, 55.5], [12, 55.5]]),
  ];
  // The final best set ORM is 55.5·13^0.10 = 71.7278. The 2.5% increase,
  // inverted for 8 reps at RIR 1 (÷ 9^0.10), lands on 59.0 kg.
  assert.deepEqual(nextTarget(range, sessions), { targetReps: 8, weight: 59 });
});

test('a failed session keeps target reps and still applies the overload percent', () => {
  // The overload target is per completed workout: even though the session
  // fails (min reps 7 < 8), the next load is the session's best-set ORM
  // (55·9^0.10 = 68.5152) ×1.025 = 70.2281, inverted for the held 8 reps.
  // Best set and prescription share effective reps 9, so the inversion
  // cancels the bump exactly: 55·1.025 = 56.375 → 56.5 kg.
  const sessions = [session('bench-press', '2026-11-20', [[7, 55], [8, 55], [8, 55]])];
  assert.deepEqual(nextTarget(EX, sessions), { targetReps: 8, weight: 56.5 });
});

test('no sessions return the base range and start weight', () => {
  assert.deepEqual(nextTarget(EX, []), { targetReps: 8, weight: 50 });
});

test('the next load follows latest ORM even when it is below the lifted weight', () => {
  // A failed 7-rep set at RIR 0 estimates an ORM of 121.48 kg. The next
  // target is 124.52 kg, which inverts to 100.0 kg for 8 reps at RIR 1.
  const sessions = [session('bench-press', '2026-11-20', [[7, 100, 0]])];
  const next = nextTarget(EX, sessions);
  assert.equal(next.targetReps, 8);
  assert.equal(next.weight, 100);
});

test('logged sets default to RIR 1 when the field is missing', () => {
  assert.equal(parseLoggedSet({ reps: 8, weight: 50 }).rir, DEFAULT_RIR);
  assert.equal(parseLoggedSet({ reps: 8, weight: 50, rir: 3 }).rir, 3);
  const plan = parseWorkoutPlan({
    id: 'p1',
    day: '2026-11-20',
    exercises: [{
      exerciseId: 'bench-press',
      targetReps: 8,
      targetSets: 3,
      weight: 50,
      loggedSets: [{ reps: 8, weight: 50 }],
      isComplete: false,
    }],
  });
  assert.equal(plan.exercises[0]!.loggedSets[0]!.rir, DEFAULT_RIR);
});

test('RIR boundaries: 0 and 10 are valid, everything else is rejected', () => {
  assert.equal(parseLoggedSet({ reps: 8, weight: 50, rir: 0 }).rir, 0);
  assert.equal(parseLoggedSet({ reps: 8, weight: 50, rir: 10 }).rir, 10);
  assert.throws(() => parseLoggedSet({ reps: 8, weight: 50, rir: -1 }), ParseError);
  assert.throws(() => parseLoggedSet({ reps: 8, weight: 50, rir: 11 }), ParseError);
  assert.throws(() => parseLoggedSet({ reps: 8, weight: 50, rir: 1.5 }), ParseError);
  assert.throws(() => parseLoggedSet({ reps: 8, weight: 50, rir: '2' }), ParseError);
});

test('Lombardi ORM applies at every rep count', () => {
  // Lombardi: weight * reps^0.10 (vcalc.com/wiki/lombardi-one-1-rep-maximum),
  // extended with RIR as reps + rir. One curve everywhere: estimates move
  // continuously with reps, so no rep range sits on a formula seam.
  assert.equal(setOrm({ reps: 3, weight: 100, rir: 0 }), 100 * Math.pow(3, 0.10));
  assert.equal(setOrm({ reps: 9, weight: 100, rir: 5 }), 100 * Math.pow(14, 0.10));
  assert.equal(setOrm({ reps: 12, weight: 100, rir: 2 }), 100 * Math.pow(14, 0.10));
  // More reps at the same weight never read as less strength.
  assert.ok(setOrm({ reps: 10, weight: 65, rir: 0 }) > setOrm({ reps: 9, weight: 65, rir: 0 }));
});

test('session ORM is its highest-ORM set', () => {
  const sets: LoggedSet[] = [
    { reps: 8, weight: 80, rir: 0 },
    { reps: 6, weight: 100, rir: 2 },
  ];
  // 80·8^0.10 = 98.49 vs 100·8^0.10 = 123.11 (same effective reps 8).
  assert.equal(sessionOrm(sets), 100 * Math.pow(8, 0.10));
  assert.equal(sessionOrm([]), 0);
});

test('bestSetOf returns null for empty input', () => {
  assert.equal(bestSetOf([]), null);
});

test('bestSetOf picks the highest-ORM set across a mixed list', () => {
  const low: LoggedSet = { reps: 5, weight: 80, rir: 3 };
  const high: LoggedSet = { reps: 8, weight: 100, rir: 1 };
  const sets: LoggedSet[] = [low, { reps: 10, weight: 60, rir: 0 }, high];
  assert.equal(bestSetOf(sets), high);
});

test('bestSetOf keeps the first set on a tie', () => {
  const first: LoggedSet = { reps: 9, weight: 65, rir: 1 };
  const tied: LoggedSet = { reps: 10, weight: 65, rir: 0 };
  assert.equal(bestSetOf([first, tied]), first);
});

test('weightForOrm inverts the Lombardi estimator at default RIR', () => {
  // An effective-reps inversion: 130 ÷ 10^0.10.
  assert.equal(weightForOrm(130, 9), 103.5);
  // Round-trips: inverting a set's own ORM at its reps returns its weight.
  assert.equal(weightForOrm(setOrm({ reps: 9, weight: 97.5, rir: 1 }), 9), 97.5);
  assert.equal(weightForOrm(setOrm({ reps: 12, weight: 100, rir: 1 }), 12), 100);
  // Results snap to the nearest 0.5 kg.
  assert.equal(weightForOrm(100, 1), 93.5);
});

test('range fields migrate legacy repTarget with a 15 maximum', () => {
  const parsed = parseExerciseDef({
    id: 'legacy',
    name: 'Legacy',
    muscleGroup: '',
    overloadPct: 2.5,
    repTarget: 8,
    targetSets: 3,
    startWeight: 40,
  });
  assert.deepEqual(
    { targetRepMin: parsed.targetRepMin, targetRepMax: parsed.targetRepMax },
    { targetRepMin: 8, targetRepMax: 15 },
  );
});

test('range validation rejects invalid bounds', () => {
  assert.throws(() => parseExerciseDef({ ...EX, targetRepMin: 0 }), ParseError);
  assert.throws(() => parseExerciseDef({ ...EX, targetRepMin: 11, targetRepMax: 10 }), ParseError);
  assert.throws(() => parseExerciseDef({ ...EX, targetRepMax: 101 }), ParseError);
  assert.throws(() => parseExerciseDef({ ...EX, targetRepMin: 8.5 }), ParseError);
});

test('recorded sets have a safety limit instead of a 15 progression cap', () => {
  assert.equal(parseLoggedSet({ reps: 100, weight: 50 }).reps, 100);
  assert.throws(() => parseLoggedSet({ reps: 1001, weight: 50 }), ParseError);
});

test('parse rejects invalid workout data', () => {
  assert.throws(() => parseExerciseDef({ ...EX, overloadPct: 'lots' }), ParseError);
  assert.throws(() => parseLoggedSet({ reps: 0, weight: 50 }), ParseError);
  assert.throws(() => parseWorkoutPlan({ id: 'p1', day: '20-11-2026', exercises: [] }), ParseError);
});

test('completed-only assessment ignores incomplete plans', () => {
  const plan: WorkoutPlan = {
    id: 'p1',
    day: '2026-11-20',
    exercises: [{
      exerciseId: 'bench-press',
      targetReps: 8,
      targetSets: 3,
      weight: 50,
      loggedSets: [{ reps: 10, weight: 60, rir: 1 }],
      isComplete: false,
    }],
  };
  assert.deepEqual(completedSessionsOfPlan(plan), []);
  assert.equal(assessProgress('bench-press', [plan]).sessions.length, 0);
});

test('best set and ORM come from completed sessions only', () => {
  const done: WorkoutPlan = {
    id: 'p1',
    day: '2026-11-20',
    exercises: [{
      exerciseId: 'bench-press',
      targetReps: 8,
      targetSets: 3,
      weight: 50,
      loggedSets: [{ reps: 8, weight: 50, rir: 1 }],
      isComplete: true,
    }],
  };
  const incomplete: WorkoutPlan = {
    id: 'p2',
    day: '2026-11-21',
    exercises: [{
      exerciseId: 'bench-press',
      targetReps: 8,
      targetSets: 3,
      weight: 50,
      loggedSets: [{ reps: 12, weight: 90, rir: 0 }],
      isComplete: false,
    }],
  };
  const a = assessProgress('bench-press', [done, incomplete]);
  assert.equal(a.sessions.length, 1);
  assert.equal(a.bestSet, done.exercises[0]!.loggedSets[0]!);
  assert.equal(setOrm(a.bestSet!), 50 * Math.pow(9, 0.10));
});

test('generatePlan uses range targets and base weight without sessions', () => {
  const next = generatePlan([EX], [], '2026-11-22');
  assert.equal(next.exercises[0]!.targetReps, 8);
  assert.equal(next.exercises[0]!.weight, 50);
  assert.equal(next.exercises[0]!.loggedSets.length, 0);
  assert.equal(next.exercises[0]!.isComplete, false);
});

test('per-user record parsers reject null, arrays, and values of the wrong type', () => {
  const parsers = [parseProfile, parseWorkoutSplit, parseUserSettings];
  for (const parse of parsers) {
    for (const raw of [null, [], 'record', 42]) {
      assert.throws(() => parse(raw), ParseError);
    }
  }
});

test('profile parsing trims a non-empty name and preserves its id', () => {
  assert.deepEqual(parseProfile({ id: 'profile-1', name: '  Sam  ' }), {
    id: 'profile-1',
    name: 'Sam',
  });
});

test('profile parsing rejects missing, empty, or invalid required fields', () => {
  for (const raw of [
    { name: 'Sam' },
    { id: '', name: 'Sam' },
    { id: 'profile/1', name: 'Sam' },
    { id: 'profile-1' },
    { id: 'profile-1', name: '' },
    { id: 'profile-1', name: ' \t ' },
  ]) {
    assert.throws(() => parseProfile(raw), ParseError);
  }
});

test('workout split parsing trims its name and deduplicates exercise ids', () => {
  assert.deepEqual(
    parseWorkoutSplit({
      id: 'split-1',
      name: '  Push day  ',
      exerciseIds: ['squat', 'bench-press', 'squat'],
    }),
    {
      id: 'split-1',
      name: 'Push day',
      exerciseIds: ['squat', 'bench-press'],
    },
  );
});

test('workout split parsing rejects invalid fields and exercise ids', () => {
  for (const raw of [
    { name: 'Push day', exerciseIds: [] },
    { id: '', name: 'Push day', exerciseIds: [] },
    { id: 'split/1', name: 'Push day', exerciseIds: [] },
    { id: 'split-1', exerciseIds: [] },
    { id: 'split-1', name: '', exerciseIds: [] },
    { id: 'split-1', name: 'Push day' },
    { id: 'split-1', name: 'Push day', exerciseIds: 'squat' },
    { id: 'split-1', name: 'Push day', exerciseIds: [1] },
    { id: 'split-1', name: 'Push day', exerciseIds: [''] },
    { id: 'split-1', name: 'Push day', exerciseIds: [' \t '] },
  ]) {
    assert.throws(() => parseWorkoutSplit(raw), ParseError);
  }
});

test('user settings accept only kg and lb', () => {
  assert.deepEqual(parseUserSettings({ unit: 'kg' }), { unit: 'kg' });
  assert.deepEqual(parseUserSettings({ unit: 'lb' }), { unit: 'lb' });
  for (const raw of [{}, { unit: 'KG' }, { unit: 'oz' }, { unit: null }]) {
    assert.throws(() => parseUserSettings(raw), ParseError);
  }
});
