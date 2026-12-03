/**
 * UI smoke test: runs the real compiled UI (dist-test/ui.js) inside jsdom
 * against a stub in-memory PluginAPI, and drives the main flows end to end.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test, before } from 'node:test';
import { JSDOM } from 'jsdom';

import { setOrm } from './domain.js';
import { state } from './state.js';

// These tests intentionally share one DOM, storage map, and app state. The
// workout cases build on the initial plan, and user/split cases reuse profiles
// created earlier. Keep declaration order and do not enable test concurrency.
const mem: Record<string, string> = {};
const registeredHooks: Array<{ hook: string; fn: () => void }> = [];
const snacks: Array<{ msg: string; type?: string }> = [];
let failNextPersist = false;
let failNextLoadForKey: string | null = null;
let holdLoads = false;
const pendingLoadReleases: Array<() => void> = [];
let blockNextPersist = false;
let releasePersist: (() => void) | undefined;
let confirmDialog = true;
let JSEvent: typeof Event;
let displayOf: (element: Element) => string;

const stubAPI = {
  Hooks: { PERSISTED_DATA_CHANGED: 'persistedDataChanged' },
  async listSyncedDataKeys(): Promise<string[]> {
    return Object.keys(mem).filter((k) => mem[k] !== '');
  },
  async loadSyncedData(key: string): Promise<string | null> {
    if (failNextLoadForKey === key) {
      failNextLoadForKey = null;
      throw new Error('simulated storage read failure');
    }
    if (holdLoads) {
      await new Promise<void>((resolve) => pendingLoadReleases.push(resolve));
    }
    return mem[key] ?? null;
  },
  async persistDataSynced(data: string, key?: string): Promise<void> {
    if (failNextPersist) {
      failNextPersist = false;
      throw new Error('simulated storage failure');
    }
    if (blockNextPersist) {
      blockNextPersist = false;
      await new Promise<void>((resolve) => { releasePersist = resolve; });
    }
    mem[key ?? 'legacy'] = data;
  },
  async getDayContext(): Promise<{ todayStr: string; startOfNextDayDiffMs: number }> {
    return { todayStr: '2026-11-22', startOfNextDayDiffMs: 0 };
  },
  showSnack(cfg: { msg: string; type?: string }): void {
    snacks.push(cfg);
  },
  async openDialog(cfg: { buttons: Array<{ label: string }> }): Promise<string | undefined> {
    return confirmDialog ? cfg.buttons[cfg.buttons.length - 1]?.label : cfg.buttons[0]?.label;
  },
  registerHook(hook: string, fn: () => void): void {
    registeredHooks.push({ hook, fn });
  },
  onReady(fn: () => void): void {
    queueMicrotask(fn);
  },
};

before(async () => {
  const shell = readFileSync(new URL('../src/index.template.html', import.meta.url), 'utf8').replace(
    '<!--APP_SCRIPT-->',
    '',
  );
  const dom = new JSDOM(shell, { url: 'https://localhost/' });
  const hostStyles = dom.window.document.createElement('style');
  hostStyles.textContent = '.stack { display: flex; }';
  dom.window.document.head.append(hostStyles);
  displayOf = (element) => dom.window.getComputedStyle(element).display;
  const dialogProto = dom.window.HTMLDialogElement.prototype as unknown as Record<string, (() => void) | undefined>;
  dialogProto['showModal'] ??= function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  dialogProto['close'] ??= function (this: HTMLElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new dom.window.Event('close'));
  };
  (globalThis as Record<string, unknown>)['document'] = dom.window.document;
  (globalThis as Record<string, unknown>)['PluginAPI'] = stubAPI;
  JSEvent = dom.window.Event;

  await import('./ui.js');
  // Flush onReady -> boot -> renderAll.
  await new Promise((resolve) => setImmediate(resolve));
});

function view(name: string): HTMLElement {
  const el = document.getElementById(`view-${name}`);
  assert.ok(el, `missing #view-${name}`);
  return el;
}

function buttonsIn(root: HTMLElement | HTMLDialogElement, label: string): HTMLButtonElement[] {
  return [...root.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label);
}

function lastDialog(): HTMLDialogElement {
  const dialogs = document.querySelectorAll('dialog');
  const last = dialogs[dialogs.length - 1];
  assert.ok(last, 'expected an open dialog');
  return last;
}

function submitDialog(dialog: HTMLDialogElement): Promise<void> {
  const form = dialog.querySelector('form');
  assert.ok(form, 'dialog has a form');
  form.dispatchEvent(new JSEvent('submit'));
  return flush();
}

// UI handlers are async; let their awaits and re-render settle.
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function planRecords(): Array<{ id: string; day: string; exercises: Array<{ exerciseId: string; targetReps: number; weight: number; loggedSets: Array<{ reps: number; weight: number; rir: number }>; isComplete: boolean }> }> {
  return Object.keys(mem)
    .filter((k) => k.startsWith('plan:') && mem[k] !== '')
    .map((k) => JSON.parse(mem[k]!));
}

function splitRecords(profileId: string): Array<{ id: string; name: string; exerciseIds: string[] }> {
  return Object.keys(mem)
    .filter((k) => k.startsWith(`split:${profileId}:`) && mem[k] !== '')
    .map((k) => JSON.parse(mem[k]!));
}

function nonDefaultProfileId(): string {
  const key = Object.keys(mem).find((k) => k.startsWith('profile:') && mem[k] !== '');
  assert.ok(key, 'no additional profile exists');
  return key.slice('profile:'.length);
}

/** Opens the hamburger menu and navigates; the menu closes on selection. */
function openMenuAndGo(name: string): void {
  const toggle = document.getElementById('menu-toggle');
  assert.ok(toggle, 'missing #menu-toggle');
  toggle.click();
  assert.equal(document.getElementById('menu')!.hidden, false);
  const item = document.getElementById(`menu-${name}`);
  assert.ok(item, `missing #menu-${name}`);
  item.click();
  assert.equal(document.getElementById('menu')!.hidden, true);
}

