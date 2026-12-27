# The local server answers only its own page, and the page renders no untrusted markup

*The server, its guard and the page it served are replaced by ADR 0033: the engine runs inside the app and nobody can send it a request. The rule that untrusted text never becomes markup stands; it is `crates/sakuban-ui/src/kit/markdown.rs` now, and the web editor's page has a content security policy of its own (`crates/sakuban-web/page/index.html`).*

The server writes files and starts agents, so a request it accepts is as strong as a shell. It accepts a request only when all of these hold (`server/app.ts`, `guard`):

- `Host` is a loopback name, which stops DNS rebinding.
- `Origin`, when present, is this server, which stops other sites calling the API.
- Every request that changes something has a JSON body. A cross-site form cannot send one without a preflight, and the server never grants a preflight.

The page itself is the other way in, so it never turns untrusted text into markup. The specification is written by agents and by other people:

- Markdown is rendered to React elements, and raw HTML in it is never made into markup (`src/features/document/Markdown.tsx`). Diffs are drawn as text (`src/features/runs/DiffView.tsx`).
- The content security policy lets the page run only its own script (`server/index.ts`). It is the backstop in case the markdown rule ever fails.
- The typefaces ship with the interface, so no page load reaches a font service (`src/main.tsx`). `assetsInlineLimit: 0` in `vite.config.ts` keeps every font a file of its own: inlined as `data:` addresses, two subsets of the faces were blocked by the policy, which loads fonts from the page's own origin only.
