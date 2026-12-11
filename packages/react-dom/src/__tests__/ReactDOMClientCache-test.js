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
let ReactDOMClient;
let ReactDOMServer;
let Activity;
let Scheduler;
let act;
let assertLog;
let cache;
let use;
let startTransition;
let Suspense;
let ViewTransition;

let pendingTexts;
let fetchText;
let computeValue;
let nextValue;

describe('ReactDOMClientCache', () => {
  let container;

  beforeEach(() => {
    jest.resetModules();
    React = require('react');
    ReactDOMClient = require('react-dom/client');
    ReactDOMServer = require('react-dom/server');
    Activity = React.Activity;
    Scheduler = require('scheduler');
    const InternalTestUtils = require('internal-test-utils');
    act = InternalTestUtils.act;
    assertLog = InternalTestUtils.assertLog;
    cache = React.cache;
    use = React.use;
    startTransition = React.startTransition;
    Suspense = React.Suspense;
    ViewTransition = React.ViewTransition;

    container = document.createElement('div');
    document.body.appendChild(container);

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

    nextValue = 1;
    computeValue = cache(id => {
      const value = id + nextValue++;
      Scheduler.log('Compute ' + value);
      return value;
    });
  });

  afterEach(() => {
    document.body.removeChild(container);
  });

  function resolveText(text) {
    const resolve = pendingTexts.get(text);
    pendingTexts.delete(text);
    resolve();
  }

  function AsyncText({text}) {
    const value = use(fetchText(text));
    Scheduler.log(value);
    return <span>{value}</span>;
  }

  function Value({id}) {
    const value = computeValue(id);
    Scheduler.log('Render ' + value);
    return <span>{value}</span>;
  }

  function takeComputes() {
    return Scheduler.unstable_clearLog().filter(
      entry => entry.startsWith('Compute') || entry.startsWith('Fetch'),
    );
  }

  // @gate !disableClientCache
  it('hydrates a Suspense boundary with entries from the render that mounted it', async () => {
    // The server rendered both components with the same cached value.
    container.innerHTML = '<span>X1</span><!--$--><span>X1</span><!--/$-->';
    function App() {
      return (
        <>
          <Value id="X" />
          <Suspense fallback="Loading">
            <Value id="X" />
          </Suspense>
        </>
      );
    }
    await act(() => {
      ReactDOMClient.hydrateRoot(container, <App />, {
        onRecoverableError(error) {
          Scheduler.log('Recoverable: ' + error.message);
        },
      });
    });
    // The boundary hydrates in a separate render, continuing the mount render's
    // cache.
    expect(Scheduler.unstable_clearLog()).toEqual([
      'Compute X1',
      'Render X1',
      'Render X1',
    ]);
    expect(container.innerHTML).toBe(
      '<span>X1</span><!--$--><span>X1</span><!--/$-->',
    );
  });

  // @gate !disableClientCache
  it('retries a Suspense boundary that suspends while hydrating with its cached promise', async () => {
    container.innerHTML = '<!--$--><span>A</span><!--/$-->';
    await act(() => {
      ReactDOMClient.hydrateRoot(
        container,
        <Suspense fallback="Loading">
          <AsyncText text="A" />
        </Suspense>,
      );
    });
    expect(takeComputes()).toEqual(['Fetch A']);

    await act(() => resolveText('A'));
    expect(takeComputes()).toEqual([]);
    expect(container.innerHTML).toBe('<!--$--><span>A</span><!--/$-->');
  });

  // @gate !disableClientCache
  it('retries a Suspense boundary that falls back to client rendering with its cached promise', async () => {
    // Server emitted a client-rendered fallback marker.
    container.innerHTML = '<!--$!-->Loading<!--/$-->';
    await act(() => {
      ReactDOMClient.hydrateRoot(
        container,
        <Suspense fallback="Loading">
          <AsyncText text="A" />
        </Suspense>,
        {
          onRecoverableError() {
            Scheduler.log('Recoverable error');
          },
        },
      );
    });
    expect(takeComputes()).toEqual(['Fetch A']);

    await act(() => resolveText('A'));
    expect(takeComputes()).toEqual([]);
    expect(container.textContent).toBe('A');
  });

  // @gate !disableClientCache
  it('hydrates an Activity boundary with entries from the render that mounted it', async () => {
    // The server rendered both components with the same cached value.
    container.innerHTML = ReactDOMServer.renderToString(
      <>
        <span>X1</span>
        <Activity>
          <span>X1</span>
        </Activity>
      </>,
    );
    const serverHTML = container.innerHTML;
    await act(() => {
      ReactDOMClient.hydrateRoot(
        container,
        <>
          <Value id="X" />
          <Activity>
            <Value id="X" />
          </Activity>
        </>,
        {
          onRecoverableError(error) {
            Scheduler.log('Recoverable: ' + error.message);
          },
        },
      );
    });
    expect(Scheduler.unstable_clearLog()).toEqual([
      'Compute X1',
      'Render X1',
      'Render X1',
    ]);
    expect(container.innerHTML).toBe(serverHTML);
  });

  // @gate !disableClientCache
  it('retries an Activity boundary that suspends while hydrating with its cached promise', async () => {
    container.innerHTML = ReactDOMServer.renderToString(
      <Activity>
        <span>A</span>
      </Activity>,
    );
    const serverHTML = container.innerHTML;
    await act(() => {
      ReactDOMClient.hydrateRoot(
        container,
        <Activity>
          <AsyncText text="A" />
        </Activity>,
      );
    });
    expect(takeComputes()).toEqual(['Fetch A']);

    await act(() => resolveText('A'));
    expect(takeComputes()).toEqual([]);
    expect(container.innerHTML).toBe(serverHTML);
  });

  // @gate !disableClientCache
  it('preserves held cache entries when a dehydrated Activity falls back to client rendering', async () => {
    // Server emitted a <div> inside the Activity, while the client renders
    // <span>, forcing a client-render fallback during hydration.
    container.innerHTML = ReactDOMServer.renderToString(
      <>
        <span>X1</span>
        <Activity>
          <div>server</div>
        </Activity>
      </>,
    );
    const recoverableErrors = [];
    await act(() => {
      ReactDOMClient.hydrateRoot(
        container,
        <>
          <Value id="X" />
          <Activity>
            <Value id="X" />
          </Activity>
        </>,
        {
          onRecoverableError(error) {
            recoverableErrors.push(error.message);
          },
        },
      );
    });
    expect(recoverableErrors.length).toBeGreaterThan(0);
    expect(takeComputes()).toEqual(['Compute X1']);
    expect(container.textContent).toBe('X1X1');
  });

  describe('in a view transition', () => {
    let originalStartViewTransition;
    let originalAnimate;
    let originalGetAnimations;
    let finishUpdate;

    beforeEach(() => {
      originalStartViewTransition = document.startViewTransition;
      originalAnimate = Element.prototype.animate;
      originalGetAnimations = Element.prototype.getAnimations;
      Element.prototype.animate = function () {
        return {cancel() {}, finished: Promise.resolve()};
      };
      Element.prototype.getAnimations = function () {
        return [];
      };
      if (typeof CSS === 'undefined') {
        global.CSS = {escape: str => str};
      } else if (!CSS.escape) {
        CSS.escape = str => str;
      }
      if (!document.fonts) {
        Object.defineProperty(document, 'fonts', {
          value: {status: 'loaded', ready: Promise.resolve()},
          configurable: true,
        });
      }
      // Simulate the browser invoking the view transition update callback in a
      // later task.
      finishUpdate = null;
      document.startViewTransition = function ({update}) {
        let resolve;
        const done = new Promise(r => {
          resolve = r;
        });
        finishUpdate = () => {
          finishUpdate = null;
          update();
          resolve();
        };
        return {
          ready: done,
          finished: done,
          skipTransition() {},
        };
      };
    });

    afterEach(() => {
      Element.prototype.animate = originalAnimate;
      Element.prototype.getAnimations = originalGetAnimations;
      if (originalStartViewTransition) {
        document.startViewTransition = originalStartViewTransition;
      } else {
        delete document.startViewTransition;
      }
    });

    // @gate !disableClientCache && enableViewTransition
    it('preserves held cache entries on a Suspense boundary across a deferred view transition commit', async () => {
      let open;
      const gate = new Promise(r => {
        open = r;
      });
      function Gate() {
        use(gate);
        return null;
      }
      function App({show}) {
        if (!show) {
          return null;
        }
        return (
          <ViewTransition>
            <div>
              <Suspense fallback="Loading">
                <Value id="X" />
                <Gate />
              </Suspense>
            </div>
          </ViewTransition>
        );
      }
      const root = ReactDOMClient.createRoot(container);
      await act(() => root.render(<App show={false} />));

      await act(() => {
        startTransition(() => root.render(<App show={true} />));
      });
      expect(takeComputes()).toEqual(['Compute X1']);
      expect(finishUpdate).not.toBe(null);

      await act(() => finishUpdate());
      expect(container.textContent).toBe('Loading');

      // The retry reuses the cache held by the Suspense boundary.
      await act(() => open());
      assertLog(['Render X1']);
      await act(() => finishUpdate());
      expect(container.textContent).toBe('X1');
    });
  });

  // This test imports a second renderer. Because of how the renderers are
  // built, it only works when running tests using the actual build artifacts,
  // not the source files.
  // @gate !source && !disableClientCache
  it('shares an outside-render cache call across multiple renderers in a transition', async () => {
    const ReactNoop = require('react-noop-renderer');
    function PlainValue({id}) {
      return computeValue(id);
    }
    const noopRoot = ReactNoop.createRoot(null);
    const domRoot = ReactDOMClient.createRoot(container);
    await act(() => {
      startTransition(() => {
        computeValue('A');
        noopRoot.render(<PlainValue id="A" />);
        domRoot.render(<PlainValue id="A" />);
      });
    });
    assertLog(['Compute A1']);
    expect(container.textContent).toBe('A1');
    expect(noopRoot).toMatchRenderedOutput('A1');
  });
});
