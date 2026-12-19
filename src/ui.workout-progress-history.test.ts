import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

// Plan generation and logged sets form one lifecycle shared by these cases.
const {
  mem,
  registeredHooks,
  snacks,
  controls,
  JSEvent,
  displayOf,
  view,
  buttonsIn,
  lastDialog,
  submitDialog,
  flush,
  planRecords,
  openMenuAndGo,
} = await createSmokeHarness();

buttonsIn(view('exercises'), 'Add exercise')[0]!.click();
const exerciseDialog = lastDialog();
(exerciseDialog.querySelector('input[id^=name-]') as HTMLInputElement).value = 'Cable Fly';
(exerciseDialog.querySelector('input[id^=muscle-]') as HTMLInputElement).value = 'Chest';
await submitDialog(exerciseDialog);

test('generating a plan creates a plan record and workout cards', async () => {
  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  const dialog = lastDialog();
  const splitSelect = dialog.querySelector('#generate-split') as HTMLSelectElement;
  assert.ok(splitSelect, 'missing split selector');
  assert.equal(splitSelect.value, ''); // Defaults to All exercises.
  // The preview lists every exercise with its next target.
  assert.ok(dialog.textContent?.includes('Back Squat — next: 3×8 @ 60 kg'));
  await submitDialog(dialog);
  const plans = planRecords();
  assert.equal(plans.length, 1);
  assert.equal(plans[0]!.day, '2026-11-22');
  assert.equal(plans[0]!.exercises.length, 7); // every defined exercise
  assert.equal(view('workout').querySelectorAll('.card').length, 7);
  // The goal line shows the ORM the prescription implies at the default RIR 1:
  // Back Squat 3×8 @ 60 kg (Lombardi) = 60·9^0.10 = 74.7 kg.
  assert.ok(view('workout').textContent?.includes('Goal set: 3 × 8 @ 60 kg · ORM 74.7 kg'));
  // No completed session yet, so the progression line shows the muted dash.
  assert.ok(view('workout').textContent?.includes('Progression set: —'));
  const row = plans[0]!.exercises.find((e) => e.exerciseId === 'barbell-row');
  assert.deepEqual(
    { targetReps: row!.targetReps, weight: row!.weight, loggedSets: row!.loggedSets, isComplete: row!.isComplete },
    { targetReps: 10, weight: 45, loggedSets: [], isComplete: false },
  );
});

test('empty inputs are rejected instead of silently recorded', async () => {
  const card = view('workout').querySelector('.card') as HTMLElement;
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  reps.value = '';
  buttonsIn(card, 'Log set')[0]!.click();
  await flush();
  const sets = planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets));
  assert.equal(sets.length, 0);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Enter reps, weight and RIR'));
  // A cleared RIR input is rejected the same way.
  reps.value = '8';
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;
  rir.value = '';
  buttonsIn(card, 'Log set')[0]!.click();
  await flush();
  assert.equal(planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets)).length, 0);
});

test('a failed set save rolls back before retrying', async () => {
  const card = view('workout').querySelectorAll('.card')[1] as HTMLElement;
  controls.failNextPersist = true;
  buttonsIn(card, 'Log set')[0]!.click();
  await flush();
  assert.equal(planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets)).length, 0);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Could not save the set'));

  buttonsIn(card, 'Log set')[0]!.click();
  await flush();
  const secondExerciseSets = planRecords()[0]!.exercises[1]!.loggedSets;
  assert.equal(secondExerciseSets.length, 1);
});

test('logging a set records the RIR input, defaulting to 1', async () => {
  const card = view('workout').querySelector('.card') as HTMLElement;
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;
  assert.equal(rir.value, '1'); // The input defaults to RIR 1 for every set.
  reps.value = '99';
  rir.value = '2';
  buttonsIn(card, 'Log set')[0]!.click();
  await flush();
  const squat = planRecords()[0]!.exercises.find((e) => e.exerciseId === 'squat')!;
  assert.equal(squat.loggedSets.length, 1);
  const [set] = squat.loggedSets;
  assert.equal(set!.reps, 99);
  assert.equal(set!.rir, 2);
  // First card is Back Squat (alphabetical), prescribed at 60 kg.
  assert.ok(view('workout').textContent?.includes('99×60 kg @ RIR 2'));
  // After the re-render the next set starts from the default again.
  const freshRir = view('workout').querySelector('.card')
    ?.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;
  assert.equal(freshRir.value, '1');
});

