(function (root) {
    "use strict";

    function sameRoute(a, b) {
        return JSON.stringify(a) === JSON.stringify(b);
    }

    // One history entry per logical view. The root guard is installed on a
    // real interaction, so browsers that skip synthetic entries are less
    // likely to skip it. Normal navigation, reload and logout still work.
    function create(options, browser = root) {
        const history = browser.history;
        const doc = browser.document;
        const marker = "hawa:" + options.scope;
        const isOurs = state => state?.hawa === marker;
        const makeState = (route, previous = null, guard = false, guarded = false) =>
            ({ hawa: marker, route, previous, guard, guarded });

        let current = isOurs(history.state) && !history.state.guard
            ? history.state
            : makeState(options.initial);

        history.replaceState(current, "", options.url(current.route));
        let restoring = false;
        let confirming = false;
        let guardInstalled = Boolean(current.guarded);

        function installGuard(event) {
            if (event && !event.isTrusted) return;
            if (guardInstalled || options.protectExit === false) return;
            guardInstalled = true;
            history.replaceState(makeState(current.route, null, true, true), "", options.url(current.route));
            current = makeState(current.route, null, false, true);
            history.pushState(current, "", options.url(current.route));
        }

        doc.addEventListener("click", installGuard, true);
        doc.addEventListener("keydown", installGuard, true);

        function record(route, replace = false, force = false) {
            if ((!force && restoring) || sameRoute(current.route, route)) return;
            // A user's real click/keyboard action normally installs the guard
            // before this call. No guard is required for internal document links.
            const next = makeState(route, replace ? current.previous : current.route,
                false, guardInstalled);
            if (replace) history.replaceState(next, "", options.url(route));
            else history.pushState(next, "", options.url(route));
            current = next;
        }

        async function render(route) {
            restoring = true;
            try {
                const fallback = await options.render(route);
                if (fallback && !sameRoute(fallback, current.route)) {
                    current = makeState(fallback, current.previous, false, guardInstalled);
                    history.replaceState(current, "", options.url(fallback));
                }
            } catch (error) {
                console.error("Navigation restore failed:", error);
                options.onError?.(error);
            } finally {
                restoring = false;
            }
        }

        async function go(route, replace = false) {
            record(route, replace, true);
            await render(route);
        }

        function backTo(route) {
            if (sameRoute(current.previous, route)) {
                history.back();
            } else {
                return go(route, true);
            }
        }

        browser.addEventListener("popstate", async event => {
            const next = event.state;
            if (!isOurs(next)) return;
            if (next.guard) {
                if (confirming) return;
                confirming = true;
                try {
                    const leave = await options.confirmExit();
                    if (leave) {
                        history.back();
                    } else {
                        // Stay on the root view; do not create repeated guard entries.
                        current = makeState(next.route, null, false, true);
                        history.pushState(current, "", options.url(current.route));
                        await render(current.route);
                    }
                } finally {
                    confirming = false;
                }
                return;
            }
            current = next;
            guardInstalled = Boolean(next.guarded);
            await render(next.route);
        });

        return {
            record,
            go,
            backTo,
            restore: () => render(current.route),
            current: () => current.route,
            isRestoring: () => restoring
        };
    }

    const api = { create, sameRoute };
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        root.HawaNavigation = api;
    }
})(typeof window !== "undefined" ? window : globalThis);
