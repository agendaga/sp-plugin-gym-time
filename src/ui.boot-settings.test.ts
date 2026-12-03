import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSmokeHarness } from './ui-smoke-harness.js';

const { mem, registeredHooks, snacks, controls, JSEvent, displayOf, view, buttonsIn, lastDialog, submitDialog, flush, planRecords, splitRecords, nonDefaultProfileId, openMenuAndGo, state } = await createSmokeHarness();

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
