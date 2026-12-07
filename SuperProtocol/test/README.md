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
