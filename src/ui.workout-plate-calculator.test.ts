import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

// The plate calculator is part of the workout card's collapsible extras area,
// shared lifecycle with the other workout-card cases.
const {
  mem,
  JSEvent,
  view,
  buttonsIn,
  lastDialog,
  submitDialog,
  flush,
  planRecords,
  openMenuAndGo,
} = await createSmokeHarness();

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
function plateLineOf(card: HTMLElement): HTMLElement {
  const line = extrasOf(card).querySelector('.plate-line') as HTMLElement;
  assert.ok(line, 'missing plate calculator line');
  return line;
}
function barToggleOf(card: HTMLElement): HTMLInputElement {
  const toggle = extrasOf(card).querySelector(
    'input[aria-label="Include bar"]',
  ) as HTMLInputElement;
  assert.ok(toggle, 'missing bar toggle checkbox');
  return toggle;
}
function setBarToggle(card: HTMLElement, checked: boolean): void {
  const toggle = barToggleOf(card);
  toggle.checked = checked;
  toggle.dispatchEvent(new JSEvent('change'));
}
function setWeight(value: string): void {
  const weight = firstCard().querySelector('input[aria-label^="Weight"]') as HTMLInputElement;
  weight.value = value;
  weight.dispatchEvent(inputEvent());
}

test('the plate calculator loads the weight input with kg plates, greedy largest first', () => {
  const card = firstCard();
  caretOf(card).click();
  // First card is Back Squat, prefilled 60 kg: bar 20 + one 20 per side = 60 kg.
  assert.equal(plateLineOf(card).textContent, 'Bar 20 kg + per side: 1×20 → 60 kg');

  setWeight('100');
  assert.equal(plateLineOf(card).textContent, 'Bar 20 kg + per side: 2×20 → 100 kg');

  // Greedy largest-first stops short here: 137 kg needs 2×20 + 1×15 + 3×1
  // per side and still only reaches 136 kg, so the target is shown too.
  setWeight('137');
  assert.equal(
    plateLineOf(card).textContent,
    'Bar 20 kg + per side: 2×20 + 1×15 + 3×1 → 136 kg (target 137 kg)',
  );

  // The calculator recomputes on weight-input events even while collapsed.
  caretOf(card).click();
  setWeight('140');
  caretOf(card).click();
  assert.equal(plateLineOf(card).textContent, 'Bar 20 kg + per side: 3×20 → 140 kg');
});

test('a weight the plates cannot hit exactly shows the achievable total next to the target', () => {
  setWeight('102.5');
  assert.equal(
    plateLineOf(firstCard()).textContent,
    'Bar 20 kg + per side: 2×20 + 1×1 → 102 kg (target 102.5 kg)',
  );
});

test('a weight at or below the bar shows a muted note instead of plates', () => {
  setWeight('20');
  const line = plateLineOf(firstCard());
  assert.equal(line.textContent, 'Lighter than the bar');
  assert.ok(line.className.includes('text-muted'));

  setWeight('10');
  assert.equal(line.textContent, 'Lighter than the bar');
});

test('an empty weight input shows the muted placeholder', () => {
  setWeight('');
  const line = plateLineOf(firstCard());
  assert.equal(line.textContent, 'Enter a weight');
  assert.ok(line.className.includes('text-muted'));

  // A usable value restores the plate list.
  setWeight('100');
  assert.equal(plateLineOf(firstCard()).textContent, 'Bar 20 kg + per side: 2×20 → 100 kg');
});

test('unchecking the bar shows a flat plate sequence summing the whole weight', () => {
  const card = firstCard();
  caretOf(card).click();
  assert.equal(barToggleOf(card).checked, true, 'bar toggle should default to checked');
  setBarToggle(card, false);
  setWeight('100');
  assert.equal(plateLineOf(card).textContent, '5×20 → 100 kg');
});

test('barless mode shows the achievable total next to an unreachable target', () => {
  const card = firstCard();
  setBarToggle(card, false);
  setWeight('102.5');
  assert.equal(plateLineOf(card).textContent, '5×20 + 2×1 → 102 kg (target 102.5 kg)');
});

test('barless mode shows a muted note when no plate fits the weight', () => {
  const card = firstCard();
  setBarToggle(card, false);
  setWeight('0.5');
  const line = plateLineOf(card);
  assert.equal(line.textContent, 'No plates fit');
  assert.ok(line.className.includes('text-muted'));
});

test('toggling the bar recomputes the plate line without touching the weight input', () => {
  const card = firstCard();
  setWeight('100');
  setBarToggle(card, true);
  assert.equal(plateLineOf(card).textContent, 'Bar 20 kg + per side: 2×20 → 100 kg');
  setBarToggle(card, false);
  assert.equal(plateLineOf(card).textContent, '5×20 → 100 kg');
  setBarToggle(card, true);
  assert.equal(plateLineOf(card).textContent, 'Bar 20 kg + per side: 2×20 → 100 kg');
});

test('in pounds the calculator uses the 45 lb bar and lb plates', async () => {
  openMenuAndGo('settings');
  const lbRadio = document.getElementById('unit-lb') as HTMLInputElement;
  lbRadio.checked = true;
  lbRadio.dispatchEvent(new JSEvent('change'));
  await flush();
  assert.equal(JSON.parse(mem['settings:default']!).unit, 'lb');

  openMenuAndGo('workout');
  const card = firstCard();
  caretOf(card).click();
  setWeight('225');
  assert.equal(plateLineOf(card).textContent, 'Bar 45 lb + per side: 2×45 → 225 lb');

  // lb plates are 2.5 per side, so 5 lb steps; 227.5 lb cannot be hit exactly.
  setWeight('227.5');
  assert.equal(
    plateLineOf(card).textContent,
    'Bar 45 lb + per side: 2×45 → 225 lb (target 227.5 lb)',
  );
});

test('in pounds the barless mode sums the whole weight as a flat sequence', () => {
  openMenuAndGo('workout');
  const card = firstCard();
  caretOf(card).click();
  setBarToggle(card, false);
  setWeight('100');
  assert.equal(plateLineOf(card).textContent, '2×45 + 1×10 → 100 lb');
});

test('the plate calculator never logs a set', () => {
  assert.equal(planRecords().flatMap((p) => p.exercises.flatMap((e) => e.loggedSets)).length, 0);
});
