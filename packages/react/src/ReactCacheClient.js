/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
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
  // When `disableClientCache` is enabled, `cache` has no caching behavior on
  // the client. We just return a wrapper that calls the function as-is.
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

// On the client, cache entries live for the duration of the lane's work (e.g.
// a transition), so callers rendering the same work receive the same result for
// the same arguments. The renderer owns the cache storage and keys entries by
// argument identity, matching the server implementation (see
// ReactFiberClientCache). Hooks, including `use`, are disallowed inside cached
// functions on the client.

function clientCache<A: Iterable<mixed>, T>(fn: (...A) => T): (...A) => T {
  return function () {
    const asyncDispatcher = ReactSharedInternals.A;
    // Inside a render, use the current renderer's async dispatcher (absent on
    // server renderers like Fizz). Outside a render, use the shared client
    // cache dispatcher on ReactSharedInternals.C.
    const dispatcher =
      asyncDispatcher !== null
        ? asyncDispatcher.clientCache
        : ReactSharedInternals.C;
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

    // Disallow hooks inside cached functions: if a subsequent caller hits the
    // cache, the function body is skipped, which would cause hooks to run
    // conditionally. Clearing `H` produces the same failure as calling a hook
    // outside a component, with a more specific error message in DEV.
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

// Client caches do not expose an AbortSignal; entries are released once their
// lane's work commits rather than aborted.
export function cacheSignal(): null | AbortSignal {
  return null;
}
