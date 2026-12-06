import { newId, type Profile, type WorkoutSplit } from './domain.js';
import { PluginAPI, snack } from './plugin.js';
import {
  closeDialog,
  dialogForm,
  el,
  field,
  icon,
  showDialog,
} from './dom.js';
import {
  deleteSplitRecord,
  deleteUserRecords,
  loadStore,
  saveProfile,
  saveSplit,
  saveUserSettings,
} from './storage.js';
import { DEFAULT_PROFILE, exerciseById, state } from './state.js';

export interface SettingsDeps {
  renderAll: () => void;
  perform: (action: () => Promise<void>) => Promise<void>;
}

export function renderSettingsTab(section: HTMLElement, deps: SettingsDeps): void {
  section.replaceChildren();
  section.append(el('h2', {}, 'Settings'));

  const current = state.profiles.find((profile) => profile.id === state.activeProfile);
  section.append(el('h3', {}, 'Users'));
  section.append(el('p', { class: 'text-muted' },
    `Current user: ${current?.name ?? state.activeProfile}. Workouts, splits and the weight unit are per user; exercise definitions are shared.`));
  section.append(el('p', {},
    el('button', { id: 'manage-users', type: 'button', onclick: () => openManageUsersDialog(deps) }, 'Manage users'),
  ));

  section.append(el('h3', {}, 'Weight units'));
  section.append(el('p', { class: 'text-muted' },
    'Weights are always stored and progressed in kilograms. Pounds convert the display and inputs; logged pound values are rounded back to the nearest 0.05 kg.'));
  const units = el('fieldset', { class: 'stack', role: 'radiogroup', 'aria-label': 'Weight unit' });
  for (const value of ['kg', 'lb'] as const) {
    const radio = el('input', {
      type: 'radio',
      name: 'weight-unit',
      value,
      id: `unit-${value}`,
    }) as HTMLInputElement;
    radio.checked = state.unit === value;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      void deps.perform(async () => {
        await saveUserSettings(state.activeProfile, { unit: value });
        state.unit = value;
        deps.renderAll();
      });
    });
    units.append(el('label', { for: `unit-${value}` }, radio,
      value === 'kg' ? ' Kilograms (kg)' : ' Pounds (lb)'));
  }
  section.append(units);

  section.append(el('h3', {}, 'Workout splits'));
  section.append(el('p', { class: 'text-muted' },
    'A split groups shared exercises for this user. Generate a workout from a split to plan exactly those exercises.'));
  section.append(el('div', { class: 'row' },
    el('span', { class: 'grow' }),
    el('button', { class: 'btn-primary', onclick: () => void openSplitDialog(undefined, deps) }, 'Add split'),
  ));
  if (state.store.splits.length === 0) {
    section.append(el('div', { class: 'empty-state' }, 'No splits yet.'));
  }
  const list = el('ul', { class: 'list' });
  for (const split of state.store.splits) {
    const names = split.exerciseIds
      .map((id) => exerciseById(id)?.name ?? `${id} (missing)`)
      .join(', ') || 'No exercises';
    list.append(el('li', { class: 'list-item' },
      el('div', { class: 'grow stack' },
        el('strong', {}, split.name),
        el('span', { class: 'text-muted text-sm' }, names),
      ),
      el('button', {
        class: 'btn-icon',
        'aria-label': `Edit split ${split.name}`,
        onclick: () => void openSplitDialog(split, deps),
      }, icon('edit')),
      el('button', {
        class: 'btn-icon btn-danger',
        'aria-label': `Delete split ${split.name}`,
        onclick: () => void deps.perform(() => confirmDeleteSplit(split, deps)),
      }, icon('delete')),
    ));
  }
  section.append(list);
}

async function confirmDeleteSplit(split: WorkoutSplit, deps: SettingsDeps): Promise<void> {
  const result = await PluginAPI.openDialog({
    title: 'Delete split',
    content: `Delete the split "${split.name}"? Workouts already generated from it are untouched.`,
    buttons: [{ label: 'Cancel' }, { label: 'Delete split', color: 'warn', raised: true }],
  });
  if (result !== 'Delete split') return;
  await deleteSplitRecord(split.id, state.activeProfile);
  state.store.splits = state.store.splits.filter((item) => item.id !== split.id);
  deps.renderAll();
  snack(`Deleted split ${split.name}`, 'SUCCESS');
}