test('a logged set chip shows its calculated ORM with a kg label', () => {
  const card = view('workout').querySelector('.card') as HTMLElement;
  const chip = card.querySelector('button[aria-label^="Remove set"]') as HTMLButtonElement;
  // 99 reps at 60 kg with RIR 2 (Lombardi): 60·(99+2)^0.10 ≈ 95.2 kg.
  assert.ok(chip.textContent?.includes('99×60 kg @ RIR 2'));
  assert.ok(chip.textContent?.includes('95.2 kg ORM'));
  assert.match(chip.getAttribute('aria-label')!, /estimated ORM 95\.2 kg$/);
  assert.ok(chip.textContent?.trim().endsWith('×')); // still removable
});

test('marking an exercise complete puts it in the progress view', async () => {
  // Log a weaker second set first, so the session's progression basis set is
  // not its strongest.
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Log set')[0]!.click();
  await flush();
  const before = JSON.stringify(planRecords());
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Mark complete')[0]!.click();
  await flush();
  assert.notEqual(JSON.stringify(planRecords()), before);
  const firstCard = view('workout').querySelector('.card') as HTMLElement;
  // The Complete chip is gone; completion shows only via the Reopen button.
  assert.ok(!firstCard.textContent?.includes('Complete'));
  assert.ok(firstCard.textContent?.includes('8×60 kg @ RIR 1'));
  // The card body shows the prescription and the session's progression basis
  // set as labeled lines; the title row carries no chip anymore. The session
  // has 2 of the 3 target sets, so the basis is its lowest-ORM set:
  // 60·9^0.10 ≈ 74.7 kg for 8 reps, not the stronger 99-rep set (95.2 kg).
  assert.ok(!firstCard.querySelector('.row')!.querySelector('.chip'));
  const lines = [...firstCard.querySelectorAll(':scope > p')] as HTMLElement[];
  assert.equal(lines.length, 2);
  assert.ok(lines[0]!.textContent?.startsWith('Goal set: 3 × 8 @ 60 kg · ORM 74.7 kg'));
  assert.ok(lines[1]!.textContent?.includes('Progression set: 8×60 kg · 74.7 kg ORM'));
  assert.ok(!lines[1]!.textContent?.includes('99×60'));
  // The old chip tooltip moved onto the progression line.
  assert.ok(lines[1]!.getAttribute('title')?.includes('anchors the next workout'));

  const progress = view('progress');
  // The completed back-squat session's progression basis is its lowest-ORM
  // set, 8 reps at 60 kg with RIR 1: 60·9^0.10 ≈ 74.7 kg.
  assert.ok(progress.textContent?.includes('Completed sessions: 1'));
  assert.ok(progress.textContent?.includes('Progression basis ORM: 74.7 kg'));
  assert.ok(progress.textContent?.includes('Last session ORM: 95.2 kg'));
  assert.ok(progress.textContent?.includes('Progression set: 8×60 kg @ RIR 1'));
  assert.ok(!progress.textContent?.includes('Total volume'));
  // Exercises with zero completed sessions render no card at all, so no
  // zero count appears anywhere in the tab.
  assert.ok(!progress.textContent?.includes('Completed sessions: 0'));
});

test('incomplete planned work stays out of the progress view', async () => {
  // A second card is logged but never completed.
  const cards = view('workout').querySelectorAll('.card');
  const second = cards[1] as HTMLElement;
  buttonsIn(second, 'Log set')[0]!.click();
  await flush();
  const progress = view('progress');
  assert.ok(progress.textContent?.includes('Completed sessions: 1'));
  assert.ok(!progress.textContent?.includes('Completed sessions: 2'));
});

test('the progress graph needs two completed sessions and skips incomplete work', () => {
  openMenuAndGo('progress');
  const cards = [...view('progress').querySelectorAll('.card')] as HTMLElement[];
  const squat = cards.find((c) => c.querySelector('h3')?.textContent === 'Back Squat')!;
  // One completed session: no chart element at all, just the fallback line.
  assert.equal(squat.querySelectorAll('figure').length, 0);
  assert.equal(squat.querySelectorAll('svg').length, 0);
  assert.ok(squat.textContent?.includes('The ORM trend appears here after at least two completed workouts.'));

  // The logged-but-incomplete bench session contributes no graph point —
  // with zero completed sessions it renders no card at all.
  const bench = cards.find((c) => c.querySelector('h3')?.textContent === 'Bench Press');
  assert.equal(bench, undefined);
  openMenuAndGo('workout');
});

