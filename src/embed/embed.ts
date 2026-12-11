// The site's embed.js: defines <frontier-fly-player> for any page that loads it (docs/EMBED.md). Built on its
// own by vite.config.ts (embedScript) to a fixed name at the site root, with no other files to fetch.
import { definePlayer } from './element';

definePlayer(import.meta.url);
