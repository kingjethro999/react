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
//
// Some boundaries also hold onto lane storage so a later render can resume
// work that an earlier render started. Held storage is attached to the
// boundary's (or its Offscreen child's) memoizedState and automatically
// released when that state is cleared on commit. During render, held storage
// is tracked on a stack cursor pushed and popped alongside the Suspense
// handler:
//
// - A Suspense boundary that suspends onto a fallback captures the storage of
//   its position on its primary Offscreen fiber's state. Retries continue the
//   suspended work using only that held storage.
// - A dehydrated Suspense or Activity boundary captures the storage of its
//   position when it mounts so that selective hydration (or client-render
//   fallback) continues the original render.
// - Hidden Activity content creates its own dedicated storage on its Offscreen
//   state the first time it is hidden, isolated from surrounding lanes.
//
// Held storage is captured once when the boundary enters its waiting/hidden
// state. During render, lookups check held storages nearest-first.

import type {Fiber, LaneStorage} from './ReactInternalTypes';
import type {Lane, Lanes, LaneMap} from './ReactFiberLane';
import type {StackCursor} from './ReactFiberStack';
import type {OffscreenState} from './ReactFiberOffscreenComponent';
import type {SuspenseState} from './ReactFiberSuspenseComponent';
import type {ActivityState} from './ReactFiberActivityComponent';

import {disableClientCache, enableLegacyHidden} from 'shared/ReactFeatureFlags';
import {
  NoLanes,
  RetryLanes,
  OffscreenLane,
  HydrationLanes,
  createLaneMap,
  pickArbitraryLaneIndex,
  getPendingLanesAcrossAllRoots,
} from './ReactFiberLane';
import {peekEntangledActionLane} from './ReactFiberAsyncAction';
import {createCursor, push, pop} from './ReactFiberStack';
import {LegacyHiddenComponent} from './ReactWorkTags';
import {ensureScheduleIsScheduled} from './ReactFiberRootScheduler';
import {getWorkInProgressRootRenderLanes} from './ReactFiberWorkLoop';

// Linked list of held lane storages, ordered nearest-first. Shared by both
// boundary state and the active render's stack cursor so nested holders can
// share their outer tail by reference.
export type HeldLaneStorage = {
  +storage: LaneStorage,
  +next: HeldLaneStorage | null,
};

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

// Stack cursor tracking the held lane storages enclosing the current fiber
// during render. Pushed and popped alongside the Suspense handler.
const heldStorageCursor: StackCursor<HeldLaneStorage | null> =
  createCursor(null);

function containsHeldStorage(
  list: HeldLaneStorage | null,
  storage: LaneStorage,
): boolean {
  for (let node = list; node !== null; node = node.next) {
    if (node.storage === storage) {
      return true;
    }
  }
  return false;
}

// Prepends `held` in front of `outer`, sharing as much of the common tail as
// possible so entering a holder in the same context allocates nothing, and
// skipping any storage that already appears in `outer` to preserve
// nearest-first ordering without duplicates.
function joinHeldLaneStorage(
  held: HeldLaneStorage | null,
  outer: HeldLaneStorage | null,
): HeldLaneStorage | null {
  if (held === null || held === outer) {
    return outer;
  }
  const rest = joinHeldLaneStorage(held.next, outer);
  if (containsHeldStorage(rest, held.storage)) {
    return rest;
  }
  return rest === held.next ? held : {storage: held.storage, next: rest};
}

// Pushes any held storage from a Suspense, Activity, or visible Offscreen
// fiber onto the stack, joined with the enclosing cursor. Reads from `current`
// when present, falling back to `fiber.memoizedState` for newly mounted
// Offscreen fibers that carry a dehydrated Activity boundary's held storage
// into a client-render fallback.
export function pushHeldLaneStorage(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  const current = fiber.alternate;
  const state: SuspenseState | ActivityState | OffscreenState | null =
    current !== null ? current.memoizedState : fiber.memoizedState;
  push(
    heldStorageCursor,
    joinHeldLaneStorage(
      state !== null ? state.laneStorage : null,
      heldStorageCursor.current,
    ),
    fiber,
  );
}

// Pushes a hidden Offscreen fiber's own storage onto the stack, replacing any
// enclosing held storage so hidden Activity content stays isolated from its
// surroundings while hidden.
export function pushHiddenOffscreenLaneStorage(offscreenFiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  const state: OffscreenState = offscreenFiber.memoizedState;
  push(heldStorageCursor, state.laneStorage, offscreenFiber);
}

// Reuses the current held storage on the stack (used for LegacyHidden fibers,
// which do not hold storage of their own).
export function reuseHeldLaneStorageOnStack(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  push(heldStorageCursor, heldStorageCursor.current, fiber);
}

export function popHeldLaneStorage(fiber: Fiber): void {
  if (disableClientCache) {
    return;
  }
  pop(heldStorageCursor, fiber);
}

// Inside a boundary that holds storage, these lanes represent continuation
// work (Suspense retries, hidden Offscreen prerenders, and selective
// hydration) rather than a fresh update, so they use the held storage instead
// of creating lane storage of their own.
const LanesOfWaitingWork: Lanes = RetryLanes | OffscreenLane | HydrationLanes;

// Returns the render lanes that own storage at the current position.
export function getOwnLanesInRender(): Lanes {
  const lanes = getWorkInProgressRootRenderLanes();
  return heldStorageCursor.current !== null
    ? lanes & ~LanesOfWaitingWork
    : lanes;
}

// Returns the held lane storage list enclosing the current fiber.
export function getHeldLaneStorageInRender(): HeldLaneStorage | null {
  return heldStorageCursor.current;
}

// Captures the storage of the current render position for a boundary that is
// starting to hold storage: its own render lanes' storages (created eagerly if
// needed so sibling boundaries share them) followed by any enclosing held
// storage.
export function getLaneStorageOfPosition(): HeldLaneStorage | null {
  if (disableClientCache) {
    return null;
  }
  let list = heldStorageCursor.current;
  let remaining = getOwnLanesInRender();
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    list = {storage: getLaneStorage(index), next: list};
  }
  return list;
}

// Returns the storage for hidden Activity content: preserves its existing
// storage across hidden renders, or allocates a fresh one the first time the
// content is hidden.
export function getHiddenLaneStorage(
  offscreenFiber: Fiber,
): HeldLaneStorage | null {
  if (
    disableClientCache ||
    (enableLegacyHidden && offscreenFiber.tag === LegacyHiddenComponent)
  ) {
    return null;
  }
  const state: OffscreenState | null = offscreenFiber.memoizedState;
  if (state !== null && state.laneStorage !== null) {
    return state.laneStorage;
  }
  return {storage: new WeakMap(), next: null};
}
