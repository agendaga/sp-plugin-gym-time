import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

// These cases build on the client profile and plans created by earlier cases.
const {
  mem,
  registeredHooks,
  snacks,
  controls,
  JSEvent,
  view,
  buttonsIn,
  lastDialog,
  submitDialog,
  flush,
  planRecords,
  openMenuAndGo,
  state,
} = await createSmokeHarness();

buttonsIn(view('exercises'), 'Add exercise')[0]!.click();
const exerciseDialog = lastDialog();
(exerciseDialog.querySelector('input[id^=name-]') as HTMLInputElement).value = 'Cable Fly';
(exerciseDialog.querySelector('input[id^=muscle-]') as HTMLInputElement).value = 'Chest';
await submitDialog(exerciseDialog);
mem['plan:initial-older'] = JSON.stringify({ id: 'initial-older', day: '2026-11-18', exercises: [] });
mem['plan:initial-newer'] = JSON.stringify({ id: 'initial-newer', day: '2026-11-22', exercises: [] });
registeredHooks[0]!.fn();
await flush();

test('users have separate exercises, history, and progress while legacy data remains accessible', async () => {
  const originalPlans = JSON.stringify(planRecords());
  document.getElementById('manage-users')!.click();
  const dialog = lastDialog();
  (dialog.querySelector('#profile-name') as HTMLInputElement).value = 'Coached lifter';
  await submitDialog(dialog);
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const otherId = select.value;
  assert.notEqual(otherId, 'default');
  assert.ok(view('workout').textContent?.includes('No plan yet'));
  assert.equal(view('history').querySelectorAll('li').length, 0);
  assert.equal(view('exercises').querySelectorAll('.list-item').length, 7);

  buttonsIn(view('exercises'), 'Add exercise')[0]!.click();
  const exerciseDialog = lastDialog();
  (exerciseDialog.querySelector('input[id^=name-]') as HTMLInputElement).value = 'Client squat';
  await submitDialog(exerciseDialog);
  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  await submitDialog(lastDialog()); // All exercises for a user without splits.
  const clientCard = view('workout').querySelector('.card') as HTMLElement;
  buttonsIn(clientCard, 'Log set')[0]!.click();
  await flush();
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Mark complete')[0]!.click();
  await flush();
  assert.ok(view('progress').textContent?.includes('Completed sessions: 1'));
  assert.equal(JSON.stringify(planRecords()), originalPlans);
  assert.ok(Object.keys(mem).some((key) => key.startsWith(`user:${otherId}:plan:`)));

  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(view('history').querySelectorAll('li').length, 2);
  assert.ok(view('exercises').textContent?.includes('Cable Fly'));
  assert.ok(view('exercises').textContent?.includes('Client squat'));
  select.value = otherId;
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(view('history').querySelectorAll('li').length, 1);
  assert.ok(view('exercises').textContent?.includes('Client squat'));
  assert.ok(view('progress').textContent?.includes('Completed sessions: 1'));
  document.getElementById('manage-users')!.click();
  const renameDialog = lastDialog();
  (renameDialog.querySelector('#rename-profile-name') as HTMLInputElement).value = 'Client';
  buttonsIn(renameDialog, 'Rename user')[0]!.click();
  await flush();
  assert.equal(select.selectedOptions[0]!.textContent, 'Client');
  registeredHooks[0]!.fn();
  await flush();
  assert.equal((document.getElementById('profile-select') as HTMLSelectElement).value, otherId);
  assert.equal(select.selectedOptions[0]!.textContent, 'Client');
  assert.equal(view('history').querySelectorAll('li').length, 1);
});