const LB = 2.2046226218;
const oneDecimal = (n: number): string => String(Math.round(n * 10) / 10);

test('boots, seeds the six default exercises and renders an empty workout', () => {
  const exKeys = Object.keys(mem).filter((k) => k.startsWith('ex:'));
  assert.equal(exKeys.length, 6);
  assert.ok(view('workout').textContent?.includes('No plan yet'));
  assert.equal(document.getElementById('today')?.textContent, '2026-11-22');
  assert.equal(registeredHooks[0]?.hook, 'persistedDataChanged');
});

test('navigation hides inactive views even when the host styles stack as flex', () => {
  assert.notEqual(displayOf(view('workout')), 'none');
  assert.equal(displayOf(view('history')), 'none');
  assert.equal(displayOf(view('exercises')), 'none');
  openMenuAndGo('exercises');
  assert.equal(displayOf(view('workout')), 'none');
  assert.notEqual(displayOf(view('exercises')), 'none');
  assert.equal(document.getElementById('menu-exercises')!.getAttribute('aria-pressed'), 'true');
  openMenuAndGo('workout');
});

test('the menu includes Settings and opens the settings section', () => {
  openMenuAndGo('settings');
  assert.notEqual(displayOf(view('settings')), 'none');
  assert.equal(displayOf(view('workout')), 'none');
  assert.ok(view('settings').textContent?.includes('Manage users'));
  openMenuAndGo('workout');
});

test('manage users is available only in the settings view', () => {
  openMenuAndGo('settings');
  const manage = document.getElementById('manage-users');
  assert.ok(manage, 'missing Manage users control');
  for (const name of ['workout', 'history', 'exercises', 'progress']) {
    assert.equal(view(name).querySelector('#manage-users'), null);
    assert.notEqual(manage.closest('section'), view(name));
  }
  assert.equal(manage.closest('section'), view('settings'));
  openMenuAndGo('workout');
});

