import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { isProfileRecordKey, profileRecordKeys } from './storage.js';
import { DEFAULT_PROFILE } from './state.js';

test('profile record keys describe the named profile key grammar', () => {
  assert.deepEqual(profileRecordKeys('alice'), {
    profile: 'profile:alice',
    plans: 'user:alice:plan:',
    legacyExercises: 'user:alice:ex:',
    splits: 'split:alice:',
    settings: 'settings:alice',
  });
});

test('profile record membership includes owned records and excludes other profiles', () => {
  assert.equal(isProfileRecordKey('profile:alice', 'alice'), true);
  assert.equal(isProfileRecordKey('user:alice:plan:plan-1', 'alice'), true);
  assert.equal(isProfileRecordKey('user:alice:ex:exercise-1', 'alice'), true);
  assert.equal(isProfileRecordKey('split:alice:split-1', 'alice'), true);
  assert.equal(isProfileRecordKey('settings:alice', 'alice'), true);

  assert.equal(isProfileRecordKey('profile:bob', 'alice'), false);
  assert.equal(isProfileRecordKey('user:bob:plan:plan-1', 'alice'), false);
  assert.equal(isProfileRecordKey('user:bob:ex:exercise-1', 'alice'), false);
  assert.equal(isProfileRecordKey('split:bob:split-1', 'alice'), false);
  assert.equal(isProfileRecordKey('settings:bob', 'alice'), false);
  assert.equal(isProfileRecordKey('ex:exercise-1', 'alice'), false);
  assert.equal(isProfileRecordKey('profile:alice:extra', 'alice'), false);
  assert.equal(isProfileRecordKey('settings:alice:extra', 'alice'), false);
});

test('default profile record keys never claim shared exercise records', () => {
  assert.equal(profileRecordKeys(DEFAULT_PROFILE).legacyExercises, null);
  assert.equal(isProfileRecordKey('ex:exercise-1', DEFAULT_PROFILE), false);
});