test('history opens older workouts for date and set edits', async () => {
  const date = view('workout').querySelector('input[aria-label="Workout date"]') as HTMLInputElement;
  date.value = '2026-11-18';
  buttonsIn(view('workout'), 'Save date')[0]!.click();
  await flush();
  assert.equal(planRecords()[0]!.day, '2026-11-18');

  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  const dialog = lastDialog();
  await submitDialog(dialog);
  assert.equal(planRecords().length, 2);

  openMenuAndGo('history');
  const rows = view('history').querySelectorAll('li');
  assert.equal(rows.length, 2);
  assert.ok(rows[1]!.textContent?.includes('2026-11-18'));
  buttonsIn(rows[1] as HTMLElement, 'View / edit')[0]!.click();
  assert.equal(displayOf(view('history')), 'none');
  const historicalDate = view('workout').querySelector('input[aria-label="Workout date"]') as HTMLInputElement;
  assert.equal(historicalDate.value, '2026-11-18');
  const card = view('workout').querySelector('.card') as HTMLElement;
  const chip = card.querySelector('button[aria-label^="Remove set"]') as HTMLButtonElement;
  controls.failNextPersist = true;
  chip.click();
  await flush();
  assert.equal(planRecords()[0]!.exercises[0]!.loggedSets.length, 2);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Could not complete the action'));
  chip.click();
  await flush();
  assert.equal(planRecords()[0]!.exercises[0]!.loggedSets.length, 1);
  assert.ok(!view('progress').textContent?.includes('99×60 kg @ RIR 2'));
  const updatedCard = view('workout').querySelector('.card') as HTMLElement;
  buttonsIn(updatedCard, 'Log set')[0]!.click();
  await flush();
  assert.equal(planRecords()[0]!.exercises[0]!.loggedSets.length, 2);
  const secondCard = view('workout').querySelectorAll('.card')[1] as HTMLElement;
  const exerciseCount = planRecords()[0]!.exercises.length;
  (secondCard.querySelector('button[aria-label="Remove from plan"]') as HTMLButtonElement).click();
  await flush();
  assert.equal(planRecords()[0]!.exercises.length, exerciseCount - 1);
  buttonsIn(view('workout'), 'Add exercise')[0]!.click();
  await submitDialog(lastDialog());
  assert.equal(planRecords()[0]!.exercises.length, exerciseCount);
});

test('the ORM trend chart plots completed sessions chronologically', async () => {
  mem['plan:graph-1'] = JSON.stringify({
    id: 'graph-1',
    day: '2026-11-01',
    exercises: [
      {
        exerciseId: 'deadlift',
        targetReps: 5,
        targetSets: 3,
        weight: 80,
        loggedSets: [{ reps: 5, weight: 100, rir: 0 }],
        isComplete: true,
      },
      // Incomplete planned exercise with logged sets: never a graph point.
      {
        exerciseId: 'squat',
        targetReps: 8,
        targetSets: 3,
        weight: 60,
        loggedSets: [{ reps: 8, weight: 150, rir: 0 }],
        isComplete: false,
      },
    ],
  });
  mem['plan:graph-2'] = JSON.stringify({
    id: 'graph-2',
    day: '2026-11-10',
    exercises: [
      {
        exerciseId: 'deadlift',
        targetReps: 5,
        targetSets: 3,
        weight: 80,
        loggedSets: [{ reps: 3, weight: 120, rir: 0 }],
        isComplete: true,
      },
    ],
  });
  registeredHooks[0]!.fn();
  await flush();
  openMenuAndGo('progress');
  const cards = [...view('progress').querySelectorAll('.card')] as HTMLElement[];
  const deadlift = cards.find((c) => c.querySelector('h3')?.textContent === 'Deadlift')!;
  const dots = [...deadlift.querySelectorAll('circle[data-day]')];
  // Lombardi with RIR 0: 100·5^0.10 ≈ 117.5, then 120·3^0.10 ≈ 133.9, oldest first.
  assert.deepEqual(
    dots.map((d) => `${d.getAttribute('data-day')}: ${d.getAttribute('data-orm')} kg`),
    ['2026-11-01: 117.5 kg', '2026-11-10: 133.9 kg'],
  );
  // The incomplete squat session's 150 kg set stays out of every chart.
  const squat = cards.find((c) => c.querySelector('h3')?.textContent === 'Back Squat')!;
  assert.ok(
    ![...squat.querySelectorAll('circle[data-day]')]
      .some((d) => d.getAttribute('data-day') === '2026-11-01'),
  );

  delete mem['plan:graph-1'];
  delete mem['plan:graph-2'];
  registeredHooks[0]!.fn();
  await flush();
});

