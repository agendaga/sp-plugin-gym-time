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

async function addSplit(name: string, exerciseNames: string[]): Promise<void> {
  openMenuAndGo('settings');
  buttonsIn(view('settings'), 'Add split')[0]!.click();
  const dialog = lastDialog();
  (dialog.querySelector('input[id^=split-name-]') as HTMLInputElement).value = name;
  const boxes = [...dialog.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[];
  for (const box of boxes) {
    if (exerciseNames.some((n) => box.parentElement?.textContent?.includes(n) ?? false)) {
      box.checked = true;
    }
  }
  await submitDialog(dialog);
}

test('splits persist under active profile keys, survive editing and stay isolated after switching', async () => {
  // Checkbox order is the shared exercise list sorted by name.
  await addSplit('Push day', ['Back Squat', 'Barbell Row']);
  let splits = splitRecords('default');
  assert.equal(splits.length, 1);
  assert.equal(splits[0]!.name, 'Push day');
  assert.deepEqual(splits[0]!.exerciseIds, ['squat', 'barbell-row']);
  const splitId = splits[0]!.id;
  assert.ok(mem[`split:default:${splitId}`]);

  // Edit: rename and drop the first exercise; the record key stays the same.
  (view('settings').querySelector('button[aria-label="Edit split Push day"]') as HTMLButtonElement).click();
  const editDialog = lastDialog();
  (editDialog.querySelector('input[id^=split-name-]') as HTMLInputElement).value = 'Push';
  (editDialog.querySelector('input[type=checkbox]') as HTMLInputElement).checked = false;
  await submitDialog(editDialog);
  splits = splitRecords('default');
  assert.equal(splits.length, 1);
  assert.equal(splits[0]!.name, 'Push');
  assert.deepEqual(splits[0]!.exerciseIds, ['barbell-row']);
  assert.ok(mem[`split:default:${splitId}`]);

  // Another profile starts with no splits and keeps its own records.
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  const otherId = nonDefaultProfileId();
  select.value = otherId;
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(splitRecords(otherId).length, 0);
  assert.ok(!view('settings').textContent?.includes('Push'));
  await addSplit('Client split', ['Bench Press']);
  assert.equal(splitRecords(otherId).length, 1);

  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(splitRecords('default')[0]!.name, 'Push');

  // Deleting removes the split record only.
  (view('settings').querySelector('button[aria-label="Delete split Push"]') as HTMLButtonElement).click();
  await flush();
  assert.equal(splitRecords('default').length, 0);
  assert.equal(mem[`split:default:${splitId}`], '');
  assert.equal(splitRecords(otherId).length, 1);
});

test('generation from a split plans exactly its exercises; All exercises plans everything', async () => {
  await addSplit('Upper body', ['Back Squat', 'Bench Press']);
  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  const dialog = lastDialog();
  const splitSelect = dialog.querySelector('#generate-split') as HTMLSelectElement;
  assert.ok(![...splitSelect.options].some((option) => option.textContent === 'All exercises'));
  splitSelect.value = splitRecords('default')[0]!.id;
  splitSelect.dispatchEvent(new JSEvent('change'));
  await flush();
  const preview = dialog.textContent ?? '';
  assert.ok(preview.includes('Back Squat'));
  assert.ok(preview.includes('Bench Press'));
  assert.ok(!preview.includes('Deadlift'));
  await submitDialog(dialog);
  // The generated plan contains exactly the split's exercises.
  const splitPlan = planRecords().find((p) => p.exercises.length === 2);
  assert.ok(splitPlan, 'no two-exercise plan record was written');
  assert.deepEqual(
    splitPlan.exercises.map((e) => e.exerciseId).sort(),
    ['bench-press', 'squat'],
  );

  // With no splits, All exercises is the sole option and plans every exercise.
  openMenuAndGo('settings');
  (view('settings').querySelector('button[aria-label="Delete split Upper body"]') as HTMLButtonElement).click();
  await flush();
  openMenuAndGo('workout');
  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  const allDialog = lastDialog();
  const allSelect = allDialog.querySelector('#generate-split') as HTMLSelectElement;
  assert.equal(allSelect.options.length, 1);
  assert.equal(allSelect.options[0]?.textContent, 'All exercises');
  assert.equal(allSelect.value, '');
  await submitDialog(allDialog);
  const definedCount = view('exercises').querySelectorAll('.list-item').length;
  assert.ok(planRecords().some((p) => p.exercises.length === definedCount));
});

test('a split with no valid remaining exercises warns and generates no plan', async () => {
  // Add a temporary shared exercise, split on it alone, then delete it.
  openMenuAndGo('exercises');
  buttonsIn(view('exercises'), 'Add exercise')[0]!.click();
  const exDialog = lastDialog();
  (exDialog.querySelector('input[id^=name-]') as HTMLInputElement).value = 'Temp Lift';
  await submitDialog(exDialog);
  await addSplit('Gone split', ['Temp Lift']);

  const tempItem = [...view('exercises').querySelectorAll('.list-item')]
    .find((li) => li.textContent?.includes('Temp Lift')) as HTMLElement;
  (tempItem.querySelector('button[aria-label="Delete Temp Lift"]') as HTMLButtonElement).click();
  await flush();

  const plansBefore = planRecords().length;
  openMenuAndGo('workout');
  buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
  const dialog = lastDialog();
  const splitSelect = dialog.querySelector('#generate-split') as HTMLSelectElement;
  splitSelect.value = splitRecords('default').find((s) => s.name === 'Gone split')!.id;
  splitSelect.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.ok(dialog.textContent?.includes('no available exercises'));
  await submitDialog(dialog);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('no available exercises'));
  assert.equal(planRecords().length, plansBefore);
  buttonsIn(dialog, 'Cancel')[0]!.click();
});