test('closing a dialog removes it instead of leaving it below the page', () => {
  openMenuAndGo('settings');
  document.getElementById('manage-users')!.click();
  const dialog = lastDialog();
  assert.ok(dialog.hasAttribute('open'));
  buttonsIn(dialog, 'Close')[0]!.click();
  assert.equal(document.contains(dialog), false);
});

test('header contains a hamburger menu and a user selector showing the profile name', () => {
  const header = document.querySelector('header.app-header');
  assert.ok(header, 'missing app header');
  assert.ok(header.querySelector('.app-header__row'), 'missing header controls row');
  const toggle = document.getElementById('menu-toggle');
  assert.ok(toggle, 'missing hamburger menu toggle');
  const menu = document.getElementById('menu');
  assert.ok(menu, 'missing section menu');
  assert.equal(toggle.getAttribute('aria-label'), 'Open menu');
  const select = document.getElementById('profile-select') as HTMLSelectElement;
  assert.equal(select.getAttribute('aria-label'), 'Switch user');
  assert.equal(select.selectedOptions[0]?.textContent, 'My workouts');
  assert.equal(
    header.querySelector('.user-switcher .material-icons')?.textContent?.trim(),
    'person',
    'user selector lacks the person icon',
  );
});

test('exercises tab lists the defaults with overload and best-set chips', () => {
  const items = view('exercises').querySelectorAll('.list-item');
  assert.equal(items.length, 6);
  assert.ok(view('exercises').textContent?.includes('Back Squat'));
  assert.ok(view('exercises').textContent?.includes('+2.5%'));
  assert.ok(view('exercises').textContent?.includes('No completed sets'));
});

test('adding a custom exercise persists under the shared exercise key', async () => {
  buttonsIn(view('exercises'), 'Add exercise')[0]!.click();
  const dialog = lastDialog();
  const name = dialog.querySelector('input[id^=name-]') as HTMLInputElement;
  const muscle = dialog.querySelector('input[id^=muscle-]') as HTMLInputElement;
  const overload = dialog.querySelector('input[id^=overload-]') as HTMLInputElement;
  name.value = 'Cable Fly';
  muscle.value = 'Chest';
  overload.value = '3';
  await submitDialog(dialog);
  const exKeys = Object.keys(mem).filter((k) => k.startsWith('ex:'));
  assert.equal(exKeys.length, 7);
  assert.ok(Object.keys(mem).some((key) => key.startsWith('ex:') && key !== 'ex:Cable Fly'));
  assert.ok(view('exercises').textContent?.includes('Cable Fly'));
});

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
  // The planned line shows the ORM the prescription implies at the default RIR 1:
  // Back Squat 3×8 @ 60 kg (Lombardi) = 60·9^0.10 = 74.7 kg.
  assert.ok(view('workout').textContent?.includes('3 × 8 @ 60 kg · ORM 74.7 kg'));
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
  failNextPersist = true;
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
  // Log a weaker second set first, so the session's best set is not its last.
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Log set')[0]!.click();
  await flush();
  const before = JSON.stringify(planRecords());
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Mark complete')[0]!.click();
  await flush();
  assert.notEqual(JSON.stringify(planRecords()), before);
  const firstCard = view('workout').querySelector('.card') as HTMLElement;
  assert.ok(firstCard.textContent?.includes('Complete'));
  assert.ok(firstCard.textContent?.includes('8×60 kg @ RIR 1'));
  // The card's top-right chip shows the session's best set (highest ORM), not
  // the weaker set logged last: 99 reps at 60 kg with RIR 2 scores
  // 60·101^0.10 ≈ 95.2 kg versus 60·9^0.10 ≈ 74.7 kg for 8 reps.
  const headerChip = firstCard.querySelector('h3')!.nextElementSibling as HTMLElement;
  assert.ok(headerChip.classList.contains('chip'));
  assert.ok(headerChip.textContent?.includes('99×60 kg · 95.2 kg ORM'));
  assert.ok(!headerChip.textContent?.includes('8×60'));

  const progress = view('progress');
  // The completed back-squat session's best set is 99 reps at 60 kg with RIR 2.
  // Lombardi (reps > 10): 60·(99+2)^0.10 ≈ 95.2 kg.
  assert.ok(progress.textContent?.includes('Completed sessions: 1'));
  assert.ok(progress.textContent?.includes('Best estimated ORM: 95.2 kg'));
  assert.ok(progress.textContent?.includes('Last session ORM: 95.2 kg'));
  assert.ok(progress.textContent?.includes('Best set: 99×60 kg @ RIR 2'));
  assert.ok(!progress.textContent?.includes('Total volume'));
  // Every other exercise still shows zero completed sessions.
  assert.equal(progress.textContent?.split('Completed sessions: 0').length, 7); // 6 remaining exercises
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

