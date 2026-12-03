import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

import { state } from './state.js';

export interface SmokeControls {
  failNextPersist: boolean;
  failNextLoadForKey: string | null;
  holdLoads: boolean;
  pendingLoadReleases: Array<() => void>;
  blockNextPersist: boolean;
  releasePersist?: () => void;
  confirmDialog: boolean;
}

export interface SmokePlan {
  id: string;
  day: string;
  exercises: Array<{
    exerciseId: string;
    targetReps: number;
    weight: number;
    loggedSets: Array<{ reps: number; weight: number; rir: number }>;
    isComplete: boolean;
  }>;
}

export interface SmokeSplit {
  id: string;
  name: string;
  exerciseIds: string[];
}

export interface SmokeHarness {
  mem: Record<string, string>;
  state: typeof state;
  dom: JSDOM;
  snacks: Array<{ msg: string; type?: string }>;
  registeredHooks: Array<{ hook: string; fn: () => void }>;
  controls: SmokeControls;
  JSEvent: typeof Event;
  displayOf: (element: Element) => string;
  view: (name: string) => HTMLElement;
  buttonsIn: (root: HTMLElement | HTMLDialogElement, label: string) => HTMLButtonElement[];
  lastDialog: () => HTMLDialogElement;
  submitDialog: (dialog: HTMLDialogElement) => Promise<void>;
  flush: () => Promise<void>;
  planRecords: () => SmokePlan[];
  splitRecords: (profileId: string) => SmokeSplit[];
  nonDefaultProfileId: () => string;
  openMenuAndGo: (name: string) => void;
}

export async function createSmokeHarness(): Promise<SmokeHarness> {
  const mem: Record<string, string> = {};
  const registeredHooks: Array<{ hook: string; fn: () => void }> = [];
  const snacks: Array<{ msg: string; type?: string }> = [];
  const controls: SmokeControls = {
    failNextPersist: false,
    failNextLoadForKey: null,
    holdLoads: false,
    pendingLoadReleases: [],
    blockNextPersist: false,
    confirmDialog: true,
  };
  const stubAPI = {
    Hooks: { PERSISTED_DATA_CHANGED: 'persistedDataChanged' },
    async listSyncedDataKeys(): Promise<string[]> {
      return Object.keys(mem).filter((key) => mem[key] !== '');
    },
    async loadSyncedData(key: string): Promise<string | null> {
      if (controls.failNextLoadForKey === key) {
        controls.failNextLoadForKey = null;
        throw new Error('simulated storage read failure');
      }
      if (controls.holdLoads) {
        await new Promise<void>((resolve) => controls.pendingLoadReleases.push(resolve));
      }
      return mem[key] ?? null;
    },
    async persistDataSynced(data: string, key?: string): Promise<void> {
      if (controls.failNextPersist) {
        controls.failNextPersist = false;
        throw new Error('simulated storage failure');
      }
      if (controls.blockNextPersist) {
        controls.blockNextPersist = false;
        await new Promise<void>((resolve) => { controls.releasePersist = resolve; });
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
      return controls.confirmDialog ? cfg.buttons[cfg.buttons.length - 1]?.label : cfg.buttons[0]?.label;
    },
    registerHook(hook: string, fn: () => void): void {
      registeredHooks.push({ hook, fn });
    },
    onReady(fn: () => void): void {
      queueMicrotask(fn);
    },
  };

  const shell = readFileSync(new URL('../src/index.template.html', import.meta.url), 'utf8').replace(
    '<!--APP_SCRIPT-->',
    '',
  );
  const dom = new JSDOM(shell, { url: 'https://localhost/' });
  const hostStyles = dom.window.document.createElement('style');
  hostStyles.textContent = '.stack { display: flex; }';
  dom.window.document.head.append(hostStyles);
  const displayOf = (element: Element): string => dom.window.getComputedStyle(element).display;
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
  const JSEvent = dom.window.Event;

  await import('./ui.js');
  await new Promise((resolve) => setImmediate(resolve));

  function view(name: string): HTMLElement {
    const el = document.getElementById(`view-${name}`);
    assert.ok(el, `missing #view-${name}`);
    return el;
  }

  function buttonsIn(root: HTMLElement | HTMLDialogElement, label: string): HTMLButtonElement[] {
    return [...root.querySelectorAll('button')].filter((button) => button.textContent?.trim() === label);
  }

  function lastDialog(): HTMLDialogElement {
    const dialogs = document.querySelectorAll('dialog');
    const last = dialogs[dialogs.length - 1];
    assert.ok(last, 'expected an open dialog');
    return last;
  }

  function flush(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  async function submitDialog(dialog: HTMLDialogElement): Promise<void> {
    const form = dialog.querySelector('form');
    assert.ok(form, 'dialog has a form');
    form.dispatchEvent(new JSEvent('submit'));
    await flush();
  }

  function planRecords(): SmokePlan[] {
    return Object.keys(mem)
      .filter((key) => key.startsWith('plan:') && mem[key] !== '')
      .map((key) => JSON.parse(mem[key]!));
  }

  function splitRecords(profileId: string): SmokeSplit[] {
    return Object.keys(mem)
      .filter((key) => key.startsWith(`split:${profileId}:`) && mem[key] !== '')
      .map((key) => JSON.parse(mem[key]!));
  }

  function nonDefaultProfileId(): string {
    const key = Object.keys(mem).find((item) => item.startsWith('profile:') && mem[item] !== '');
    assert.ok(key, 'no additional profile exists');
    return key.slice('profile:'.length);
  }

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

  return {
    mem,
    state,
    dom,
    snacks,
    registeredHooks,
    controls,
    JSEvent,
    displayOf,
    view,
    buttonsIn,
    lastDialog,
    submitDialog,
    flush,
    planRecords,
    splitRecords,
    nonDefaultProfileId,
    openMenuAndGo,
  };
}
