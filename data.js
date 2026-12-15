// Defaults and limits for racks, plus storage settings. A rack is a grid of levels (rows, level 1 is the floor) by bays (columns). Spaces are numbered from the floor level upwards, left to right within a level.
let defaultLevelCount = 4

let defaultBayCount = 4

let maxRackSideCount = 10

// The rack index used in a location to mean the floor of a room instead of a rack.
let floorAreaIndex = -1

// The relay server that holds the synced copy of the inventory, reached through its Tailscale Funnel address.
const RELAY_SYNC_URL = `https://dars-server.tail5b327b.ts.net/sync`

// The keys the sync tokens are kept under. They are separate from the inventory key so a backup or a push can never carry a token. The read-write key is the one the single token field used before there were two.
let relayWriteTokenKey = `freezerInventory.relayToken`

let relayReadTokenKey = `freezerInventory.relayReadToken`

// The key of the saved choice to skip the export reminder when pulling from the server. It is separate from the inventory key so a backup or a push never carries it.
let skipSyncExportPromptKey = `freezerInventory.skipSyncExportPrompt`

// The keys of the saved choices to push every change and to pull when the page loads. They are separate from the inventory key so a backup or a push never carries them.
let autoPushKey = `freezerInventory.autoPush`

let autoPullKey = `freezerInventory.autoPull`

// How long the result banner stays on screen before it goes away by itself.
let bannerDurationMillis = 3000

// How long a sync request may take before it counts as unreachable.
let relayTimeoutMillis = 15000

let storageKey = `freezerInventory`

let storageVersion = 5

// Product colours, one row per choice, columns: stored value, label. An empty stored value means no colour has been assigned.
let productColourRows = [[``, `No colour`], [`brown`, `Brown`], [`white`, `White`]]

let productColourNames = [`brown`, `white`]
