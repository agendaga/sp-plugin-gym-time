import type {
  ExerciseDef,
  Profile,
  WorkoutPlan,
  WorkoutSplit,
} from './domain.js';

export const DEFAULT_PROFILE = 'default';

interface Store {
  exercises: ExerciseDef[];
  plans: WorkoutPlan[];
  splits: WorkoutSplit[];
}

export const state: {
  store: Store;
  profiles: Profile[];
  activeProfile: string;
  unit: 'kg' | 'lb';
  selectedPlanId: string | null;
  storageSupported: boolean;
} = {
  store: { exercises: [], plans: [], splits: [] },
  profiles: [{ id: DEFAULT_PROFILE, name: 'My workouts' }],
  activeProfile: DEFAULT_PROFILE,
  unit: 'kg',
  selectedPlanId: null,
  storageSupported: true,
};

export function exerciseById(id: string): ExerciseDef | undefined {
  return state.store.exercises.find((exercise) => exercise.id === id);
}