test('switching users during a pending save cannot write into another profile', async () => {
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const otherId = select.value;
  const originalPlans = JSON.stringify(planRecords());
  controls.blockNextPersist = true;
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Log set')[0]!.click();
  await flush();
  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  assert.equal(select.value, otherId);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Please wait'));
  assert.ok(controls.releasePersist);
  controls.releasePersist();
  await flush();
  assert.equal(JSON.stringify(planRecords()), originalPlans);
  const clientPlanKey = Object.keys(mem).find((key) => key.startsWith(`user:${otherId}:plan:`))!;
  const clientPlan = JSON.parse(mem[clientPlanKey]!) as { exercises: Array<{ loggedSets: unknown[] }> };
  assert.equal(clientPlan.exercises[0]!.loggedSets.length, 2);
});

test('a failed legacy migration keeps the current profile loaded and can be retried', async () => {
  const { profileRecordKeys } = await import('./storage.js');
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const otherId = select.value;

  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  const oldStore = {
    exerciseIds: state.store.exercises.map((exercise) => exercise.id),
    planIds: state.store.plans.map((plan) => plan.id),
    splitIds: state.store.splits.map((split) => split.id),
    unit: state.unit,
  };
  const oldWorkout = view('workout').textContent;

  const legacyExercisePrefix = profileRecordKeys(otherId).legacyExercises;
  assert.ok(legacyExercisePrefix);
  mem[`${legacyExercisePrefix}legacy-migration`] = JSON.stringify({
    id: 'legacy-migration',
    name: 'Legacy migration',
    muscleGroup: '',
    overloadPct: 2.5,
    repTarget: 8,
    targetSets: 3,
    startWeight: 40,
  });

  controls.failNextPersist = true;
  select.value = otherId;
  select.dispatchEvent(new JSEvent('change'));
  await flush();

  assert.equal(select.value, 'default');
  assert.equal(state.activeProfile, 'default');
  assert.deepEqual({
    exerciseIds: state.store.exercises.map((exercise) => exercise.id),
    planIds: state.store.plans.map((plan) => plan.id),
    splitIds: state.store.splits.map((split) => split.id),
    unit: state.unit,
  }, oldStore);
  assert.equal(view('workout').textContent, oldWorkout);

  select.value = otherId;
  select.dispatchEvent(new JSEvent('change'));
  await flush();

  assert.equal(select.value, otherId);
  assert.equal(state.activeProfile, otherId);
  assert.ok(mem['ex:legacy-migration']);
  assert.ok(state.store.exercises.some((exercise) => exercise.id === 'legacy-migration'));
});

test('deleting a workout requires confirmation and leaves other users untouched', async () => {
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const otherId = select.value;
  const originalPlans = JSON.stringify(planRecords());
  openMenuAndGo('history');
  const history = view('history');

  controls.confirmDialog = false;
  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 1);
  controls.confirmDialog = true;

  controls.failNextPersist = true;
  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 1);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Could not complete the action'));

  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 0);
  assert.ok(view('workout').textContent?.includes('No plan yet'));
  // The deleted workout's user has no completed sessions left, so the
  // progress tab renders no card at all.
  assert.ok(!view('progress').textContent?.includes('Completed sessions:'));
  assert.equal(JSON.stringify(planRecords()), originalPlans);
  const key = Object.keys(mem).find((item) => item.startsWith(`user:${otherId}:plan:`))!;
  assert.equal(mem[key], '');

  registeredHooks[0]!.fn();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 0);
  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(view('history').querySelectorAll('li').length, 2);
});

test('deleting the selected workout opens a remaining workout instead', async () => {
  openMenuAndGo('history');
  const history = view('history');
  const row = history.querySelectorAll('li')[1] as HTMLElement;
  buttonsIn(row, 'View / edit')[0]!.click();
  assert.equal(
    (view('workout').querySelector('input[aria-label="Workout date"]') as HTMLInputElement).value,
    '2026-11-18',
  );
  openMenuAndGo('history');
  buttonsIn(history.querySelectorAll('li')[1] as HTMLElement, 'Delete')[0]!.click();
  await flush();
  assert.equal(planRecords().length, 1);
  assert.equal(history.querySelectorAll('li').length, 1);
  assert.equal(
    (view('workout').querySelector('input[aria-label="Workout date"]') as HTMLInputElement).value,
    '2026-11-22',
  );
});
