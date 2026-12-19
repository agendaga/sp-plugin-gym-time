/**
 * Iframe UI for the Gym Time plugin.
 * Each exercise, workout plan, split and per-user setting is stored under its
 * own synced key. Weights are canonical kilograms; the per-user unit only
 * converts display and input at this layer.
 */
import {
  DEFAULT_RIR,
  SET_REPS_MAX,
  RIR_MAX,
  ParseError,
  assessProgress,
  estimateOrm,
  generatePlan,
  newId,
  nextTarget,
  parseExerciseDef,
  parseLoggedSet,
  progressionBasisSet,
  sessionOrm,
  setOrm,
  type ExerciseDef,
  type LoggedSet,
  type PlannedExercise,
  type WorkoutPlan,
} from './domain.js';
import { ormTrendChart } from './chart.js';
import { callout, closeDialog, dialogForm, el, field, icon, showDialog } from './dom.js';
import { PluginAPI, snack } from './plugin.js';
import { renderSettingsTab } from './settings.js';
import { DEFAULT_PROFILE, exerciseById, state } from './state.js';
import {
  dayKey,
  deleteExercise,
  deletePlanRecord,
  loadStore,
  saveExercise,
  savePlan,
  seedDefaults,
} from './storage.js';

/** Pounds per kilogram; the only conversion constant in the plugin. */
const LB_PER_KG = 2.2046226218;

let busy = false;
let refreshPending = false;

async function deletePlan(plan: WorkoutPlan): Promise<void> {
  const count = plan.exercises.reduce((total, exercise) => total + exercise.loggedSets.length, 0);
  const result = await PluginAPI.openDialog({
    title: 'Delete workout',
    content: `Permanently delete the workout on ${plan.day} and its ${count} logged sets? This cannot be undone.`,
    buttons: [{ label: 'Cancel' }, { label: 'Delete workout', color: 'warn', raised: true }],
  });
  if (result !== 'Delete workout') return;
  await deletePlanRecord(plan.id, state.activeProfile);
  state.store.plans = state.store.plans.filter((item) => item.id !== plan.id);
  if (state.selectedPlanId === plan.id) state.selectedPlanId = null;
  renderAll();
  snack('Workout deleted', 'SUCCESS');
}

async function perform(action: () => Promise<void>): Promise<void> {
  if (busy) {
    snack('Please wait for the current action to finish', 'INFO');
    return;
  }
  busy = true;
  try {
    await action();
  } catch (e) {
    console.error('[gym-time]', e);
    snack(`Could not complete the action: ${String(e)}`, 'ERROR');
  } finally {
    busy = false;
    if (refreshPending) void refresh();
  }
}

async function refresh(): Promise<void> {
  if (busy) {
    refreshPending = true;
    return;
  }
  refreshPending = false;
  await perform(async () => {
    await loadStore();
    renderAll();
  });
}

/**
 * Weight display in the active profile's unit. Kilogram values pass through
 * (already 0.5-stepped or one-decimal ORM estimates); pounds convert and
 * round to the nearest 0.5 lb. Suffix every label with the active unit.
 */
function toDisplayWeight(kg: number): number {
  return state.unit === 'lb'
    ? Math.round(kg * LB_PER_KG * 2) / 2
    : Math.round(kg * 10) / 10;
}

function fmtWeight(kg: number): string {
  return String(toDisplayWeight(kg));
}

/**
 * Convert an entered display weight back to canonical kg at the input
 * boundary. Pounds snap to the nearest 0.05 kg; kilograms pass through as
 * entered.
 */
function fromDisplayWeight(value: number): number {
  return state.unit === 'lb'
    ? Math.round((value / LB_PER_KG) * 20) / 20
    : value;
}

/** Bar weight and per-side plate sizes, descending, in display units. */
const PLATE_SETS: Record<'kg' | 'lb', { bar: number; plates: number[] }> = {
  kg: { bar: 20, plates: [20, 15, 10, 5, 1] },
  lb: { bar: 45, plates: [45, 35, 25, 10, 5, 2.5] },
};

interface PlateBreakdown {
  /** Bar weight in display units, or null in barless mode. */
  bar: number | null;
  /** Plates largest first, unlimited counts; per side when the bar is included. */
  sequence: Array<{ plate: number; count: number }>;
  achieved: number;
  exact: boolean;
}

/**
 * Greedy largest-first plate loading for one display-unit target weight,
 * unlimited plate counts. With the bar included, plates pair per side and
 * the bar weight is subtracted first; in barless mode the whole target is
 * loaded as one flat sequence with no bar. All plate and bar weights are
 * exact binary values, so the achieved total needs no rounding.
 */
