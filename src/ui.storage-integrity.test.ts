import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

const { mem, registeredHooks, snacks, controls, JSEvent, displayOf, view, buttonsIn, lastDialog, submitDialog, flush, planRecords, splitRecords, nonDefaultProfileId, openMenuAndGo, state } = await createSmokeHarness();

const profileDialogTrigger = document.getElementById('manage-users');
assert.ok(profileDialogTrigger);
profileDialogTrigger.click();
const profileDialog = lastDialog();
(profileDialog.querySelector('#profile-name') as HTMLInputElement).value = 'Client';
await submitDialog(profileDialog);
const profileSelect = document.getElementById('profile-select') as HTMLSelectElement;
profileSelect.value = 'default';
profileSelect.dispatchEvent(new JSEvent('change'));
await flush();

test('mismatched plan and exercise keys are skipped without legacy migration', async () => {
  const otherId = nonDefaultProfileId();
  mem['plan:mismatched-plan-key'] = JSON.stringify({
    id: 'embedded-plan-id',
    day: '2026-11-23',
    exercises: [],
  });
  mem['ex:mismatched-shared-key'] = JSON.stringify({
    id: 'embedded-shared-id',
    name: 'Mismatched shared exercise',
    muscleGroup: 'Test',
    overloadPct: 2.5,
    targetRepMin: 8,
    targetRepMax: 12,
    targetSets: 3,
    startWeight: 40,
  });
  mem[`user:${otherId}:ex:mismatched-legacy-key`] = JSON.stringify({
    id: 'embedded-legacy-id',
    name: 'Mismatched legacy exercise',
    muscleGroup: 'Test',
    overloadPct: 2.5,
    targetRepMin: 8,
    targetRepMax: 12,
    targetSets: 3,
    startWeight: 40,
  });

  registeredHooks[0]!.fn();
  await flush();

  assert.ok(!state.store.plans.some((plan) => plan.id === 'embedded-plan-id'));
  assert.ok(!state.store.exercises.some((exercise) =>
    ['embedded-shared-id', 'embedded-legacy-id'].includes(exercise.id)));
  assert.equal(mem['ex:embedded-legacy-id'], undefined);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Skipped 3 unreadable synced record(s)'));
});

test('synced storage records load concurrently', async () => {
  mem['plan:concurrent-plan'] = JSON.stringify({
    id: 'concurrent-plan',
    day: '2026-11-24',
    exercises: [],
  });
  mem['ex:concurrent-exercise'] = JSON.stringify({
    id: 'concurrent-exercise',
    name: 'Concurrent exercise',
    muscleGroup: 'Test',
    overloadPct: 2.5,
    targetRepMin: 8,
    targetRepMax: 12,
    targetSets: 3,
    startWeight: 40,
  });

  controls.holdLoads = true;
  try {
    registeredHooks[0]!.fn();
    await flush();
    assert.ok(controls.pendingLoadReleases.length > 1, 'matching records should be loading together');
  } finally {
    controls.holdLoads = false;
    for (const release of controls.pendingLoadReleases.splice(0)) release();
  }
  await flush();
  assert.ok(state.store.plans.some((plan) => plan.id === 'concurrent-plan'));
  assert.ok(state.store.exercises.some((exercise) => exercise.id === 'concurrent-exercise'));
});
