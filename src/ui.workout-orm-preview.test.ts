import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

import { estimateOrm } from './domain.js';

const {
  mem,
  JSEvent,
  view,
  displayOf,
  buttonsIn,
  lastDialog,
  submitDialog,
  flush,
  planRecords,
  openMenuAndGo,
} = await createSmokeHarness();
const LB = 2.2046226218;
const halfPound = (n: number): string => String(Math.round(n * 2) / 2);

buttonsIn(view('workout'), 'Generate next workout')[0]!.click();
await submitDialog(lastDialog());

const inputEvent = (): Event => new JSEvent('input');
const firstCard = (): HTMLElement => view('workout').querySelector('.card') as HTMLElement;
function caretOf(card: HTMLElement): HTMLButtonElement {
  const button = card.querySelector('button[aria-expanded]') as HTMLButtonElement;
  assert.ok(button, 'missing caret toggle button');
  return button;
}
function extrasOf(card: HTMLElement): HTMLElement {
  const id = caretOf(card).getAttribute('aria-controls');
  const area = document.getElementById(id!) as HTMLElement;
  assert.ok(area, 'missing collapsible extras area');
  return area;
}
function previewOf(card: HTMLElement): HTMLElement {
  const span = card.querySelector('span[aria-live=polite]') as HTMLElement;
  assert.ok(span, 'missing ORM preview span');
  return span;
}

test('the ORM preview lives in a collapsible area that starts collapsed', () => {
  const card = firstCard();
  const extras = extrasOf(card);
  assert.ok(extras.contains(previewOf(card)), 'preview moved into the extras area');
  assert.equal(extras.hidden, true);
  assert.equal(displayOf(extras), 'none');
  assert.equal(caretOf(card).getAttribute('aria-expanded'), 'false');

  caretOf(card).click();
  assert.equal(extras.hidden, false);
  assert.notEqual(displayOf(extras), 'none');
  assert.equal(caretOf(card).getAttribute('aria-expanded'), 'true');

  // Collapsing again hides only the extras area.
  caretOf(card).click();
  assert.equal(extras.hidden, true);
  assert.equal(displayOf(extras), 'none');
  assert.ok(card.textContent?.includes('Log set'));
});

test('the ORM preview tracks the current reps, weight and RIR inputs', () => {
  const card = firstCard();
  // First card is Back Squat, prescribed 3×8 @ 60 kg: 60·9^0.10 ≈ 74.7 kg.
  assert.equal(previewOf(card).textContent, '≈ 74.7 kg ORM');
  assert.equal(previewOf(card).className, 'chip');

  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const weight = card.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;

  // Heavier weight alone: 100·9^0.10 ≈ 124.6 kg.
  weight.value = '100';
  weight.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 124.6 kg ORM');

  // Fewer reps alone: 100·6^0.10 ≈ 119.6 kg.
  reps.value = '5';
  reps.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 119.6 kg ORM');

  // One more rep in reserve: 100·7^0.10 ≈ 121.5 kg.
  rir.value = '2';
  rir.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 121.5 kg ORM');
});

test('empty or unusable inputs show a muted placeholder instead of a stale estimate', () => {
  const card = firstCard();
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const weight = card.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;

  reps.value = '';
  reps.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, 'Enter reps, weight and RIR');
  assert.ok(previewOf(card).className.includes('text-muted'));

  // Re-entering a value restores the live estimate.
  reps.value = '5';
  reps.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 121.5 kg ORM');

  // Negative weight breaks the parse rules, so no estimate is shown.
  weight.value = '-5';
  weight.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, 'Enter reps, weight and RIR');
  weight.value = '100';
  weight.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 121.5 kg ORM');

  // An RIR above the cap breaks the parse rules the same way.
  rir.value = '11';
  rir.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, 'Enter reps, weight and RIR');
  rir.value = '2';
  rir.dispatchEvent(inputEvent());
  assert.equal(previewOf(card).textContent, '≈ 121.5 kg ORM');
});

