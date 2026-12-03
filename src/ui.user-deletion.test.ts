import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

const { mem, registeredHooks, snacks, controls, JSEvent, displayOf, view, buttonsIn, lastDialog, submitDialog, flush, planRecords, splitRecords, nonDefaultProfileId, openMenuAndGo, state } = await createSmokeHarness();

test('user deletion preserves shared exercises and safely handles fallback-load failure', async () => {
  document.getElementById('manage-users')!.click();
  const addDialog = lastDialog();
  (addDialog.querySelector('#profile-name') as HTMLInputElement).value = 'Disposable';
  await submitDialog(addDialog);

  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const userId = select.value;
  mem[`user:${userId}:plan:p-disposable`] = JSON.stringify({
    id: 'p-disposable',
    day: '2026-11-22',
    exercises: [],
  });
  mem[`user:${userId}:ex:legacy`] = JSON.stringify({
    id: 'legacy',
    name: 'Legacy',
    muscleGroup: '',
    overloadPct: 2.5,
    repTarget: 8,
    targetSets: 3,
    startWeight: 40,
  });
  mem[`settings:${userId}`] = JSON.stringify({ unit: 'lb' });
  mem[`split:${userId}:s1`] = JSON.stringify({ id: 's1', name: 'Disposable split', exerciseIds: ['squat'] });
  registeredHooks[0]!.fn();
  await flush();
  assert.ok(mem['ex:legacy']);
  assert.deepEqual(
    { targetRepMin: JSON.parse(mem['ex:legacy']!).targetRepMin, targetRepMax: JSON.parse(mem['ex:legacy']!).targetRepMax },
    { targetRepMin: 8, targetRepMax: 15 },
  );
  const sharedKeysBefore = Object.keys(mem).filter((key) => key.startsWith('ex:')).sort();

  document.getElementById('manage-users')!.click();
  const manage = lastDialog();
  controls.confirmDialog = false;
  buttonsIn(manage, 'Delete user')[0]!.click();
  await flush();
  assert.ok(mem[`profile:${userId}`]);

  controls.confirmDialog = true;
  controls.failNextPersist = true;
  buttonsIn(manage, 'Delete user')[0]!.click();
  await flush();
  assert.ok(mem[`profile:${userId}`]);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Failed to delete'));

  assert.equal(state.activeProfile, userId);
  assert.ok(state.store.plans.some((plan) => plan.id === 'p-disposable'));
  assert.ok(state.store.splits.some((split) => split.id === 's1'));
  assert.equal(state.unit, 'lb');
  const previousDefaultSettings = mem['settings:default'];
  mem['settings:default'] = JSON.stringify({ unit: 'lb' });
  controls.failNextLoadForKey = 'settings:default';
  buttonsIn(manage, 'Delete user')[0]!.click();
  await flush();
  assert.equal(mem[`profile:${userId}`], '');
  assert.equal(mem[`user:${userId}:plan:p-disposable`], '');
  assert.equal(mem[`user:${userId}:ex:legacy`], '');
  assert.equal(mem[`settings:${userId}`], '');
  assert.equal(mem[`split:${userId}:s1`], '');
  assert.ok(mem['ex:legacy']);
  assert.deepEqual(
    Object.keys(mem).filter((key) => key.startsWith('ex:') && mem[key] !== '').sort(),
    sharedKeysBefore,
  );
  assert.equal(select.value, 'default');
  assert.equal(state.activeProfile, 'default');
  assert.ok(!state.profiles.some((item) => item.id === userId));
  assert.deepEqual(state.store, { exercises: [], plans: [], splits: [] });
  assert.equal(state.unit, 'kg');
  assert.equal(state.selectedPlanId, null);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('default data could not be loaded'));
  assert.equal(document.contains(manage), false);
  if (previousDefaultSettings === undefined) delete mem['settings:default'];
  else mem['settings:default'] = previousDefaultSettings;
  registeredHooks[0]!.fn();
  await flush();

  document.getElementById('manage-users')!.click();
  const defaultDialog = lastDialog();
  const defaultRadio = [...defaultDialog.querySelectorAll('input[type=radio]')]
    .find((radio) => (radio as HTMLInputElement).value === 'default') as HTMLInputElement;
  defaultRadio.checked = true;
  buttonsIn(defaultDialog, 'Delete user')[0]!.click();
  await flush();
  assert.ok(snacks[snacks.length - 1]?.msg.includes('cannot be deleted'));
  buttonsIn(defaultDialog, 'Close')[0]!.click();
  assert.equal(document.contains(defaultDialog), false);
});