test('the exercises chip and chart point use the progression basis set', async () => {
  // Five one-rep sets at RIR 0 make each set's ORM its weight exactly, so
  // the top 3 of ORM 85, 85, 140, 140, 130 take the basis from the 130 set.
  mem['plan:basis-1'] = JSON.stringify({
    id: 'basis-1',
    day: '2027-01-01',
    exercises: [{
      exerciseId: 'squat',
      targetReps: 8,
      targetSets: 3,
      weight: 60,
      loggedSets: [
        { reps: 1, weight: 85, rir: 0 },
        { reps: 1, weight: 85, rir: 0 },
        { reps: 1, weight: 140, rir: 0 },
        { reps: 1, weight: 140, rir: 0 },
        { reps: 1, weight: 130, rir: 0 },
      ],
      isComplete: true,
    }],
  });
  registeredHooks[0]!.fn();
  await flush();

  // The Exercises tab chip features the 130 kg basis set with its own reps
  // and weight, not the session's stronger sets.
  openMenuAndGo('exercises');
  const squatItem = [...view('exercises').querySelectorAll('.list-item')]
    .find((li) => li.querySelector('strong')?.textContent === 'Back Squat') as HTMLElement;
  const chip = squatItem.querySelector('.chip') as HTMLElement;
  assert.ok(chip.textContent?.includes('Progression set: 1×130 kg · 130 kg ORM'));
  assert.ok(!chip.textContent?.includes('140'));

  // The chart's newest point is that session's progression basis ORM.
  openMenuAndGo('progress');
  const cards = [...view('progress').querySelectorAll('.card')] as HTMLElement[];
  const squat = cards.find((c) => c.querySelector('h3')?.textContent === 'Back Squat')!;
  const dots = [...squat.querySelectorAll('circle[data-day]')];
  const lastDot = dots[dots.length - 1]!;
  assert.equal(lastDot.getAttribute('data-day'), '2027-01-01');
  assert.equal(lastDot.getAttribute('data-orm'), '130');

  delete mem['plan:basis-1'];
  registeredHooks[0]!.fn();
  await flush();
});

test('the progress view renders a card only for exercises with completed sessions', () => {
  openMenuAndGo('progress');
  const cards = [...view('progress').querySelectorAll('.card')] as HTMLElement[];
  // Back Squat is the only exercise with a completed session, so its card
  // is the sole one and still shows its session count.
  assert.deepEqual(
    cards.map((c) => c.querySelector('h3')?.textContent),
    ['Back Squat'],
  );
  assert.ok(cards[0]!.textContent?.includes('Completed sessions: 1'));
  // Defined but never completed: never logged (Cable Fly) and logged but
  // incomplete (Bench Press) both stay out of the tab entirely.
  const names = view('progress').textContent ?? '';
  assert.ok(!names.includes('Cable Fly'));
  assert.ok(!names.includes('Bench Press'));
  assert.ok(!names.includes('Completed sessions: 0'));
});

test('a progress view with only zero-session exercises shows the empty state', async () => {
  const planKeys = Object.keys(mem).filter((k) => k.startsWith('plan:'));
  const savedPlans = Object.fromEntries(planKeys.map((k) => [k, mem[k]!]));
  for (const k of planKeys) delete mem[k];
  registeredHooks[0]!.fn();
  await flush();

  openMenuAndGo('progress');
  const progress = view('progress');
  assert.equal(progress.querySelectorAll('.card').length, 0);
  assert.ok(progress.textContent?.includes('No completed workouts yet'));
  // Exercises are still defined, so this is not the no-exercises state.
  assert.ok(!progress.textContent?.includes('No exercises defined yet.'));

  Object.assign(mem, savedPlans);
  registeredHooks[0]!.fn();
  await flush();
});
