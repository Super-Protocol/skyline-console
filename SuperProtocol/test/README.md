# SuperProtocol/test

Unit tests for the standalone SPVM console assets in `SuperProtocol/assets/`.

They run under the repository's existing jest setup (jsdom), so they need no
extra tooling:

```sh
yarn test:unit SuperProtocol/test
```

The assets are plain `<script>` files, not modules. A test loads one by
setting `window.SP_CONSOLE_MANUAL_INIT = true` (so the script does not start
itself on import), requiring the file, and reading the namespace it publishes
on `window`. Everything worth asserting is a pure function over explicit
arguments — no network, no navigation, no timers.

`fixtures/` holds the page used by the browser design check (axe, 390px
overflow, console errors). It is not part of the jest run and is never
shipped: only `SuperProtocol/assets/` reaches the image.

`pre-commit-hook.test.js` is the exception: it asserts the repository's own
hook, not an asset. `lint-staged` is scoped to the directories the project
lints (`src`, `test`), so a commit that stages a file under `SuperProtocol/`
records it byte for byte — the SHA256 of a published asset must not change
because someone committed next to it. The test replays the hook in a throwaway
git repository with the real lint configuration, and still expects a staged
`src/` file to be reformatted.