function plateBreakdown(unit: 'kg' | 'lb', target: number, includeBar = true): PlateBreakdown {
  const { bar, plates } = PLATE_SETS[unit];
  const factor = includeBar ? 2 : 1;
  let remaining = target - (includeBar ? bar : 0);
  const sequence: PlateBreakdown['sequence'] = [];
  for (const plate of plates) {
    const count = Math.floor((remaining + 1e-9) / (plate * factor));
    if (count > 0) {
      sequence.push({ plate, count });
      remaining -= count * plate * factor;
    }
  }
  const achieved = (includeBar ? bar : 0) +
    sequence.reduce((total, p) => total + p.count * p.plate * factor, 0);
  return { bar: includeBar ? bar : null, sequence, achieved, exact: Math.abs(target - achieved) < 1e-9 };
}

/**
 * Progression basis set of the most recent completed session for one
 * exercise, across all plans: the lowest-ORM set among the session's
 * highest-ORM target sets (the lowest set's ORM when fewer sets were
 * logged). The same ORM the next-workout load target builds on.
 */
function progressionBasis(exerciseId: string, targetSets: number): LoggedSet | null {
  const sessions = assessProgress(exerciseId, state.store.plans).sessions;
  const lastSession = sessions[sessions.length - 1];
  return progressionBasisSet(lastSession?.sets ?? [], targetSets);
}

/** "8×60 kg · 74.7 kg ORM" — the basis-set summary the chip and the workout card line share. */
function progressionSetSummary(basisSet: LoggedSet): string {
  return `${basisSet.reps}×${fmtWeight(basisSet.weight)} ${state.unit} · ${fmtWeight(setOrm(basisSet))} ${state.unit} ORM`;
}

function progressionSetChip(exerciseId: string, targetSets: number): HTMLElement {
  const basisSet = progressionBasis(exerciseId, targetSets);
  if (!basisSet) {
    return el('span', { class: 'chip text-muted' }, 'No completed sets');
  }
  return el(
    'span',
    {
      class: 'chip',
      title: 'The set whose ORM anchors the next workout\u2019s load target',
    },
    `Progression set: ${progressionSetSummary(basisSet)}`,
  );
}

