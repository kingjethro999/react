/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * @emails react-core
 */

'use strict';

let React;
let ReactNoop;
let Scheduler;
let act;
let assertLog;
let assertConsoleErrorDev;
let waitFor;
let cache;
let cacheSignal;
let use;
let useState;
let startTransition;

let pendingTexts;
let fetchText;
let computeValue;
let nextValue;

describe('ReactClientCache', () => {
  beforeEach(() => {
    jest.resetModules();

    React = require('react');
    ReactNoop = require('react-noop-renderer');
    Scheduler = require('scheduler');
    const InternalTestUtils = require('internal-test-utils');
    act = InternalTestUtils.act;
    assertLog = InternalTestUtils.assertLog;
    assertConsoleErrorDev = InternalTestUtils.assertConsoleErrorDev;
    waitFor = InternalTestUtils.waitFor;
    cache = React.cache;
    cacheSignal = React.cacheSignal;
    use = React.use;
    useState = React.useState;
    startTransition = React.startTransition;

    // Async cached helper: logs whenever a call misses the cache.
    pendingTexts = new Map();
    fetchText = cache(text => {
      Scheduler.log('Fetch ' + text);
      let resolve;
      const promise = new Promise(r => {
        resolve = r;
      });
      pendingTexts.set(text, () => resolve(text));
      return promise;
    });

    // Sync cached helper: returns a fresh value on every cache miss.
    nextValue = 1;
    computeValue = cache(id => {
      const value = id + nextValue++;
      Scheduler.log('Compute ' + value);
      return value;
    });
  });

  function resolveText(text) {
    const resolve = pendingTexts.get(text);
    pendingTexts.delete(text);
    resolve();
  }

  function AsyncText({text}) {
    const value = use(fetchText(text));
    Scheduler.log(value);
    return value;
  }

  function Value({id, label}) {
    const value = computeValue(id);
    Scheduler.log('Render ' + (label ? label + ' ' : '') + value);
    return value;
  }

  // Suspends on an uncached promise.
  function Gate({promise}) {
    use(promise);
    return null;
  }

  // Returns only the `Compute` entries logged since the last check, for tests
  // that care about cache misses rather than how Fiber splits renders.
  function takeComputes() {
    return Scheduler.unstable_clearLog().filter(entry =>
      entry.startsWith('Compute'),
    );
  }

  function createGate() {
    let open;
    const promise = new Promise(r => {
      open = r;
    });
    return {promise, open};
  }

  // @gate !disableClientCache
  it('dedupes calls within a single transition', async () => {
    const root = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => {
        root.render(
          <>
            <AsyncText text="A" />
            <AsyncText text="A" />
          </>,
        );
      });
    });
    assertLog(['Fetch A']);

    await act(() => resolveText('A'));
    assertLog(['A', 'A']);
    expect(root).toMatchRenderedOutput('AA');
  });

  // @gate !disableClientCache
  it('shares a cache call inside startTransition with the resulting render', async () => {
    let setId;
    function App() {
      const [id, _setId] = useState(null);
      setId = _setId;
      return id === null ? null : <Value id={id} />;
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<App />));
    assertLog([]);

    await act(() => {
      startTransition(() => {
        computeValue('B');
        setId('B');
      });
    });
    assertLog(['Compute B1', 'Render B1']);
    expect(root).toMatchRenderedOutput('B1');
  });

  it('does not share an urgent call outside startTransition with a subsequent transition', async () => {
    let setId;
    function App() {
      const [id, _setId] = useState(null);
      setId = _setId;
      return id === null ? null : <Value id={id} />;
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<App />));

    await act(() => {
      computeValue('C');
      startTransition(() => {
        setId('C');
      });
    });
    assertLog(['Compute C1', 'Compute C2', 'Render C2']);
    expect(root).toMatchRenderedOutput('C2');
  });

  it('recomputes in a subsequent transition', async () => {
    const root = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => {
        root.render(<Value key="first" id="A" />);
      });
    });
    assertLog(['Compute A1', 'Render A1']);

    await act(() => {
      startTransition(() => {
        root.render(<Value key="second" id="A" />);
      });
    });
    assertLog(['Compute A2', 'Render A2']);
    expect(root).toMatchRenderedOutput('A2');
  });

  // @gate !disableClientCache
  it('reuses cached entries from another transition that is still pending', async () => {
    // Use two roots so the transitions render independently while sharing
    // lane storage.
    const rootA = ReactNoop.createRoot();
    const rootB = ReactNoop.createRoot();

    await act(() => {
      startTransition(() => {
        rootA.render(<AsyncText text="A" />);
      });
    });
    assertLog(['Fetch A']);
    expect(rootA).toMatchRenderedOutput(null);

    // The first transition is still pending, so the second transition hits its
    // cached promise on a miss.
    await act(() => {
      startTransition(() => {
        rootB.render(<AsyncText text="A" />);
      });
    });
    assertLog([]);

    await act(() => resolveText('A'));
    assertLog(['A', 'A']);
    expect(rootA).toMatchRenderedOutput('A');
    expect(rootB).toMatchRenderedOutput('A');
  });

  // @gate !disableClientCache
  it('shares a cache across concurrent async actions until all of them finish', async () => {
    let finishFirstAction;
    await act(() => {
      startTransition(async () => {
        computeValue('A');
        await new Promise(resolve => {
          finishFirstAction = resolve;
        });
      });
    });
    assertLog(['Compute A1']);

    // Concurrent async actions share an entangled lane, and therefore its cache.
    await act(() => {
      startTransition(async () => {
        computeValue('A');
      });
    });
    assertLog([]);

    await act(() => finishFirstAction());
    await act(() => {
      startTransition(() => {
        computeValue('A');
      });
    });
    assertLog(['Compute A2']);
  });

  // @gate !disableClientCache
  it('reuses cached results when an interrupted render restarts', async () => {
    let setUrgent;
    function Urgent() {
      const [value, _setValue] = useState(0);
      setUrgent = _setValue;
      Scheduler.log('Urgent ' + value);
      return null;
    }
    function Yield({id}) {
      Scheduler.log('Yield ' + id);
      return null;
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<Urgent />));
    assertLog(['Urgent 0']);

    await act(async () => {
      startTransition(() => {
        root.render(
          <>
            <Urgent />
            <Value id="A" />
            <Yield id={1} />
            <Yield id={2} />
          </>,
        );
      });
      await waitFor(['Urgent 0', 'Compute A1', 'Render A1', 'Yield 1']);

      // Interrupt with a sync update so the transition has to restart.
      ReactNoop.flushSync(() => setUrgent(1));
      assertLog(['Urgent 1']);
    });
    assertLog(['Urgent 1', 'Render A1', 'Yield 1', 'Yield 2']);
    expect(root).toMatchRenderedOutput('A1');
  });

  it('releases a sync update cache upon commit, even within the same event', async () => {
    const root = ReactNoop.createRoot();
    await act(() => {
      ReactNoop.flushSync(() => root.render(<Value key={1} id="A" />));
      ReactNoop.flushSync(() => root.render(<Value key={2} id="A" />));
    });
    assertLog(['Compute A1', 'Render A1', 'Compute A2', 'Render A2']);
    expect(root).toMatchRenderedOutput('A2');
  });

  // @gate !disableClientCache
  it('shares cached results across multiple roots updated by the same transition', async () => {
    const rootA = ReactNoop.createRoot();
    const rootB = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => {
        rootA.render(<Value id="X" />);
        rootB.render(<Value id="X" />);
      });
    });
    expect(takeComputes()).toEqual(['Compute X1']);
    expect(rootA).toMatchRenderedOutput('X1');
    expect(rootB).toMatchRenderedOutput('X1');
  });

  // @gate !disableClientCache
  it('shares a cache call made before an await with an update scheduled after it in an async action', async () => {
    let setId;
    function App() {
      const [id, _setId] = useState(null);
      setId = _setId;
      return id === null ? null : <Value id={id} />;
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<App />));

    let resume;
    await act(() => {
      startTransition(async () => {
        computeValue('A');
        await new Promise(resolve => {
          resume = resolve;
        });
        startTransition(() => setId('A'));
      });
    });
    assertLog(['Compute A1']);

    await act(() => resume());
    assertLog(['Render A1']);
    expect(root).toMatchRenderedOutput('A1');
  });

  // @gate !disableClientCache
  it('disallows calling hooks inside a cached function', async () => {
    const withState = cache(id => {
      const [count] = useState(0);
      return id + count;
    });
    function Reader({id}) {
      return withState(id);
    }
    const root = ReactNoop.createRoot();
    await expect(act(() => root.render(<Reader id="A" />))).rejects.toThrow(
      "Cannot read properties of null (reading 'useState')",
    );
    assertConsoleErrorDev([
      'Hooks, including `use`, cannot be called inside a function wrapped ' +
        'in `cache` on the client. When a call hits the cache, the function ' +
        'body is skipped, which would cause hooks to be called conditionally.\n' +
        '    in Reader (at **)',
    ]);
  });

  // @gate !disableClientCache
  it('disallows calling use() inside a cached function', async () => {
    const Theme = React.createContext('light');
    const readTheme = cache(() => use(Theme));
    function Reader() {
      return readTheme();
    }
    const root = ReactNoop.createRoot();
    await expect(act(() => root.render(<Reader />))).rejects.toThrow(
      "Cannot read properties of null (reading 'use')",
    );
    assertConsoleErrorDev([
      'Hooks, including `use`, cannot be called inside a function wrapped ' +
        'in `cache` on the client. When a call hits the cache, the function ' +
        'body is skipped, which would cause hooks to be called conditionally.\n' +
        '    in Reader (at **)',
    ]);
  });

  it('restores the hooks dispatcher after a cached function returns', async () => {
    const compute = cache(id => id + '!');
    function Reader({id}) {
      const value = compute(id);
      const [suffix] = useState('?');
      return value + suffix;
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<Reader id="A" />));
    expect(root).toMatchRenderedOutput('A!?');
  });

  // @gate !disableClientCache
  it('caches a thrown promise until it settles', async () => {
    let resolved = false;
    let resolve;
    const promise = new Promise(r => {
      resolve = () => {
        resolved = true;
        r();
      };
    });
    const read = cache(() => {
      Scheduler.log('Read');
      if (!resolved) {
        throw promise;
      }
      return 'done';
    });
    function Reader() {
      let thrown;
      try {
        read();
      } catch (x) {
        thrown = x;
      }
      if (thrown !== undefined) {
        try {
          read();
        } catch (x) {
          Scheduler.log(x === thrown ? 'Same promise' : 'Other promise');
        }
        throw thrown;
      }
      return read();
    }
    const root = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => root.render(<Reader />));
    });
    assertLog(['Read', 'Same promise']);
    expect(root).toMatchRenderedOutput(null);

    // Once the promise settles, the cached entry expires and the next call
    // invokes the function again.
    await act(() => resolve());
    assertLog(['Read']);
    expect(root).toMatchRenderedOutput('done');
  });

  it('recomputes in a subsequent urgent update', async () => {
    const root = ReactNoop.createRoot();
    await act(() => {
      ReactNoop.flushSync(() => root.render(<Value key={1} id="U" />));
    });
    assertLog(['Compute U1', 'Render U1']);
    await act(() => {
      ReactNoop.flushSync(() => root.render(<Value key={2} id="U" />));
    });
    assertLog(['Compute U2', 'Render U2']);
    expect(root).toMatchRenderedOutput('U2');
  });

  // @gate !disableClientCache
  it('reuses cached entries from an urgent update still pending on another root', async () => {
    const rootA = ReactNoop.createRoot();
    const rootB = ReactNoop.createRoot();
    // A default-lane update that suspends without a Suspense boundary stays
    // pending on rootA.
    await act(() =>
      rootA.render(
        <>
          <Value id="U" />
          <Gate promise={createGate().promise} />
        </>,
      ),
    );
    expect(takeComputes()).toEqual(['Compute U1']);

    await act(() => {
      ReactNoop.flushSync(() => rootB.render(<Value id="U" />));
    });
    assertLog(['Render U1']);
    expect(rootB).toMatchRenderedOutput('U1');
  });

  // Leaves a transition pending on `stuckRoot` with "X" cached, then cycles
  // through the remaining transition lanes on a separate root so the next
  // transition wraps around and lands in the same lane as the stuck one.
  async function landNextTransitionInStuckLane(stuckRoot) {
    await act(() => {
      startTransition(() =>
        stuckRoot.render(
          <>
            <Value id="X" />
            <Gate promise={createGate().promise} />
          </>,
        ),
      );
    });
    expect(takeComputes()).toEqual(['Compute X1']);
    const other = ReactNoop.createRoot();
    for (let i = 0; i < 9; i++) {
      await act(() => {
        startTransition(() => other.render(i));
      });
    }
    Scheduler.unstable_clearLog();
  }

  // @gate !disableClientCache
  it('shares pending lane storage when a new transition wraps into the same lane, and releases on commit', async () => {
    const root = ReactNoop.createRoot();
    await landNextTransitionInStuckLane(root);
    await act(() => {
      startTransition(() => root.render(<Value id="X" />));
    });
    // Both transitions share the same lane, so the second render hits the cache.
    expect(takeComputes()).toEqual([]);

    await act(() => {
      startTransition(() => root.render(<Value key="again" id="X" />));
    });
    expect(takeComputes()).toEqual(['Compute X2']);
  });

  // @gate !disableClientCache
  it('shares an outside-render cache call with pending work in the same lane', async () => {
    const root = ReactNoop.createRoot();
    await landNextTransitionInStuckLane(root);

    await act(() => {
      startTransition(() => {
        computeValue('Y');
        root.render(
          <>
            <Value id="X" />
            <Value id="Y" />
          </>,
        );
      });
    });
    // The lane's storage contains both the stuck transition's "X" and the
    // event handler's "Y".
    expect(takeComputes()).toEqual(['Compute Y2']);
    expect(root).toMatchRenderedOutput('X1Y2');
  });

  // @gate !disableClientCache
  it('shares a lane cache with another root updated in the same lane', async () => {
    const stuckRoot = ReactNoop.createRoot();
    const otherRoot = ReactNoop.createRoot();
    await landNextTransitionInStuckLane(stuckRoot);

    await act(() => {
      startTransition(() => {
        otherRoot.render(<Value id="X" label="other" />);
        stuckRoot.render(<Value id="X" label="stuck" />);
      });
    });
    // Both roots have work pending on this lane, so they share its storage.
    expect(Scheduler.unstable_clearLog()).toEqual([
      'Render other X1',
      'Render stuck X1',
    ]);
  });

  // @gate !disableClientCache
  it('shares a pending transition entry with another root rendered first by a later transition', async () => {
    const stuckRoot = ReactNoop.createRoot();
    const otherRoot = ReactNoop.createRoot();
    await act(() => {
      startTransition(() =>
        stuckRoot.render(
          <>
            <Value id="X" />
            <Gate promise={createGate().promise} />
          </>,
        ),
      );
    });
    expect(takeComputes()).toEqual(['Compute X1']);
    await act(() => {
      startTransition(() => {
        otherRoot.render(<Value id="X" label="other" />);
        stuckRoot.render(<Value id="X" label="stuck" />);
      });
    });
    expect(Scheduler.unstable_clearLog()).toEqual([
      'Render other X1',
      'Render stuck X1',
    ]);
  });

  // @gate !disableClientCache
  it('releases a transition lane claimed outside a render when no update is scheduled', async () => {
    const stuck = createGate();
    let setLabel;
    function App({isStuck}) {
      const [label, _setLabel] = useState('start');
      setLabel = _setLabel;
      return (
        <>
          {isStuck ? <Value id="S" /> : null}
          {isStuck ? <Gate promise={stuck.promise} /> : null}
          {label}
        </>
      );
    }
    const rootA = ReactNoop.createRoot();
    const rootB = ReactNoop.createRoot();
    await act(() => rootA.render(<App isStuck={false} />));

    // A transition that suspends without a boundary keeps its lane and storage
    // pending.
    await act(() => {
      startTransition(() => rootA.render(<App isStuck={true} />));
    });
    expect(takeComputes()).toEqual(['Compute S1']);
    expect(rootA).toMatchRenderedOutput('start');

    // Cycle through the remaining transition lanes so the next transition wraps
    // around to the stuck lane.
    for (let i = 0; i < 9; i++) {
      await act(() => {
        startTransition(() => rootB.render(i));
      });
    }
    Scheduler.unstable_clearLog();

    // Calling a cached function inside startTransition without scheduling an
    // update claims the stuck lane for this event, then releases it at event end.
    await act(() => {
      startTransition(() => {
        computeValue('S');
      });
    });
    expect(takeComputes()).toEqual([]);

    // The next event's transition receives a fresh lane and is not blocked by
    // the stuck transition.
    await act(() => {
      startTransition(() => setLabel('next'));
    });
    Scheduler.unstable_clearLog();
    expect(rootA).toMatchRenderedOutput('next');
  });

  // @gate !disableClientCache
  it('preserves outside-render cache entries across a flushSync commit within the same event', async () => {
    let setId;
    function App() {
      const [id, _setId] = useState(null);
      setId = _setId;
      return id === null ? null : <Value id={id} />;
    }
    const root = ReactNoop.createRoot();
    const other = ReactNoop.createRoot();
    await act(() => root.render(<App />));

    await act(() => {
      startTransition(() => {
        computeValue('B');
        ReactNoop.flushSync(() => other.render('other'));
        setId('B');
      });
    });
    assertLog(['Compute B1', 'Render B1']);
    expect(root).toMatchRenderedOutput('B1');
  });

  // @gate !disableClientCache
  it('caches thrown errors for the duration of the transition', async () => {
    let calls = 0;
    const throws = cache(id => {
      calls++;
      throw new Error('Oops ' + id);
    });
    const errors = [];
    function Thrower({id}) {
      try {
        throws(id);
      } catch (error) {
        errors.push(error);
      }
      return null;
    }
    const root = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => {
        root.render(
          <>
            <Thrower id={1} />
            <Thrower id={1} />
            <Thrower id={2} />
          </>,
        );
      });
    });
    expect(calls).toBe(2);
    expect(errors.length).toBe(3);
    expect(errors[0]).toBe(errors[1]);
    expect(errors[2]).not.toBe(errors[0]);
  });

  it('cacheSignal() returns null', async () => {
    let signalInRender;
    let signalInCachedFunction;
    const read = cache(() => {
      signalInCachedFunction = cacheSignal();
      return null;
    });
    function Component() {
      signalInRender = cacheSignal();
      return read();
    }
    const root = ReactNoop.createRoot();
    await act(() => root.render(<Component />));
    expect(signalInRender).toBe(null);
    expect(signalInCachedFunction).toBe(null);
    expect(cacheSignal()).toBe(null);
    let signalInHandler;
    startTransition(() => {
      signalInHandler = cacheSignal();
    });
    expect(signalInHandler).toBe(null);
  });

  // @gate disableClientCache
  it('passes through without caching when disableClientCache is enabled', async () => {
    const root = ReactNoop.createRoot();
    await act(() => {
      startTransition(() => {
        root.render(
          <>
            <Value id="A" />
            <Value id="A" />
          </>,
        );
      });
    });
    assertLog(['Compute A1', 'Render A1', 'Compute A2', 'Render A2']);
  });
});