test('the progress graph shows session ORM and skips incomplete work', () => {
  openMenuAndGo('progress');
  const cards = [...view('progress').querySelectorAll('.card')] as HTMLElement[];
  const squat = cards.find((c) => c.querySelector('h3')?.textContent === 'Back Squat')!;
  // One completed session so far: a single centered point, no broken scale.
  const dots = squat.querySelectorAll('circle[data-orm]');
  assert.equal(dots.length, 1);
  assert.equal(dots[0]!.getAttribute('data-orm'), '95.2');
  assert.equal(dots[0]!.getAttribute('data-day'), '2026-11-22');
  assert.match(squat.querySelector('svg')!.getAttribute('aria-label')!, /1 completed session/);

  // The logged-but-incomplete bench session contributes no graph point.
  const bench = cards.find((c) => c.querySelector('h3')?.textContent === 'Bench Press')!;
  assert.equal(bench.querySelectorAll('svg').length, 0);
  assert.ok(bench.textContent?.includes('No completed sessions yet'));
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
  failNextPersist = true;
  chip.click();
  await flush();
  assert.equal(planRecords()[0]!.exercises[0]!.loggedSets.length, 2);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Could not complete the action'));
  chip.click();
  await flush();
  assert.equal(planRecords()[0]!.exercises[0]!.loggedSets.length, 1);
  assert.ok(!view('progress').textContent?.includes('Best set: 99×60 kg @ RIR 2'));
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
  blockNextPersist = true;
  buttonsIn(view('workout').querySelector('.card') as HTMLElement, 'Log set')[0]!.click();
  await flush();
  select.value = 'default';
  select.dispatchEvent(new JSEvent('change'));
  assert.equal(select.value, otherId);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Please wait'));
  assert.ok(releasePersist);
  releasePersist();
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

  failNextPersist = true;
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

  confirmDialog = false;
  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 1);
  confirmDialog = true;

  failNextPersist = true;
  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 1);
  assert.ok(snacks[snacks.length - 1]?.msg.includes('Could not complete the action'));

  buttonsIn(history, 'Delete')[0]!.click();
  await flush();
  assert.equal(history.querySelectorAll('li').length, 0);
  assert.ok(view('workout').textContent?.includes('No plan yet'));
  assert.ok(view('progress').textContent?.includes('Completed sessions: 0'));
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
  confirmDialog = false;
  buttonsIn(manage, 'Delete user')[0]!.click();
  await flush();
  assert.ok(mem[`profile:${userId}`]);

  confirmDialog = true;
  failNextPersist = true;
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
  failNextLoadForKey = 'settings:default';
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

  holdLoads = true;
  try {
    registeredHooks[0]!.fn();
    await flush();
    assert.ok(pendingLoadReleases.length > 1, 'matching records should be loading together');
  } finally {
    holdLoads = false;
    for (const release of pendingLoadReleases.splice(0)) release();
  }
  await flush();
  assert.ok(state.store.plans.some((plan) => plan.id === 'concurrent-plan'));
  assert.ok(state.store.exercises.some((exercise) => exercise.id === 'concurrent-exercise'));
});
