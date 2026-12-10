/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Lane storage: storage for the work on a lane, urgent or a transition, that
// every render of that work sees, on every root. Each user keys its entries by
// an object of its own.
//
// A lane's storage is made the first time something asks for it, and every
// root with work pending on the lane shares it. It's kept while any root has
// work pending on the lane, and dropped after the commit that leaves none.

import type {FiberRoot, LaneStorage} from './ReactInternalTypes';
import type {Lanes, LaneMap} from './ReactFiberLane';

import {enableStore} from 'shared/ReactFeatureFlags';
import {getUnreadLanes} from './ReactFiberStore';
import {NoLanes, createLaneMap, pickArbitraryLaneIndex} from './ReactFiberLane';

const laneStorage: LaneMap<LaneStorage | null> = createLaneMap(null);
let lanesWithStorage: Lanes = NoLanes;

// The roots that may have work pending. A root is added when it's updated, and
// removed once it has none.
export const rootsWithPendingWork: Set<FiberRoot> = new Set();

// A lane's storage, by lane index, or null if it has none.
export function peekLaneStorage(index: number): LaneStorage | null {
  return laneStorage[index];
}

// A lane's storage, by lane index, made if it's missing.
export function getLaneStorage(index: number): LaneStorage {
  let storage = laneStorage[index];
  if (storage === null) {
    storage = laneStorage[index] = new WeakMap();
    lanesWithStorage |= 1 << index;
  }
  return storage;
}

// Called when a root is updated.
export function trackRootForLaneStorage(root: FiberRoot): void {
  rootsWithPendingWork.add(root);
}

// Drops the storage of every lane no root has work pending on.
function releaseLaneStorage(): void {
  let kept = enableStore ? getUnreadLanes() : NoLanes;
  rootsWithPendingWork.forEach(root => {
    if (root.pendingLanes === NoLanes) {
      rootsWithPendingWork.delete(root);
    } else {
      kept |= root.pendingLanes;
    }
  });
  let dropped = lanesWithStorage & ~kept;
  lanesWithStorage &= ~dropped;
  while (dropped !== NoLanes) {
    const index = pickArbitraryLaneIndex(dropped);
    dropped &= ~(1 << index);
    laneStorage[index] = null;
  }
}

// Called once a commit's layout effects have run.
export function finishLaneStorageCommit(): void {
  releaseLaneStorage();
}
