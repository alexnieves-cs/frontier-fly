/**
 * frontier-fly's embeddable player: `import { ... } from 'frontier-fly/embed'`. Experimental, like
 * `frontier-fly/experimental`: any minor release may change it, and the changelog says what changed.
 *
 * The site serves the player (embed.html) and `embed.js`, which defines `<frontier-fly-player>` for any page that
 * loads it (docs/EMBED.md). This entry is the same element for a bundled app (`definePlayer`), the message API the
 * player and its host page speak over postMessage, and the flight-log reader the player plays replays with.
 * Nothing touches the DOM at import time.
 */
export { EMBED_PROTOCOL, EMBED_PROTOCOL_VERSION, embedMessage, readEmbedCommand, readEmbedEvent } from '../embed/protocol';
export type { EmbedCommand, EmbedEvent, EmbedFlightInfo, EmbedLiveSource, EmbedMessage, EmbedReplaySource, EmbedSource } from '../embed/protocol';
export { definePlayer, PLAYER_ATTRIBUTES, PLAYER_TAG, playerUrl } from '../embed/element';
export type { FrontierFlyPlayerElement, FrontierFlyPlayerEventMap } from '../embed/element';
export { flightFromLog, flightFromMessages, isMcap, MAX_BOXES, MAX_FRAMES, MAX_REPLAY_BYTES, parseReplay } from '../embed/flight';
export type { EmbedFlight } from '../embed/flight';