async function todayStr(): Promise<string> {
  if (typeof PluginAPI.getDayContext === 'function') {
    return (await PluginAPI.getDayContext()).todayStr;
  }
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// --- workout tab ----------------------------------------------------------

function latestPlan(): WorkoutPlan | undefined {
  return state.store.plans[0];
}

function selectedPlan(): WorkoutPlan | undefined {
  return state.store.plans.find((plan) => plan.id === state.selectedPlanId) ?? latestPlan();
}

function renderHistoryTab(section: HTMLElement): void {
  section.replaceChildren(el('h2', {}, 'Workout history'));
  if (state.store.plans.length === 0) {
    section.append(el('div', { class: 'empty-state' }, 'No workouts yet.'));
    return;
  }
  const list = el('ul', { class: 'list' });
  for (const plan of state.store.plans) {
    const completed = plan.exercises.filter((exercise) => exercise.isComplete).length;
    list.append(el('li', { class: 'list-item' },
      el('div', { class: 'grow' },
        el('strong', {}, plan.day),
        el('p', { class: 'text-muted text-sm' },
          `${plan.exercises.map((exercise) => exerciseById(exercise.exerciseId)?.name ?? exercise.exerciseId).join(', ') || 'No exercises'} · ${completed} complete`,
        ),
      ),
      el('button', { onclick: () => {
        state.selectedPlanId = plan.id;
        renderAll();
        showTab('workout');
      } }, 'View / edit'),
      el('button', {
        class: 'btn-danger',
        'aria-label': `Delete workout on ${plan.day}`,
        onclick: () => void perform(() => deletePlan(plan)),
      }, 'Delete'),
    ));
  }
  section.append(list);
}

function renderWorkoutTab(section: HTMLElement): void {
  section.replaceChildren();
  if (!state.storageSupported) {
    section.append(
      callout(
        'This host has no listSyncedDataKeys(); the plugin needs a newer Super Productivity version.',
        'danger',
      ),
    );
    return;
  }
  const plan = selectedPlan();
  section.append(
    el(
      'div',
      { class: 'row' },
      el('h2', { class: 'grow' }, 'Workout'),
      el(
        'button',
        { class: 'btn-primary', onclick: () => void openGenerateDialog() },
        'Generate next workout',
      ),
    ),
  );
  if (!plan) {
    section.append(
      el('div', { class: 'empty-state' }, 'No plan yet. Generate one from your recent completed work.'),
    );
    return;
  }
  const date = el('input', { type: 'date', value: plan.day, 'aria-label': 'Workout date' });
  section.append(el('div', { class: 'row' },
    el('label', {}, 'Workout date ', date),
    el('button', { onclick: () => void perform(async () => {
      if (!date.value || !date.validity.valid) {
        snack('Enter a valid workout date', 'WARNING');
        return;
      }
      const oldDay = plan.day;
      plan.day = date.value;
      try {
        await savePlan(plan, state.activeProfile);
      } catch (e) {
        plan.day = oldDay;
        throw e;
      }
      state.store.plans.sort((a, b) => dayKey(b).localeCompare(dayKey(a)));
      renderAll();
    }) }, 'Save date'),
    el('button', { onclick: () => openAddExerciseDialog(plan) }, 'Add exercise'),
  ));
  if (plan.exercises.length === 0) {
    section.append(el('div', { class: 'empty-state' }, 'This plan is empty. Generate a new one.'));
    return;
  }
  for (const planned of plan.exercises) {
    section.append(plannedExerciseCard(plan, planned));
  }
}

/**
 * Wraps a workout-card input in a floating-label field: the label shows
 * inside the box at all times, centered while the input is empty and as a
 * small label in the box's upper area once it has a value, so the two never
 * overlap. The visible label only duplicates the input's aria-label, which
 * stays the accessible name.
 */
function withFloatingLabel(input: HTMLInputElement, labelText: string): HTMLElement {
  const label = el(
    'span',
    { class: 'float-label text-muted text-sm', 'aria-hidden': 'true' },
    labelText,
  );
  const wrap = el('span', { class: 'float-field' }, input, label);
  const update = (): void => {
    wrap.classList.toggle('is-filled', input.value.trim() !== '');
  };
  input.addEventListener('input', update);
  update();
  return wrap;
}

function plannedExerciseCard(plan: WorkoutPlan, planned: PlannedExercise): HTMLElement {
  const def = exerciseById(planned.exerciseId);
  const name = def?.name ?? planned.exerciseId;

  const repsInput = el('input', {
    type: 'number',
    min: '1',
    max: String(SET_REPS_MAX),
    step: '1',
    value: String(planned.targetReps),
    'aria-label': 'Reps',
  });
  const weightInput = el('input', {
    type: 'number',
    min: '0',
    step: '0.5',
    value: String(toDisplayWeight(planned.weight)),
    'aria-label': `Weight (${state.unit})`,
  });
  const rirInput = el('input', {
    type: 'number',
    min: '0',
    max: String(RIR_MAX),
    step: '1',
    value: String(DEFAULT_RIR),
    'aria-label': 'RIR (reps in reserve)',
  });
  // Floating labels fold the old trailing unit spans into the boxes: the
  // weight label carries the unit, and RIR spells out its full name.
  const repsField = withFloatingLabel(repsInput, 'Reps');
  const weightField = withFloatingLabel(weightInput, `Weight (${state.unit})`);
  const rirField = withFloatingLabel(rirInput, 'Reps in Reserve');

  // Live ORM preview for the values currently in the three inputs, so the
  // user sees what the next log would score before logging it. Display
  // only: it reuses the logging parse rules and never saves anything.
  const ormPreview = el('span', { 'aria-live': 'polite' });
  const updateOrmPreview = (): void => {
    let orm: number | null = null;
    if (
      repsInput.value.trim() !== '' && weightInput.value.trim() !== '' &&
      rirInput.value.trim() !== ''
    ) {
      try {
        orm = setOrm(parseLoggedSet({
          reps: Number(repsInput.value),
          weight: fromDisplayWeight(Number(weightInput.value)),
          rir: Number(rirInput.value),
        }));
      } catch {
        // Unusable values (negative weight, out-of-range reps or RIR, …)
        // keep the muted placeholder instead of a wrong estimate.
      }
    }
    if (orm === null) {
      ormPreview.className = 'text-muted text-sm';
      ormPreview.textContent = 'Enter reps, weight and RIR';
      return;
    }
    ormPreview.className = 'chip';
    ormPreview.textContent = `≈ ${fmtWeight(orm)} ${state.unit} ORM`;
  };

  // Collapsible extras below the inputs: the live ORM preview and a plate
  // calculator for the weight input. Collapsed by default; both recompute on
  // input events even while hidden. Display only: nothing is saved.
  const extrasId = newId();
  const extras = el('div', { class: 'stack', id: extrasId, hidden: '' });
  const caretIcon = icon('expand_more');
  const caret = el(
    'button',
    {
      class: 'btn-icon',
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': extrasId,
      'aria-label': 'Toggle extras',
      onclick: () => {
        const open = extras.hidden;
        extras.hidden = !open;
        caret.setAttribute('aria-expanded', String(open));
        caretIcon.textContent = open ? 'expand_less' : 'expand_more';
      },
    },
    caretIcon,
  );

  // Plate loading for the weight currently in the weight input, in the
  // active unit. Checked, the standard barbell plus greedy largest-first
  // plates per side; unchecked, one flat sequence over the whole weight
  // with no bar. Display only: nothing is saved.
  const barToggle = el('input', {
    id: `bar-toggle-${newId()}`,
    type: 'checkbox',
    checked: '',
    'aria-label': 'Include bar',
    onchange: () => updatePlates(),
  });
  const barToggleRow = el('label', { class: 'row text-sm' }, barToggle, 'Bar');
  const plateLine = el('span', { class: 'plate-line' });
  const updatePlates = (): void => {
    const raw = weightInput.value.trim();
    const target = Number(raw);
    if (raw === '' || !Number.isFinite(target)) {
      plateLine.className = 'plate-line text-muted text-sm';
      plateLine.textContent = 'Enter a weight';
      return;
    }
    const includeBar = barToggle.checked;
    const { bar, sequence, achieved, exact } = plateBreakdown(state.unit, target, includeBar);
    const aim = exact
      ? `${achieved} ${state.unit}`
      : `${achieved} ${state.unit} (target ${raw} ${state.unit})`;
    if (includeBar) {
      if (target <= (bar ?? 0)) {
        plateLine.className = 'plate-line text-muted text-sm';
        plateLine.textContent = 'Lighter than the bar';
        return;
      }
      const perSide = sequence.map((p) => `${p.count}×${p.plate}`).join(' + ');
      plateLine.className = 'plate-line text-sm';
      plateLine.textContent = sequence.length
        ? `Bar ${bar} ${state.unit} + per side: ${perSide} → ${aim}`
        : `Bar ${bar} ${state.unit} → ${aim}`;
      return;
    }
    if (sequence.length === 0) {
      plateLine.className = 'plate-line text-muted text-sm';
      plateLine.textContent = 'No plates fit';
      return;
    }
    const flat = sequence.map((p) => `${p.count}×${p.plate}`).join(' + ');
    plateLine.className = 'plate-line text-sm';
    plateLine.textContent = `${flat} → ${aim}`;
  };
  extras.append(ormPreview, el('div', { class: 'row' }, barToggleRow, plateLine));
  for (const input of [repsInput, weightInput, rirInput]) {
    input.addEventListener('input', () => {
      updateOrmPreview();
      updatePlates();
    });
  }
  updateOrmPreview();
  updatePlates();

  // Two labeled lines above the logged sets: the plan's prescription and
  // the basis set the next-workout load target builds on. The progression
  // line keeps the chip's old tooltip; "—" when no completed session
  // anchors it yet.
  const goalRow = el(
    'p',
    { class: 'text-muted' },
    `Goal set: ${planned.targetSets} × ${planned.targetReps} @ ${fmtWeight(planned.weight)} ${state.unit} · ORM ${fmtWeight(estimateOrm(planned.weight, planned.targetReps, DEFAULT_RIR))} ${state.unit}`,
  );
  const basisSet = progressionBasis(planned.exerciseId, planned.targetSets);
  const progressionRow = basisSet
    ? el(
        'p',
        {
          class: 'text-muted',
          title: 'The set whose ORM anchors the next workout\u2019s load target',
        },
        `Progression set: ${progressionSetSummary(basisSet)}`,
      )
    : el('p', { class: 'text-muted' }, 'Progression set: —');

  const loggedRow = el('div', { class: 'row' });
  if (planned.loggedSets.length === 0) {
    loggedRow.append(el('span', { class: 'text-muted text-sm' }, 'No sets logged yet.'));
  } else {
    for (const [index, s] of planned.loggedSets.entries()) {
      const orm = setOrm(s);
      loggedRow.append(el('button', {
        class: 'chip',
        type: 'button',
        'aria-label': `Remove set ${index + 1}: ${s.reps} reps at ${fmtWeight(s.weight)} ${state.unit}, RIR ${s.rir}, estimated ORM ${fmtWeight(orm)} ${state.unit}`,
        onclick: () => void perform(async () => {
          const removed = planned.loggedSets.splice(index, 1);
          try {
            await savePlan(plan, state.activeProfile);
          } catch (e) {
            planned.loggedSets.splice(index, 0, ...removed);
            throw e;
          }
          renderAll();
        }),
      }, `${s.reps}×${fmtWeight(s.weight)} ${state.unit} @ RIR ${s.rir} · ${fmtWeight(orm)} ${state.unit} ORM ×`));
    }
  }

  const logSet = async (): Promise<void> => {
    if (repsInput.value.trim() === '' || weightInput.value.trim() === '' ||
        rirInput.value.trim() === '') {
      snack('Enter reps, weight and RIR before logging the set', 'WARNING');
      return;
    }
    let set: ReturnType<typeof parseLoggedSet>;
    try {
      set = parseLoggedSet({
        reps: Number(repsInput.value),
        weight: fromDisplayWeight(Number(weightInput.value)),
        rir: Number(rirInput.value),
      });
    } catch (e) {
      snack(e instanceof ParseError ? e.message : 'Check the set values', 'WARNING');
      return;
    }
    planned.loggedSets.push(set);
    try {
      await savePlan(plan, state.activeProfile);
    } catch (e) {
      planned.loggedSets.pop();
      snack(`Could not save the set: ${String(e)}`, 'ERROR');
      return;
    }
    renderAll();
  };

  const toggleComplete = async (): Promise<void> => {
    planned.isComplete = !planned.isComplete;
    try {
      await savePlan(plan, state.activeProfile);
    } catch (e) {
      planned.isComplete = !planned.isComplete;
      snack(`Could not save: ${String(e)}`, 'ERROR');
      return;
    }
    renderAll();
  };

  const remove = async (): Promise<void> => {
    const previousExercises = plan.exercises;
    plan.exercises = plan.exercises.filter((pe) => pe !== planned);
    try {
      await savePlan(plan, state.activeProfile);
    } catch (e) {
      plan.exercises = previousExercises;
      snack(`Could not save: ${String(e)}`, 'ERROR');
      return;
    }
    renderAll();
  };

  return el(
    'div',
    { class: 'card stack' },
    el('div', { class: 'row' }, el('h3', { class: 'grow' }, name)),
    goalRow,
    progressionRow,
    loggedRow,
    el(
      'div',
      { class: 'row' },
      repsField,
      weightField,
      rirField,
      el('button', { class: 'btn-primary', onclick: () => void perform(logSet) }, 'Log set'),
      caret,
    ),
    extras,
    el(
      'div',
      { class: 'actions' },
      el(
        'button',
        { class: planned.isComplete ? 'btn-text' : 'btn-outline', onclick: () => void perform(toggleComplete) },
        planned.isComplete ? 'Reopen' : 'Mark complete',
      ),
      el('button', { class: 'btn-icon btn-danger', 'aria-label': 'Remove from plan', onclick: () => void perform(remove) }, icon('delete')),
    ),
  );
}

function openAddExerciseDialog(plan: WorkoutPlan): void {
  const available = state.store.exercises.filter(
    (def) => !plan.exercises.some((planned) => planned.exerciseId === def.id),
  );
  if (available.length === 0) {
    snack('No more exercises available. Add one in Exercises first.', 'INFO');
    return;
  }
  const dialog = el('dialog');
  const select = el('select', { id: 'add-workout-exercise', 'aria-label': 'Exercise' });
  for (const def of available) {
    select.append(el('option', { value: def.id }, def.name));
  }
  dialog.append(el('div', { class: 'stack' },
    el('h2', {}, 'Add exercise to workout'),
    dialogForm(dialog, field('Exercise', select), 'Add exercise', () => void perform(async () => {
      const def = available.find((item) => item.id === select.value);
      if (!def) {
        snack('Select an exercise', 'WARNING');
        return;
      }
      plan.exercises.push({
        exerciseId: def.id,
        targetReps: def.targetRepMin,
        targetSets: def.targetSets,
        weight: def.startWeight,
        loggedSets: [],
        isComplete: false,
      });
      try {
        await savePlan(plan, state.activeProfile);
      } catch (e) {
        plan.exercises.pop();
        throw e;
      }
      closeDialog(dialog);
      renderAll();
    })),
  ));
  showDialog(dialog);
}

async function openGenerateDialog(): Promise<void> {
  const dialog = el('dialog');
  const allDefs = [...state.store.exercises].sort((a, b) => a.name.localeCompare(b.name));
  const splitSelect = el('select', { id: 'generate-split', 'aria-label': 'Workout split' },
    ...(state.store.splits.length === 0 ? [el('option', { value: '' }, 'All exercises')] : []),
    ...state.store.splits.map((split) => el('option', { value: split.id }, split.name)),
  );
  const preview = el('div', { class: 'stack' });

  /** Exercises the current selection plans, plus how many split ids dangle. */
  const resolveSelection = (): { defs: ExerciseDef[]; missing: number } => {
    if (splitSelect.value === '') return { defs: allDefs, missing: 0 };
    const split = state.store.splits.find((item) => item.id === splitSelect.value);
    const ids = split?.exerciseIds ?? [];
    return {
      defs: ids.flatMap((id) => {
        const def = allDefs.find((item) => item.id === id);
        return def ? [def] : [];
      }),
      missing: ids.filter((id) => !allDefs.some((item) => item.id === id)).length,
    };
  };

  const renderPreview = (): void => {
    const { defs: picked, missing } = resolveSelection();
    preview.replaceChildren();
    if (picked.length === 0) {
      preview.append(callout(
        splitSelect.value === ''
          ? 'No exercises are defined yet. Add one in Exercises first.'
          : 'This split has no available exercises. Edit it in Settings or pick another split.',
        'danger',
      ));
      return;
    }
    const list = el('ul', { class: 'list' });
    for (const def of picked) {
      const target = nextTarget(def, assessProgress(def.id, state.store.plans).sessions);
      list.append(el('li', {},
        `${def.name} — next: ${def.targetSets}×${target.targetReps} @ ${fmtWeight(target.weight)} ${state.unit}`));
    }
    preview.append(list);
    if (missing > 0) {
      preview.append(callout(
        `${missing} exercise(s) in this split no longer exist and will be skipped.`,
        'warning',
      ));
    }
  };
  splitSelect.addEventListener('change', renderPreview);
  renderPreview();

  const generate = async (): Promise<void> => {
    const { defs: picked } = resolveSelection();
    if (picked.length === 0) {
      snack('Nothing to generate: the selected split has no available exercises', 'WARNING');
      return;
    }
    let plan: WorkoutPlan;
    try {
      plan = generatePlan(picked, state.store.plans, await todayStr());
      await savePlan(plan, state.activeProfile);
    } catch (e) {
      snack(`Could not save the plan: ${String(e)}`, 'ERROR');
      return;
    }
    // Optimistic local update; the persistedDataChanged hook reconciles
    // external writes.
    state.store.plans = [plan, ...state.store.plans].sort((a, b) => dayKey(b).localeCompare(dayKey(a)));
    state.selectedPlanId = plan.id;
    closeDialog(dialog);
    showTab('workout');
    renderAll();
    snack('Workout generated from your completed sessions', 'SUCCESS');
  };

  dialog.append(el('div', { class: 'stack' },
    el('h2', {}, 'Generate next workout'),
    el('p', { class: 'text-muted' }, 'Targets come from your recent completed sessions: reps advance within each exercise range, and the next load follows the latest session\u2019s progression basis ORM plus the exercise\u2019s overload percent.'),
    dialogForm(dialog, el('div', { class: 'stack' }, field('Workout split', splitSelect), preview), 'Generate', () => void perform(generate)),
  ));
  showDialog(dialog);
}

// --- exercises tab --------------------------------------------------------

function renderExercisesTab(section: HTMLElement): void {
  section.replaceChildren();
  section.append(
    el(
      'div',
      { class: 'row' },
      el('h2', { class: 'grow' }, 'Exercises'),
      el('button', { class: 'btn-primary', onclick: () => void openExerciseDialog(undefined) }, 'Add exercise'),
    ),
  );
  const list = el('ul', { class: 'list' });
  for (const def of [...state.store.exercises].sort((a, b) => a.name.localeCompare(b.name))) {
    list.append(
      el(
        'li',
        { class: 'list-item' },
        el(
          'div',
          { class: 'grow stack' },
          el('strong', {}, def.name),
          el(
            'span',
            { class: 'text-muted text-sm' },
            `${def.muscleGroup || 'No muscle group'} · +${def.overloadPct}% · ${def.targetRepMin}-${def.targetRepMax} reps × ${def.targetSets} sets · start ${fmtWeight(def.startWeight)} ${state.unit}`,
          ),
          progressionSetChip(def.id, def.targetSets),
        ),
        el('button', { class: 'btn-icon', 'aria-label': `Edit ${def.name}`, onclick: () => void openExerciseDialog(def) }, icon('edit')),
        el(
          'button',
          { class: 'btn-icon btn-danger', 'aria-label': `Delete ${def.name}`, onclick: () => void perform(() => confirmDeleteExercise(def)) },
          icon('delete'),
        ),
      ),
    );
  }
  section.append(list);
}

async function confirmDeleteExercise(def: ExerciseDef): Promise<void> {
  const result = await PluginAPI.openDialog({
    title: 'Delete exercise',
    content: `Delete "${def.name}"? Existing plans keep their logged sets; the exercise just loses its definition.`,
    buttons: [{ label: 'Cancel' }, { label: 'Delete', color: 'warn', raised: true }],
  });
  if (result !== 'Delete') return;
  try {
    await deleteExercise(def.id);
  } catch (e) {
    snack(`Could not delete ${def.name}: ${String(e)}`, 'ERROR');
    return;
  }
  state.store.exercises = state.store.exercises.filter((e) => e.id !== def.id);
  renderAll();
}

async function openExerciseDialog(existing: ExerciseDef | undefined): Promise<void> {
  const uid = existing?.id ?? 'new';
  const name = el('input', { id: `name-${uid}`, type: 'text', value: existing?.name ?? '' });
  const muscle = el('input', { id: `muscle-${uid}`, type: 'text', value: existing?.muscleGroup ?? '' });
  const overload = el('input', {
    id: `overload-${uid}`,
    type: 'number',
    min: '0.5',
    max: '100',
    step: '0.5',
    value: String(existing?.overloadPct ?? 2.5),
  });
  const targetRepMin = el('input', {
    id: `reps-min-${uid}`,
    type: 'number',
    min: '1',
    max: '100',
    step: '1',
    value: String(existing?.targetRepMin ?? 8),
  });
  const targetRepMax = el('input', {
    id: `reps-max-${uid}`,
    type: 'number',
    min: '1',
    max: '100',
    step: '1',
    value: String(existing?.targetRepMax ?? 15),
  });
  const targetSets = el('input', {
    id: `sets-${uid}`,
    type: 'number',
    min: '1',
    max: '100',
    step: '1',
    value: String(existing?.targetSets ?? 3),
  });
  const startWeight = el('input', {
    id: `weight-${uid}`,
    type: 'number',
    min: '0',
    step: '0.5',
    value: String(toDisplayWeight(existing?.startWeight ?? 40)),
    'aria-label': `Starting weight (${state.unit})`,
  });

  const dialog = el('dialog');
  const formBody = el(
    'div',
    { class: 'stack' },
    field('Name', name),
    field('Muscle group', muscle),
    field('Overload % per workout', overload, 'Increase applied to the last completed workout\u2019s best-set ORM to set the next load target.'),
    field('Minimum target reps', targetRepMin, 'Reps per set at the start of a fresh load level.'),
    field('Maximum target reps', targetRepMax, 'Increase load after this rep target is reached and completed.'),
    field('Sets per session', targetSets),
    field(`Starting weight (${state.unit})`, startWeight, state.unit === 'lb'
      ? 'Entered in pounds; stored as kilograms (rounded to 0.05 kg).'
      : undefined),
  );

  const submit = async (): Promise<void> => {
    const candidate: ExerciseDef = {
      id: existing?.id ?? newId(),
      name: name.value.trim(),
      muscleGroup: muscle.value.trim(),
      overloadPct: Number(overload.value),
      targetRepMin: Number(targetRepMin.value),
      targetRepMax: Number(targetRepMax.value),
      targetSets: Number(targetSets.value),
      startWeight: fromDisplayWeight(Number(startWeight.value)),
    };
    try {
      parseExerciseDef(candidate);
    } catch (e) {
      const msg = e instanceof ParseError ? e.message : 'Check the entered values';
      snack(msg, 'WARNING');
      return;
    }
    try {
      await saveExercise(candidate);
    } catch (e) {
      snack(`Could not save ${candidate.name}: ${String(e)}`, 'ERROR');
      return;
    }
    const idx = state.store.exercises.findIndex((e) => e.id === candidate.id);
    if (idx >= 0) state.store.exercises[idx] = candidate;
    else state.store.exercises.push(candidate);
    closeDialog(dialog);
    renderAll();
    snack(`Saved ${candidate.name}`, 'SUCCESS');
  };

  dialog.append(el('div', { class: 'stack' },
    el('h2', {}, existing ? `Edit ${existing.name}` : 'Add exercise'),
    dialogForm(dialog, formBody, 'Save', () => void perform(submit)),
  ));
  showDialog(dialog);
}

// --- progress tab -----------------------------------------------------------

function renderProgressTab(section: HTMLElement): void {
  section.replaceChildren();
  section.append(el('h2', {}, 'Progress'));
  section.append(
    callout(
      'Counts completed plan exercises and their logged sets only. Planned targets and incomplete work are never counted.',
      'info',
    ),
  );
  if (state.store.exercises.length === 0) {
    section.append(el('div', { class: 'empty-state' }, 'No exercises defined yet.'));
    return;
  }
  let renderedCards = 0;
  for (const def of [...state.store.exercises].sort((a, b) => a.name.localeCompare(b.name))) {
    const a = assessProgress(def.id, state.store.plans);
    // An exercise with no completed session has nothing to show yet.
    if (a.sessions.length === 0) continue;
    renderedCards++;
    const last = a.sessions[a.sessions.length - 1];
    const basisSet = progressionBasisSet(last?.sets ?? [], def.targetSets);
    const basisOrm = basisSet ? setOrm(basisSet) : 0;
    const lastOrm = last ? sessionOrm(last.sets) : 0;
    const chart = ormTrendChart(a.sessions, def.targetSets, fmtWeight, state.unit);
    section.append(
      el(
        'div',
        { class: 'card stack' },
        el('div', { class: 'row' }, el('h3', { class: 'grow' }, def.name)),
        el('p', {}, `Completed sessions: ${a.sessions.length}`),
        chart ?? el(
          'p',
          { class: 'text-muted' },
          'The ORM trend appears here after at least two completed workouts.',
        ),
        el('p', {}, `Progression basis ORM: ${basisOrm > 0 ? `${fmtWeight(basisOrm)} ${state.unit}` : '—'}`),
        el('p', {}, `Last session ORM: ${last ? `${fmtWeight(lastOrm)} ${state.unit}` : '—'}`),
        el('p', {}, `Progression set: ${basisSet ? `${basisSet.reps}×${fmtWeight(basisSet.weight)} ${state.unit} @ RIR ${basisSet.rir}` : '—'}`),
        el('p', { class: 'text-muted' }, `Last completed: ${last ? last.day : '—'}`),
      ),
    );
  }
  if (renderedCards === 0) {
    section.append(
      el('div', { class: 'empty-state' }, 'No completed workouts yet — progress appears here after you log sets.'),
    );
  }
}

// --- shell: menu, hook, boot ------------------------------------------------

const VIEWS = ['workout', 'history', 'exercises', 'progress', 'settings'] as const;
type ViewName = (typeof VIEWS)[number];

let activeView: ViewName = 'workout';

function setMenuOpen(open: boolean): void {
  const menu = document.getElementById('menu');
  const toggle = document.getElementById('menu-toggle');
  if (!menu || !toggle) return;
  menu.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
}

function showTab(name: ViewName): void {
  activeView = name;
  for (const v of VIEWS) {
    const section = document.getElementById(`view-${v}`);
    const btn = document.getElementById(`menu-${v}`);
    if (!section || !btn) continue;
    section.hidden = v !== activeView;
    btn.setAttribute('aria-pressed', String(v === activeView));
  }
  // Selecting a page always closes the menu.
  setMenuOpen(false);
}

function renderAll(): void {
  renderProfiles();
  for (const v of VIEWS) {
    const section = document.getElementById(`view-${v}`);
    if (!section) continue;
    if (v === 'workout') renderWorkoutTab(section);
    else if (v === 'history') renderHistoryTab(section);
    else if (v === 'exercises') renderExercisesTab(section);
    else if (v === 'progress') renderProgressTab(section);
    else renderSettingsTab(section, { renderAll, perform });
  }
  showTab(activeView);
}

function renderProfiles(): void {
  const select = document.getElementById('profile-select') as HTMLSelectElement | null;
  if (!select) return;
  select.replaceChildren(...state.profiles.map((profile) =>
    el('option', { value: profile.id }, profile.name),
  ));
  select.value = state.activeProfile;
}

async function boot(): Promise<void> {
  const unreadable = await loadStore();
  if (state.storageSupported && unreadable === 0 && state.activeProfile === DEFAULT_PROFILE) {
    await seedDefaults();
  }
  const today = document.getElementById('today');
  if (today) today.textContent = await todayStr();
  renderAll();
}

document.getElementById('menu-toggle')?.addEventListener('click', () => {
  const menu = document.getElementById('menu');
  setMenuOpen(menu?.hidden ?? true);
});

for (const v of VIEWS) {
  document.getElementById(`menu-${v}`)?.addEventListener('click', () => showTab(v));
}

document.getElementById('profile-select')?.addEventListener('change', (event) => {
  const select = event.currentTarget as HTMLSelectElement;
  if (busy) {
    select.value = state.activeProfile;
    snack('Please wait for the current action to finish', 'INFO');
    return;
  }
  const id = select.value;
  void perform(async () => {
    try {
      await loadStore(id);
    } catch (e) {
      select.value = state.activeProfile;
      throw e;
    }
    state.activeProfile = id;
    state.selectedPlanId = null;
    renderAll();
    showTab('workout');
  });
});

if (typeof PluginAPI.registerHook === 'function') {
  PluginAPI.registerHook(PluginAPI.Hooks.PERSISTED_DATA_CHANGED, () => {
    void refresh();
  });
}

if (typeof PluginAPI.onReady === 'function') {
  PluginAPI.onReady(() => void perform(boot));
} else {
  void perform(boot);
}
