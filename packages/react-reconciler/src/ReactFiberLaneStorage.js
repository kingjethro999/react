/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Per-lane storage shared across all roots with pending work on a lane.
// Consumers key their own entries using a private object or function key.
//
// A lane's storage is created lazily on first write and stays alive as long as
// at least one root has pending work on that lane. It is released after a
// commit leaves no roots with pending work on the lane.

import type {LaneStorage} from './ReactInternalTypes';
import type {Lanes, LaneMap} from './ReactFiberLane';

import {disableClientCache} from 'shared/ReactFeatureFlags';
import {
  NoLanes,
  createLaneMap,
  pickArbitraryLaneIndex,
  getPendingLanesAcrossAllRoots,
} from './ReactFiberLane';

const laneStorage: LaneMap<LaneStorage | null> = createLaneMap(null);
let lanesWithStorage: Lanes = NoLanes;

// Returns the storage for a lane index, or null if none has been created yet.
export function peekLaneStorage(index: number): LaneStorage | null {
  return laneStorage[index];
}

// Returns the storage for a lane index, creating it if it doesn't exist yet.
export function getLaneStorage(index: number): LaneStorage {
  let storage = laneStorage[index];
  if (storage === null) {
    storage = laneStorage[index] = new WeakMap();
    lanesWithStorage |= 1 << index;
  }
  return storage;
}

// Releases storage for any lane that no longer has pending work on any root.
// Called after layout effects finish committing.
export function releaseLaneStorage(): void {
  if (disableClientCache || lanesWithStorage === NoLanes) {
    return;
  }
  let dropped = lanesWithStorage & ~getPendingLanesAcrossAllRoots();
  lanesWithStorage &= ~dropped;
  while (dropped !== NoLanes) {
    const index = pickArbitraryLaneIndex(dropped);
    dropped &= ~(1 << index);
    laneStorage[index] = null;
  }
}