test('the card inputs carry floating labels with the unit and the full RIR name folded in', () => {
  const card = firstCard();
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const weight = card.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;

  for (const [input, text] of [
    [reps, 'Reps'],
    [weight, 'Weight (kg)'],
    [rir, 'Reps in Reserve'],
  ] as const) {
    const wrap = input.closest('.float-field') as HTMLElement;
    assert.ok(wrap, `missing floating-label wrapper for ${text}`);
    const label = wrap.querySelector('.float-label') as HTMLElement;
    assert.equal(label.textContent, text);
    // The visible label duplicates the input's aria-label, so it is hidden
    // from assistive tech while the input keeps its accessible name.
    assert.equal(label.getAttribute('aria-hidden'), 'true');
    assert.ok(input.getAttribute('aria-label'), 'input keeps its aria-label');

    // The card ships prefilled, so each label starts in its filled state.
    assert.equal(wrap.classList.contains('is-filled'), true);
    assert.equal(wrap.classList.length, 2, `wrapper classes for ${text}`);
  }

  // The old trailing unit spans are gone from the inputs row; the labels
  // fold them in.
  const row = reps.closest('.row') as HTMLElement;
  assert.equal(row.querySelectorAll(':scope > span.text-muted').length, 0);
});

test('a floating label stays visible while its input is selected with a value', () => {
  const card = firstCard();
  const weight = card.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const wrap = weight.closest('.float-field') as HTMLElement;

  weight.focus();
  assert.equal(document.activeElement, weight);
  assert.equal(wrap.classList.contains('is-filled'), true);
  assert.equal(wrap.classList.length, 2, 'focus adds no hiding state');

  weight.blur();
  assert.equal(wrap.classList.contains('is-filled'), true);
  assert.equal(wrap.classList.length, 2, 'blur changes nothing');
});

test('clearing an input shows its floating label in the empty state again', () => {
  const card = firstCard();
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const wrap = reps.closest('.float-field') as HTMLElement;

  reps.value = '';
  reps.dispatchEvent(inputEvent());
  assert.equal(wrap.classList.contains('is-filled'), false);
  assert.equal(wrap.classList.length, 1, 'only the base wrapper class remains');

  // Re-entering a value restores the small upper label.
  reps.value = '5';
  reps.dispatchEvent(inputEvent());
  assert.equal(wrap.classList.contains('is-filled'), true);
  assert.equal(wrap.classList.length, 2);
});

test('the preview never logs a set', async () => {
  assert.equal(planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets)).length, 0);
});

test('in pounds the preview shows the half-pound display rule', async () => {
  openMenuAndGo('settings');
  const lbRadio = document.getElementById('unit-lb') as HTMLInputElement;
  lbRadio.checked = true;
  lbRadio.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(JSON.parse(mem['settings:default']!).unit, 'lb');

  openMenuAndGo('workout');
  const card = firstCard();
  const reps = card.querySelector('input[aria-label=Reps]') as HTMLInputElement;
  const weight = card.querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  const rir = card.querySelector('input[aria-label^="RIR"]') as HTMLInputElement;
  // The floating weight label folds the active unit in.
  const weightLabel = (weight.closest('.float-field') as HTMLElement).querySelector(
    '.float-label',
  ) as HTMLElement;
  assert.equal(weightLabel.textContent, 'Weight (lb)');
  reps.value = '5';
  reps.dispatchEvent(inputEvent());
  rir.value = '1';
  rir.dispatchEvent(inputEvent());
  weight.value = '100';
  weight.dispatchEvent(inputEvent());
  // The estimate is computed in canonical kg (100 lb snaps to 45.35 kg) and
  // rendered through the existing half-pound display rule.
  const kg = Math.round((100 / LB) * 20) / 20;
  const expected = halfPound(estimateOrm(kg, 5, 1) * LB);
  assert.equal(previewOf(card).textContent, `≈ ${expected} lb ORM`);
  assert.ok(previewOf(card).textContent?.includes(' lb ORM'));
  // Storage untouched: the preview is display only.
  assert.equal(planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets)).length, 0);
});
