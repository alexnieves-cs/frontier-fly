# frontier-fly SDK examples

Two small projects that use the TypeScript SDK the way someone outside this repository would: installed from
the packed tarball, with nothing from `src/`. CI packs the SDK, installs it into a copy of each and runs them
(`npm run test:sdk`, scripts/sdk/smoke.mjs). [docs/SDK.md](../../docs/SDK.md) is the guide.

| Folder | What it shows | Run it |
| --- | --- | --- |
| [node/](node/) | Validate a mission file, fly one scored FrontierBench flight, write it as `flight.svg` | `npm install <tarball> && npm start` |
| [web/](web/) | The same flight in a browser tab, drawn on a canvas, bundled by Vite | `npm install <tarball> && npm run dev` |

`<tarball>` is a release's `frontier-fly-sdk-<version>.tgz` URL, or a local `npm run build:sdk` output
(`../../../dist-sdk/frontier-fly-sdk-<version>.tgz` from either folder).
