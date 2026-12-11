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
//
// Calls outside a render use the storage of the lane an update scheduled at
// that point would receive. That storage is pinned until the current event
// ends so any subsequent update scheduled in the same event can read it. Async
// actions pin their entangled lane's storage until the action finishes.

import type {LaneStorage} from './ReactInternalTypes';
import type {Lane, Lanes, LaneMap} from './ReactFiberLane';

import {disableClientCache} from 'shared/ReactFeatureFlags';
import {
  NoLanes,
  createLaneMap,
  pickArbitraryLaneIndex,
  getPendingLanesAcrossAllRoots,
} from './ReactFiberLane';
import {peekEntangledActionLane} from './ReactFiberAsyncAction';
import {ensureScheduleIsScheduled} from './ReactFiberRootScheduler';

const laneStorage: LaneMap<LaneStorage | null> = createLaneMap(null);
let lanesWithStorage: Lanes = NoLanes;

// Lanes whose storage was accessed outside a render during the current event.
let lanesAskedForInEvent: Lanes = NoLanes;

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

// Returns a bitmask of all lanes that currently have storage allocated.
export function getLanesWithStorage(): Lanes {
  return lanesWithStorage;
}

// Releases storage for any lane that is no longer kept alive by pending root
// work, an active event, or an in-progress async action.
export function releaseLaneStorage(): void {
  if (disableClientCache || lanesWithStorage === NoLanes) {
    return;
  }
  const kept =
    getPendingLanesAcrossAllRoots() |
    lanesAskedForInEvent |
    peekEntangledActionLane();
  let dropped = lanesWithStorage & ~kept;
  lanesWithStorage &= ~dropped;
  while (dropped !== NoLanes) {
    const index = pickArbitraryLaneIndex(dropped);
    dropped &= ~(1 << index);
    laneStorage[index] = null;
  }
}

// Pins a lane's storage until the current event finishes so that updates
// scheduled later in the same event can share entries written outside a render.
export function keepLaneStorageUntilEventEnds(lane: Lane): void {
  if ((lanesAskedForInEvent & lane) === NoLanes) {
    if (lanesAskedForInEvent === NoLanes) {
      // Ensure the microtask scheduler runs at the end of the event to release
      // this storage if no update ends up using it.
      ensureScheduleIsScheduled();
    }
    lanesAskedForInEvent |= lane;
  }
}

// Called when the root schedule is processed at the end of an event.
export function endLaneStorageEvent(): void {
  if (disableClientCache) {
    return;
  }
  lanesAskedForInEvent = NoLanes;
  releaseLaneStorage();
}
