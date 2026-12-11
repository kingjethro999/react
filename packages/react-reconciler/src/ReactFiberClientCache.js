/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Client-side implementation of `React.cache`. Entries are stored in lane
// storage (see ReactFiberLaneStorage) and keyed by argument identity using the
// same trie structure as the server implementation (see ReactCacheNode).
//
// `cache()` calls into this dispatcher to look up a cached result; on a miss,
// it invokes the wrapped function and writes the result (or thrown error /
// thenable) back. Thrown thenables are cached only until they settle.
//
// During a render, lookups check the storage of every lane being rendered. New
// results are written to all of those lanes, and hits are copied to any
// rendered lane that doesn't have the entry yet.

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

// Writes the entry to `storage` if it doesn't already have one for these args.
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
      // If the function threw a thenable, cache it until it settles so that
      // other callers suspend on the same thenable instead of re-invoking the
      // function. Once it settles, clear the entry so the next call retries.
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
    // When rendering multiple lanes at once, ensure every rendered lane has a
    // copy of the entry so it remains available if one lane commits or retries
    // independently.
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

export const ClientCache: ClientCacheDispatcher = {
  getAnswer(fn: Function, args: Args): CacheNode<mixed> | void {
    return getAnswer(getWorkInProgressRootRenderLanes(), fn, args);
  },
  setAnswer(fn: Function, args: Args, status: 1 | 2, value: mixed): void {
    setAnswer(getWorkInProgressRootRenderLanes(), fn, args, status, value);
  },
};
