/**
 * Copyright (c) Meta Platforms, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @flow
 */

import {disableClientCache} from 'shared/ReactFeatureFlags';
import ReactSharedInternals from 'shared/ReactSharedInternals';
import {setIsCallingCachedFunctionInDEV} from './ReactHooks';
import {TERMINATED, ERRORED} from 'shared/ReactCacheNode';

function noopCache<A: Iterable<mixed>, T>(fn: (...A) => T): (...A) => T {
  // With the client cache disabled, `cache` has no caching behavior on the
  // client. We just return the function as-is.
  //
  // The rest of the behavior is the same as the server implementation — it
  // returns a new reference, extra properties like `displayName` are not
  // preserved, the length of the new function is 0, etc. That way apps can't
  // accidentally depend on those details.
  return function () {
    // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
    return fn.apply(null, arguments);
  };
}

// On the client, a cache lives as long as the work on a lane, like a
// transition: every caller in that work gets the same answer for the same
// arguments. The renderer keeps the answers, keyed the way the server keys
// them, and a thrown error or thenable is cached and thrown again (see
// ReactFiberClientCache). A cached function can't call hooks, `use` included.

function clientCache<A: Iterable<mixed>, T>(fn: (...A) => T): (...A) => T {
  return function () {
    const asyncDispatcher = ReactSharedInternals.A;
    // Only a client renderer caches, so outside a render, and on the server
    // (e.g. Fizz), the call isn't cached.
    const dispatcher =
      asyncDispatcher !== null ? asyncDispatcher.clientCache : undefined;
    if (dispatcher == null) {
      // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
      return fn.apply(null, arguments);
    }
    const answer = dispatcher.getAnswer(fn, arguments);
    if (answer !== undefined) {
      if (answer.s === ERRORED) {
        throw answer.v;
      }
      return answer.v as any;
    }

    // A caller that hits skips the function, so hooks it called would depend
    // on whether the caller hit. They fail the way they do outside a render.
    const prevDispatcher = ReactSharedInternals.H;
    ReactSharedInternals.H = null;
    let prevIsCallingInDEV = false;
    if (__DEV__) {
      prevIsCallingInDEV = setIsCallingCachedFunctionInDEV(true);
    }
    let status: 1 | 2;
    let value: mixed;
    try {
      // $FlowFixMe[incompatible-type]: We don't want to use rest arguments since we transpile the code.
      value = fn.apply(null, arguments);
      status = TERMINATED;
    } catch (error) {
      value = error;
      status = ERRORED;
    }
    ReactSharedInternals.H = prevDispatcher;
    if (__DEV__) {
      setIsCallingCachedFunctionInDEV(prevIsCallingInDEV);
    }
    dispatcher.setAnswer(fn, arguments, status, value);
    if (status === ERRORED) {
      throw value;
    }
    return value as any;
  };
}

export const cache: typeof noopCache = disableClientCache
  ? noopCache
  : clientCache;

// There's no AbortSignal on the client: a client cache isn't aborted, it's
// dropped once its transition is done.
export function cacheSignal(): null | AbortSignal {
  return null;
}
