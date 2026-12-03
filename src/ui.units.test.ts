import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

import { setOrm } from './domain.js';

const { mem, registeredHooks, JSEvent, view, buttonsIn, lastDialog, submitDialog, flush, planRecords, openMenuAndGo } = await createSmokeHarness();
const LB = 2.2046226218;
const oneDecimal = (n: number): string => String(Math.round(n * 10) / 10);

buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
await submitDialog(lastDialog());

test('pounds convert the display and inputs while storage stays canonical kg', async () => {
  const bestOrmKg = setOrm({ reps: 99, weight: 60, rir: 2 });
  // A completed session to give the progress view a best set (60 kg stored).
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

  openMenuAndGo('settings');
  const lbRadio = document.getElementById('unit-lb') as HTMLInputElement;
  lbRadio.checked = true;
  lbRadio.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(JSON.parse(mem['settings:default']!).unit, 'lb');

  // Exercise listing shows the converted start weight (60 kg -> 132.3 lb).
  openMenuAndGo('exercises');
  assert.ok(view('exercises').textContent?.includes('start 132.3 lb'));

  // The workout card converts the stored kg target and takes pound input.
  openMenuAndGo('workout');
  const squatCard = [...view('workout').querySelectorAll('.card')]
    .find((c) => c.querySelector('h3')?.textContent === 'Back Squat') as HTMLElement;
  const weightInput = squatCard.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const storedKg = planRecords().map((p) => p.exercises.find((e) => e.exerciseId === 'squat')!.weight);
  assert.ok(storedKg.some((w) => weightInput.value === oneDecimal(w * LB)));
  assert.equal(weightInput.step, '0.1');

  weightInput.value = '100';
  buttonsIn(squatCard, 'Log set')[0]!.click();
  await flush();
  // 100 lb = 45.36 kg, stored at the nearest 0.5 kg; nothing stores 100.
  const allSets = planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets));
  assert.ok(allSets.some((s) => s.weight === 45.5));
  assert.ok(!allSets.some((s) => s.weight === 100));
  // The chip label converts the canonical kg back to pounds.
  const freshCard = [...view('workout').querySelectorAll('.card')]
    .find((c) => c.querySelector('h3')?.textContent === 'Back Squat') as HTMLElement;
  const chip = freshCard.querySelector('button[aria-label^="Remove set"]') as HTMLButtonElement;
  assert.ok(chip.textContent?.includes('100.3 lb @ RIR'));

  // Progress labels convert too: the completed 99×60 kg set in pounds.
  openMenuAndGo('progress');
  const progress = view('progress').textContent ?? '';
  assert.ok(progress.includes(`Best estimated ORM: ${oneDecimal(bestOrmKg * LB)} lb`));
  assert.ok(progress.includes('Best set: 99×132.3 lb @ RIR 2'));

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
  const chipKg = squatCardKg.querySelector('button[aria-label^="Remove set"]') as HTMLButtonElement;
  assert.ok(chipKg.textContent?.includes('45.5 kg @ RIR 1'));

  delete mem['plan:lb-fixture'];
});
