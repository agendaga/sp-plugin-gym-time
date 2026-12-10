import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

import { setOrm } from './domain.js';

const { mem, registeredHooks, JSEvent, view, buttonsIn, lastDialog, submitDialog, flush, planRecords, openMenuAndGo } = await createSmokeHarness();
const LB = 2.2046226218;
const halfPound = (n: number): string => String(Math.round(n * 2) / 2);

buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
await submitDialog(lastDialog());

test('pounds convert the display and inputs while storage stays canonical kg', async () => {
  const bestOrmKg = setOrm({ reps: 99, weight: 60, rir: 2 });
  // A completed session to give the progress view a progression basis set
  // (60 kg stored).
  mem['plan:lb-fixture'] = JSON.stringify({
    id: 'lb-fixture',
    day: '2026-11-20',
    exercises: [{
      exerciseId: 'squat',
      targetReps: 8,
      targetSets: 3,
      weight: 60,
      loggedSets: [{ reps: 99, weight: 60, rir: 2 }],
      isComplete: true,
    }],
  });
  registeredHooks[0]!.fn();
  await flush();

  openMenuAndGo('exercises');
  (view('exercises').querySelector('button[aria-label="Edit Back Squat"]') as HTMLButtonElement).click();
  const kgExerciseDialog = lastDialog();
  const kgStartWeightInput = kgExerciseDialog.querySelector('input[aria-label="Starting weight (kg)"]') as HTMLInputElement;
  kgStartWeightInput.value = '45.5';
  await submitDialog(kgExerciseDialog);

  openMenuAndGo('settings');
  const lbRadio = document.getElementById('unit-lb') as HTMLInputElement;
  lbRadio.checked = true;
  lbRadio.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(JSON.parse(mem['settings:default']!).unit, 'lb');

  // Exercise listing rounds 45.5 kg to 100.5 lb.
  openMenuAndGo('exercises');
  assert.ok(view('exercises').textContent?.includes('start 100.5 lb'));
  (view('exercises').querySelector('button[aria-label="Edit Back Squat"]') as HTMLButtonElement).click();
  const exerciseDialog = lastDialog();
  const startWeightInput = exerciseDialog.querySelector('input[aria-label="Starting weight (lb)"]') as HTMLInputElement;
  assert.equal(startWeightInput.step, '0.5');
  buttonsIn(exerciseDialog, 'Cancel')[0]!.click();

  // The workout card converts the stored kg target and takes pound input.
  openMenuAndGo('workout');
  const squatCard = [...view('workout').querySelectorAll('.card')]
    .find((c) => c.querySelector('h3')?.textContent === 'Back Squat') as HTMLElement;
  const weightInput = squatCard.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const storedKg = planRecords().map((p) => p.exercises.find((e) => e.exerciseId === 'squat')!.weight);
  assert.ok(storedKg.some((w) => weightInput.value === halfPound(w * LB)));
  assert.equal(weightInput.step, '0.5');

  weightInput.value = '100';
  buttonsIn(squatCard, 'Log set')[0]!.click();
  await flush();
  // Pound input snaps to 0.05 kg, while storage remains canonical kilograms.
  const allSets = planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets));
  assert.ok(allSets.some((s) => s.weight === 45.35));
  assert.ok(!allSets.some((s) => s.weight === 100));
  // The logged chip converts canonical kg back to a half-pound display value.
  const freshCard = [...view('workout').querySelectorAll('.card')]
    .find((c) => c.querySelector('h3')?.textContent === 'Back Squat') as HTMLElement;
  assert.ok(freshCard.textContent?.includes('100 lb @ RIR'));

  // Progress labels convert too: the completed 99×60 kg set in pounds. With
  // one logged set against targetSets 3, that set is its own progression
  // basis, so the basis ORM equals the set's ORM.
  openMenuAndGo('progress');
  const progress = view('progress').textContent ?? '';
  assert.ok(progress.includes(`Progression basis ORM: ${halfPound(bestOrmKg * LB)} lb`));
  assert.ok(progress.includes('Progression set: 99×132.5 lb @ RIR 2'));

  // Switching back to kg leaves every stored weight untouched.
  const afterLbLog = JSON.stringify(planRecords());
  openMenuAndGo('settings');
  const kgRadio = document.getElementById('unit-kg') as HTMLInputElement;
  kgRadio.checked = true;
  kgRadio.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(JSON.parse(mem['settings:default']!).unit, 'kg');
  assert.equal(JSON.stringify(planRecords()), afterLbLog);

  openMenuAndGo('workout');
  const squatCardKg = [...view('workout').querySelectorAll('.card')]
    .find((c) => c.querySelector('h3')?.textContent === 'Back Squat') as HTMLElement;
  const kgInput = squatCardKg.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  assert.equal(kgInput.step, '0.5');
  assert.ok(squatCardKg.textContent?.includes(' kg'));
  assert.ok(squatCardKg.textContent?.includes('45.4 kg @ RIR'));

  delete mem['plan:lb-fixture'];
});