function openSplitDialog(existing: WorkoutSplit | undefined, deps: SettingsDeps): void {
  const dialog = el('dialog');
  const name = el('input', {
    id: `split-name-${existing?.id ?? 'new'}`,
    type: 'text',
    value: existing?.name ?? '',
  });
  const chooser = el('fieldset', { class: 'stack' });
  const boxes: Array<{ id: string; box: HTMLInputElement }> = [];
  for (const def of [...state.store.exercises].sort((a, b) => a.name.localeCompare(b.name))) {
    const box = el('input', { type: 'checkbox', value: def.id }) as HTMLInputElement;
    box.checked = existing?.exerciseIds.includes(def.id) ?? false;
    boxes.push({ id: def.id, box });
    chooser.append(el('label', {}, box, ` ${def.name}`));
  }

  const submit = async (): Promise<void> => {
    const splitName = name.value.trim();
    if (!splitName) {
      snack('Enter a split name', 'WARNING');
      return;
    }
    const split: WorkoutSplit = {
      id: existing?.id ?? newId(),
      name: splitName,
      exerciseIds: boxes.filter((item) => item.box.checked).map((item) => item.id),
    };
    try {
      await saveSplit(split, state.activeProfile);
    } catch (e) {
      snack(`Could not save the split: ${String(e)}`, 'ERROR');
      return;
    }
    const idx = state.store.splits.findIndex((item) => item.id === split.id);
    if (idx >= 0) state.store.splits[idx] = split;
    else state.store.splits.push(split);
    closeDialog(dialog);
    deps.renderAll();
    snack(`Saved split ${split.name}`, 'SUCCESS');
  };

  dialog.append(el('div', { class: 'stack' },
    el('h2', {}, existing ? `Edit split ${existing.name}` : 'Add split'),
    dialogForm(dialog, el('div', { class: 'stack' }, field('Name', name), chooser), 'Save', () => void deps.perform(submit)),
  ));
  showDialog(dialog);
}

function openManageUsersDialog(deps: SettingsDeps): void {
  const dialog = el('dialog');
  const list = el('fieldset', { class: 'stack' });
  const choices = state.profiles.map((profile) => {
    const radio = el('input', { type: 'radio', name: 'manage-user', value: profile.id }) as HTMLInputElement;
    radio.checked = profile.id === state.activeProfile;
    list.append(el('label', {}, radio, ` ${profile.name}${profile.id === DEFAULT_PROFILE ? ' (default)' : ''}`));
    return radio;
  });
  const addName = el('input', { id: 'profile-name', type: 'text', value: '' });
  const renameName = el('input', {
    id: 'rename-profile-name',
    type: 'text',
    value: state.profiles.find((profile) => profile.id === state.activeProfile)?.name ?? '',
  });
  for (const radio of choices) {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      renameName.value = state.profiles.find((profile) => profile.id === radio.value)?.name ?? '';
    });
  }

  const addAction = async (): Promise<void> => {
    const trimmed = addName.value.trim();
    if (!trimmed) {
      snack('Enter a user name', 'WARNING');
      return;
    }
    const profile: Profile = { id: newId(), name: trimmed };
    await saveProfile(profile);
    await loadStore(profile.id);
    state.activeProfile = profile.id;
    state.selectedPlanId = null;
    closeDialog(dialog);
    deps.renderAll();
  };

  const renameAction = async (): Promise<void> => {
    const selected = choices.find((radio) => radio.checked)?.value;
    const profile = state.profiles.find((item) => item.id === selected);
    const trimmed = renameName.value.trim();
    if (!profile || !trimmed) {
      snack(profile ? 'Enter a user name' : 'Select a user', 'WARNING');
      return;
    }
    await saveProfile({ id: profile.id, name: trimmed });
    profile.name = trimmed;
    closeDialog(dialog);
    deps.renderAll();
  };

  const deleteAction = async (): Promise<void> => {
    const selected = choices.find((radio) => radio.checked)?.value;
    if (!selected || selected === DEFAULT_PROFILE) {
      snack(selected === DEFAULT_PROFILE ? 'The default My workouts profile cannot be deleted' : 'Select a user', 'WARNING');
      return;
    }
    const profile = state.profiles.find((item) => item.id === selected);
    if (!profile) return;
    const result = await PluginAPI.openDialog({
      title: 'Delete user',
      content: `Permanently delete "${profile.name}" and that user's workouts, splits, unit setting and profile exercise overrides? Shared exercise definitions and other users remain.`,
      buttons: [{ label: 'Cancel' }, { label: 'Delete user', color: 'warn', raised: true }],
    });
    if (result !== 'Delete user') return;
    await deleteUserRecords(selected);
    if (state.activeProfile === selected) {
      state.activeProfile = DEFAULT_PROFILE;
      state.profiles = state.profiles.filter((item) => item.id !== selected);
      state.store = { exercises: [], plans: [], splits: [] };
      state.unit = 'kg';
      state.selectedPlanId = null;
      try {
        await loadStore(DEFAULT_PROFILE);
      } catch {
        snack('The user was deleted, but default data could not be loaded. Reload the plugin to retry.', 'WARNING');
      }
    } else {
      state.profiles = state.profiles.filter((item) => item.id !== selected);
    }
    closeDialog(dialog);
    deps.renderAll();
  };

  dialog.append(el('div', { class: 'stack' },
    el('h2', {}, 'Manage users'),
    el('h3', {}, 'Users'),
    list,
    el('h3', {}, 'Add user'),
    dialogForm(dialog, field('Name', addName), 'Add user', () => void deps.perform(addAction)),
  ));
  dialog.append(el('div', { class: 'stack' },
    el('h3', {}, 'Rename selected user'),
    field('Name', renameName),
    el('div', { class: 'actions' },
      el('button', { class: 'btn-primary', type: 'button', onclick: () => void deps.perform(renameAction) }, 'Rename user'),
      el('button', { class: 'btn-danger', type: 'button', onclick: () => void deps.perform(deleteAction) }, 'Delete user'),
      el('button', { class: 'btn-text', type: 'button', onclick: () => closeDialog(dialog) }, 'Close'),
    ),
  ));
  showDialog(dialog);
}
