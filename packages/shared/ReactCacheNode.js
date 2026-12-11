/**
 * Copyright (c) Meta Platforms, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

// Shared argument-keyed trie used by both the server and client `cache()`
// implementations. Each cached function owns a root node, with one child level
// per argument: arguments are keyed by identity, with objects and functions
// stored in a WeakMap and primitives in a Map.
//
// Helpers advance one argument at a time so callers can iterate directly over
// `arguments` without copying them into an array.

export const UNTERMINATED = 0;
export const TERMINATED = 1;
export const ERRORED = 2;

type UnterminatedCacheNode<T> = {
  s: 0,
  v: void,
  o: null | WeakMap<Function | Object, CacheNode<T>>,
  p: null | Map<string | number | null | void | symbol | boolean, CacheNode<T>>,
  u: mixed,
};

export type TerminatedCacheNode<T> = {
  s: 1,
  v: T,
  o: null | WeakMap<Function | Object, CacheNode<T>>,
  p: null | Map<string | number | null | void | symbol | boolean, CacheNode<T>>,
  u: mixed,
};

export type ErroredCacheNode<T> = {
  s: 2,
  v: mixed,
  o: null | WeakMap<Function | Object, CacheNode<T>>,
  p: null | Map<string | number | null | void | symbol | boolean, CacheNode<T>>,
  u: mixed,
};

export type CacheNode<T> =
  | TerminatedCacheNode<T>
  | UnterminatedCacheNode<T>
  | ErroredCacheNode<T>;

export function createCacheNode<T>(): CacheNode<T> {
  return {
    s: UNTERMINATED, // status, represents whether the cached computation returned a value or threw an error
    v: undefined, // value, either the cached result or an error, depending on s
    o: null, // object cache, a WeakMap where non-primitive arguments are stored
    p: null, // primitive cache, a regular Map where primitive arguments are stored.
    u: null, // unit used to track this entry's render effects (e.g. ledger writes)
  };
}

function isObjectKey(arg: mixed): boolean {
  return (
    typeof arg === 'function' ||
    // $FlowFixMe[invalid-compare]
    (typeof arg === 'object' && arg !== null)
  );
}

// Returns the child node for `arg`, creating it if it doesn't exist yet.
export function getChildCacheNode<T>(
  node: CacheNode<T>,
  arg: mixed,
): CacheNode<T> {
  if (isObjectKey(arg)) {
    // Objects go into a WeakMap
    let objectCache = node.o;
    if (objectCache === null) {
      node.o = objectCache = new WeakMap();
    }
    const objectNode = objectCache.get(arg as any);
    if (objectNode !== undefined) {
      return objectNode;
    }
    const created: CacheNode<T> = createCacheNode();
    objectCache.set(arg as any, created);
    return created;
  } else {
    // Primitives go into a regular Map
    let primitiveCache = node.p;
    if (primitiveCache === null) {
      node.p = primitiveCache = new Map();
    }
    const primitiveNode = primitiveCache.get(arg as any);
    if (primitiveNode !== undefined) {
      return primitiveNode;
    }
    const created: CacheNode<T> = createCacheNode();
    primitiveCache.set(arg as any, created);
    return created;
  }
}

// Returns the child node for `arg`, or undefined if none exists.
export function peekChildCacheNode<T>(
  node: CacheNode<T>,
  arg: mixed,
): CacheNode<T> | void {
  if (isObjectKey(arg)) {
    const objectCache = node.o;
    return objectCache === null ? undefined : objectCache.get(arg as any);
  } else {
    const primitiveCache = node.p;
    return primitiveCache === null ? undefined : primitiveCache.get(arg as any);
  }
}
