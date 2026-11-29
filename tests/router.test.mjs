import assert from "node:assert/strict";
import test from "node:test";
import { getRoute, setRoute } from "../script/systems/router.js";

test("parses a recovery link with a hyphenated route and keeps its token in the fragment", t => {
    const token = "A".repeat(43);
    const location = { pathname: "/", search: "", hash: "" };
    const history = {
        state: null,
        replaceState(_state, _title, url) {
            const parsed = new URL(url, "https://lettering.example");
            location.search = parsed.search;
            location.hash = parsed.hash;
        }
    };
    globalThis.window = { location, history };
    t.after(() => { delete globalThis.window; });

    setRoute("reset-password", { token });
    assert.equal(location.hash, `#/reset-password?token=${token}`);
    assert.equal(location.search, "");
    assert.deepEqual(getRoute(), { name: "reset-password", params: { token } });

    setRoute("classic", { mode: "learning", wordTarget: 5 });
    assert.deepEqual(getRoute(), { name: "classic", params: { mode: "learning", wordTarget: "5" } });
});
