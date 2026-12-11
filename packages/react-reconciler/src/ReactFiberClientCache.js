/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// How `cache()` on the client reads and writes its answers. They're kept in
// lane storage (see ReactFiberLaneStorage), keyed the way the server keys them
// (see ReactCacheNode). `cache()` asks for an answer here, and on a miss calls
// the function itself and hands the answer back. A thrown thenable is an
// answer too, until it settles.
//
// A call reads the storage of the lanes the render renders. A new answer is
// written to all of it, and a hit is copied to the storage that lacks it.

import type {ClientCacheDispatcher, LaneStorage} from './ReactInternalTypes';
import type {Lanes} from './ReactFiberLane';
import type {CacheNode} from 'shared/ReactCacheNode';
import type {Thenable} from 'shared/ReactTypes';

import {
  UNTERMINATED,
  TERMINATED,
  ERRORED,
  createCacheNode,
  getChildCacheNode,
  peekChildCacheNode,
} from 'shared/ReactCacheNode';
import {NoLanes, pickArbitraryLaneIndex} from './ReactFiberLane';
import {peekLaneStorage, getLaneStorage} from './ReactFiberLaneStorage';
import {getWorkInProgressRootRenderLanes} from './ReactFiberWorkLoop';

type Args = $ReadOnlyArray<mixed>;

function findAnswer(
  storage: LaneStorage,
  fn: Function,
  args: Args,
): CacheNode<mixed> | void {
  let node: CacheNode<mixed> | void = storage.get(fn);
  for (let i = 0; node !== undefined && i < args.length; i++) {
    node = peekChildCacheNode(node, args[i]);
  }
  return node !== undefined && node.s !== UNTERMINATED ? node : undefined;
}

// Writes the answer unless the storage already has one.
function keepAnswer(
  storage: LaneStorage,
  fn: Function,
  args: Args,
  status: 1 | 2,
  value: mixed,
): void {
  const fnNode: CacheNode<mixed> | void = storage.get(fn);
  let node: CacheNode<mixed>;
  if (fnNode === undefined) {
    node = createCacheNode();
    storage.set(fn, node);
  } else {
    node = fnNode;
  }
  for (let i = 0; i < args.length; i++) {
    node = getChildCacheNode(node, args[i]);
  }
  if (node.s === UNTERMINATED) {
    const answered: any = node;
    answered.s = status;
    answered.v = value;
    if (status === ERRORED && isThenable(value)) {
      // A suspension is kept as the thenable it waits on, which a later call
      // throws to wait on it too. It's only true until the thenable settles.
      // Then the next call runs the function again.
      const thenable: Thenable<mixed> = value as any;
      const expire = () => {
        if (answered.v === thenable) {
          answered.s = UNTERMINATED;
          answered.v = undefined;
        }
      };
      thenable.then(expire, expire);
    }
  }
}

function isThenable(value: mixed): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    // $FlowFixMe[prop-missing]
    typeof value.then === 'function'
  );
}

function findAnswerInLanes(
  lanes: Lanes,
  fn: Function,
  args: Args,
): CacheNode<mixed> | void {
  let remaining = lanes;
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    const storage = peekLaneStorage(index);
    if (storage !== null) {
      const answer = findAnswer(storage, fn, args);
      if (answer !== undefined) {
        return answer;
      }
    }
  }
  return undefined;
}

function getAnswer(
  lanes: Lanes,
  fn: Function,
  args: Args,
): CacheNode<mixed> | void {
  const answer = findAnswerInLanes(lanes, fn, args);
  if (answer !== undefined && (lanes & (lanes - 1)) !== NoLanes) {
    // The render renders more than one lane. Each lane's storage keeps it.
    const status = answer.s === ERRORED ? ERRORED : TERMINATED;
    setAnswer(lanes, fn, args, status, answer.v);
  }
  return answer;
}

function setAnswer(
  lanes: Lanes,
  fn: Function,
  args: Args,
  status: 1 | 2,
  value: mixed,
): void {
  let remaining = lanes;
  while (remaining !== NoLanes) {
    const index = pickArbitraryLaneIndex(remaining);
    remaining &= ~(1 << index);
    keepAnswer(getLaneStorage(index), fn, args, status, value);
  }
}

// In a render, a call uses the storage of the lanes the render renders.
export const ClientCacheInRender: ClientCacheDispatcher = {
  getAnswer(fn: Function, args: Args): CacheNode<mixed> | void {
    return getAnswer(getWorkInProgressRootRenderLanes(), fn, args);
  },
  setAnswer(fn: Function, args: Args, status: 1 | 2, value: mixed): void {
    setAnswer(getWorkInProgressRootRenderLanes(), fn, args, status, value);
  },
};
