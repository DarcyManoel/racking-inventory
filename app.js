let state = null

let viewState = {
	tab: `overview`,
	roomIndex: 0,
	rackIndex: 0,
	openLocation: null,
	searchQuery: ``,
	editingProductId: null,
	heldModal: null,
	message: ``,
	loadWarning: ``,
	saveFailed: false,
	productEdit: null,
	copyLabel: `Copy stock`,
	rackScrollPositions: {},
	switchScrollPositions: {},
	isSyncing: false,
	isTransferOpen: false,
	replacePrompt: null,
	isPushQueued: false,
	banner: null,
	bannerTimeoutId: null
}

// Escapes user-entered names and batch codes so they cannot break the page markup.
let makeSafeForHtml = (text) => String(text).replace(/&/g, `&amp;`).replace(/</g, `&lt;`).replace(/>/g, `&gt;`).replace(/"/g, `&quot;`)

let makeSwatchHtml = (product) => `<span class="swatch ${determineProductColour(product) || `none`}"></span>`

let makeColourOptionsHtml = (selectedColour) => productColourRows.map(([value, label]) => `<option value="${value}"${value === (selectedColour || ``) ? ` selected` : ``}>${label}</option>`).join(``)

// Saves and redraws after every change. With push every change switched on, the change is also sent to the server, except when it just came from the server (shouldAutoPush false).
let commitChange = (message, shouldAutoPush = true) => {
	viewState.saveFailed = !saveState(state).isOk
	viewState.message = message || ``
	render()

	if (shouldAutoPush && loadFlag(autoPushKey)) requestAutoPush()
}

let handleResult = (result) => commitChange(result.isOk ? `` : result.message)

// The floating result of a push or a pull. It is drawn into its own holder, so it can be shown and removed without a redraw of the page that would interrupt typing.
let renderBanner = () => viewState.banner === null ? `` : `<div class="banner ${viewState.banner.isSuccess ? `success` : ``}" role="status" onclick="dismissBanner()">${makeSafeForHtml(viewState.banner.message)}</div>`

let updateBannerHolder = () => {
	let holderElement = document.getElementById(`banner-holder`)

	if (holderElement) holderElement.innerHTML = renderBanner()
}

let dismissBanner = () => {
	clearTimeout(viewState.bannerTimeoutId)
	viewState.banner = null
	updateBannerHolder()
}

let showBanner = (message, isSuccess) => {
	clearTimeout(viewState.bannerTimeoutId)
	viewState.banner = {
		message: message,
		isSuccess: isSuccess
	}
	viewState.bannerTimeoutId = setTimeout(dismissBanner, bannerDurationMillis)
	updateBannerHolder()
}

let renderMessage = () => viewState.message === `` ? `` : `<p class="message">${makeSafeForHtml(viewState.message)}</p>`

// One tile showing a space's products with their batches indented beneath, used for rack and floor spaces and for held pallets. The tone class sets the colours. fitSpaceCell trims whatever does not fit.
let renderSpaceTile = (space, onclickText, ariaLabel, searchClass) => {
	let lines = space.entries.map(entry => {
		let batchLines = entry.batches.length === 0 ? `<span class="space-line batch uncounted">not counted</span>` : entry.batches.map(batch => `<span class="space-line batch">${makeSafeForHtml(makeBatchText(batch, false))}</span>`).join(``)

		return `<span class="space-line product">${makeSafeForHtml(findProduct(state, entry.productId).name)}</span>${batchLines}`
	}).join(``)
	let stateClass = determineSpaceStatus(space) === `empty` ? `empty` : space.isUnfinished === true ? `unfinished` : ``
	let expiryStatus = determineSpaceExpiryStatus(space)
	let expiryClass = expiryStatus === `expired` ? `has-expired` : expiryStatus === `expiringSoon` ? `has-expiring-soon` : ``
	let expiryFlag = expiryClass === `` ? `` : `<span class="expiry-flag"></span>`

	return `<button class="space-cell tone-${determineSpaceTone(state, space)} ${stateClass} ${expiryClass} ${searchClass || ``}" onclick="${onclickText}" aria-label="${makeSafeForHtml(ariaLabel)}"><span class="space-lines">${lines}</span>${expiryFlag}</button>`
}

// The overview cell of a rack or floor space. An unavailable location is drawn as an empty gap so the other spaces keep their positions.
// The class that highlights or dims an overview cell while a search is active. Without a search every cell is drawn normally.
let makeSearchClass = (isMatch) => viewState.searchQuery.trim() === `` ? `` : isMatch ? `search-match` : `search-dimmed`

let renderSpaceCell = (roomIndex, rackIndex, spaceIndex) => {
	let location = makeLocation(roomIndex, rackIndex, spaceIndex)
	let space = getSpace(state, location)

	if (space.isUnavailable === true) return `<span class="space-gap"></span>`

	return renderSpaceTile(space, `openSpace(${roomIndex},${rackIndex},${spaceIndex})`, makeSpaceLabel(state, location), makeSearchClass(doesSpaceMatchSearch(state, space, viewState.searchQuery)))
}

// Hides lines from the end until the rest fit, then ends the cell with an ellipsis line so it is clear there is more. It measures the real layout, so it runs after every render and on resize.
let fitSpaceCell = (cellElement) => {
	let linesElement = cellElement.querySelector(`.space-lines`)

	if (linesElement === null) return

	let lineElements = [...linesElement.querySelectorAll(`.space-line`)]
	let isOverflowing = () => linesElement.scrollHeight > linesElement.clientHeight

	if (!isOverflowing()) return

	let ellipsisElement = document.createElement(`span`)

	ellipsisElement.className = `space-line more`
	ellipsisElement.textContent = `\u2026`
	linesElement.append(ellipsisElement)

	while (isOverflowing() && lineElements.length > 0) lineElements.pop().remove()
}

// Shows a fade on each side of a rack that has more locations beyond the visible window.
let updateRackFades = (scrollElement) => {
	let windowElement = scrollElement.parentElement

	windowElement.classList.toggle(`can-scroll-left`, scrollElement.scrollLeft > 1)
	windowElement.classList.toggle(`can-scroll-right`, scrollElement.scrollLeft + scrollElement.clientWidth < scrollElement.scrollWidth - 1)
	windowElement.classList.toggle(`can-scroll-up`, scrollElement.scrollTop > 1)
	windowElement.classList.toggle(`can-scroll-down`, scrollElement.scrollTop + scrollElement.clientHeight < scrollElement.scrollHeight - 1)
}

let handleRackScroll = (scrollElement, roomIndex, rackIndex) => {
	viewState.rackScrollPositions[`${roomIndex}-${rackIndex}`] = {
		left: scrollElement.scrollLeft,
		top: scrollElement.scrollTop
	}
	updateRackFades(scrollElement)
}

// Puts each rack back where it was scrolled to after a re-render. A rack not scrolled yet starts at the floor, so the lowest levels show first and the fade at the top shows there are more above.
let restoreRackScrolls = () => document.querySelectorAll(`.rack-scroll`).forEach(scrollElement => {
	let savedPosition = viewState.rackScrollPositions[`${scrollElement.dataset.roomIndex}-${scrollElement.dataset.rackIndex}`]

	scrollElement.scrollLeft = savedPosition ? savedPosition.left : 0
	scrollElement.scrollTop = savedPosition ? savedPosition.top : scrollElement.scrollHeight
	updateRackFades(scrollElement)
})

let handleSwitchScroll = (switchElement) => {
	viewState.switchScrollPositions[switchElement.dataset.switchName] = switchElement.scrollLeft
}

// Puts the room and rack selectors back where they were scrolled to after a re-render, then scrolls just far enough to keep the selected button in view.
let restoreSwitchScrolls = () => document.querySelectorAll(`.room-switch, .rack-switch`).forEach(switchElement => {
	let selectedButton = switchElement.querySelector(`button.selected`)

	switchElement.scrollLeft = viewState.switchScrollPositions[switchElement.dataset.switchName] || 0

	if (selectedButton !== null && selectedButton.offsetLeft < switchElement.scrollLeft) switchElement.scrollLeft = selectedButton.offsetLeft
	else if (selectedButton !== null && selectedButton.offsetLeft + selectedButton.offsetWidth > switchElement.scrollLeft + switchElement.clientWidth) switchElement.scrollLeft = selectedButton.offsetLeft + selectedButton.offsetWidth - switchElement.clientWidth

	viewState.switchScrollPositions[switchElement.dataset.switchName] = switchElement.scrollLeft
})

let renderRack = (roomIndex, rackIndex) => {
	let rack = state.rooms[roomIndex].racks[rackIndex]
	let cells = ``

	for (let levelIndex = rack.levelCount - 1; levelIndex >= 0; levelIndex--) {
		for (let bayIndex = 0; bayIndex < rack.bayCount; bayIndex++) cells += renderSpaceCell(roomIndex, rackIndex, levelIndex * rack.bayCount + bayIndex)
	}

	return `<section class="rack ${rackIndex === viewState.rackIndex ? `selected` : ``}" style="--rack-bays:${rack.bayCount};--stand-levels:${defaultLevelCount};--window-bays:${Math.min(rack.bayCount, defaultBayCount)};--window-levels:${Math.min(rack.levelCount, defaultLevelCount)}"><h2>${makeSafeForHtml(rack.name)}</h2><div class="rack-stand"><div class="rack-window"><div class="rack-scroll" data-room-index="${roomIndex}" data-rack-index="${rackIndex}" onscroll="handleRackScroll(this,${roomIndex},${rackIndex})"><div class="rack-grid">${cells}</div></div><span class="rack-fade left"></span><span class="rack-fade right"></span><span class="rack-fade top"></span><span class="rack-fade bottom"></span></div></div></section>`
}

// The floor of a room: its floor spaces in order, then a tile that adds another. Floor spaces are the same size as rack locations and wrap onto new rows.
let renderFloor = (roomIndex) => {
	let cells = state.rooms[roomIndex].floorSpaces.map((space, spaceIndex) => renderSpaceCell(roomIndex, floorAreaIndex, spaceIndex)).join(``)

	return `<section class="floor"><h2>Floor</h2><div class="floor-grid">${cells}<button class="space-cell empty add-tile ${makeSearchClass(false)}" onclick="addFloorSpaceToRoom(${roomIndex})" aria-label="Add floor space">+ Add floor space</button></div></section>`
}

// The match count shown on a room or rack button, left out when nothing matches so the buttons that hold matching stock stand out.
let makeMatchCountText = (matchCount) => matchCount > 0 ? ` (${matchCount})` : ``

// Everything on the Overview tab below the search box. It is drawn on its own while typing, so the search box keeps its focus and cursor.
let renderOverviewResults = () => {
	let room = state.rooms[viewState.roomIndex]
	let roomButtons = state.rooms.map((otherRoom, roomIndex) => `<button class="${roomIndex === viewState.roomIndex ? `selected` : ``}" onclick="switchRoom(${roomIndex})">${makeSafeForHtml(otherRoom.name)}${makeMatchCountText(countMatchingSpaces(state, otherRoom.racks.flatMap(otherRack => otherRack.spaces).concat(otherRoom.floorSpaces), viewState.searchQuery))}</button>`).join(``)
	let roomSwitch = state.rooms.length > 1 ? `<div class="room-switch" data-switch-name="room" onscroll="handleSwitchScroll(this)">${roomButtons}</div>` : ``
	let rackButtons = room.racks.map((rack, rackIndex) => `<button class="${rackIndex === viewState.rackIndex ? `selected` : ``}" onclick="switchRack(${rackIndex})">${makeSafeForHtml(rack.name)}${makeMatchCountText(countMatchingSpaces(state, rack.spaces, viewState.searchQuery))}</button>`).join(``)
	let rackSwitch = `<div class="rack-switch" data-switch-name="rack" onscroll="handleSwitchScroll(this)">${rackButtons === `` ? `<button disabled>No racks</button>` : rackButtons}</div>`
	let hint = state.products.length === 0 ? `<p class="message">Add your products on the Products tab, then tap a space to fill it.</p>` : ``
	let racks = room.racks.map((rack, rackIndex) => renderRack(viewState.roomIndex, rackIndex)).join(``)
	let rackList = room.racks.length === 0 ? `<p class="note">This room has no racks. Add one on the Rooms tab, or use the floor below.</p>` : `<div class="rack-list">${racks}</div>`

	let heldRow = `<div class="held-row"><button onclick="openHeldView()">Held (${state.heldSpaces.length})</button></div>`

	return `${hint}${heldRow}${roomSwitch}${rackSwitch}${rackList}${renderFloor(viewState.roomIndex)}`
}

let renderOverviewTab = () => `<input class="search-input" type="search" id="search-input" placeholder="Search product or batch\u2026" autocomplete="off" value="${makeSafeForHtml(viewState.searchQuery)}" oninput="handleSearchInput(this.value)"><div id="overview-results">${renderOverviewResults()}</div>`

// Products with stock come first, then a separate section for products in no space.
// The expiry wording after a batch on the Stock tab, coloured by how close the expiry is, and nothing for a batch that is not close.
let makeExpiryNoteHtml = (expiry) => makeExpiryStatusText(expiry, false) === `` ? `` : ` <span class="expiry-note ${makeExpiryClassName(expiry.status)}">${makeExpiryStatusText(expiry, false)}</span>`

let renderStockTab = () => {
	let summaries = summariseStock(state)
	let stockedHtml = summaries.filter(hasStock).map(entry => {
		let locations = entry.locations.map(location => `<li><strong>${makeSafeForHtml(location.label)}</strong><span${location.batches.length === 0 ? ` class="uncounted"` : ``}>${location.batches.length === 0 ? `not counted` : sortBatchesOldestFirst(location.batches).map(batch => makeSafeForHtml(makeBatchText(batch, location.batches.length > 1)) + makeExpiryNoteHtml(parseBatchExpiry(batch.code))).join(`, `)}</span></li>`).join(``)
		let uncounted = entry.uncountedSpaceCount > 0 ? `<p class="note uncounted">${makeSpaceCountText(entry.uncountedSpaceCount)} ${entry.uncountedSpaceCount === 1 ? `holds` : `hold`} this product with boxes not counted, so the total is a minimum.</p>` : ``

		return `<article class="stock-entry"><h2>${makeSwatchHtml(entry.product)}${makeSafeForHtml(entry.product.name)}</h2><p class="stock-total">${makeBoxCountText(entry.totalBoxes)}</p>${uncounted}<ul>${locations}</ul></article>`
	}).join(``)
	let unstocked = summaries.filter(summary => !hasStock(summary))
	let unstockedHtml = unstocked.length === 0 ? `` : `<h2 class="stock-section">No stock</h2>` + unstocked.map(entry => `<article class="stock-entry"><h2>${makeSwatchHtml(entry.product)}${makeSafeForHtml(entry.product.name)}</h2><p class="note">Not in any space.</p></article>`).join(``)

	return stockedHtml + unstockedHtml === `` ? `<p class="message">No products yet. Add them on the Products tab.</p>` : stockedHtml + unstockedHtml
}

// Everything that moves data in or out, in one sheet opened from the header: copying the stock list, the backup file, and the server sync. The token boxes show the tokens saved on this device as plain text, and the read-only box is unavailable while a read-write token is saved. Both sync buttons are disabled while a request is in flight.
let renderTransferSheet = () => {
	if (!viewState.isTransferOpen) return ``

	let disabledAttribute = viewState.isSyncing ? ` disabled` : ``
	let readDisabledAttribute = loadRelayToken(relayWriteTokenKey) === `` ? `` : ` disabled`
	let tokenAttributes = `type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"`

	return `<div class="sheet-backdrop" onclick="closeTransferSheet()"></div><div class="sheet"><div class="sheet-header"><h2>Share</h2><button onclick="closeTransferSheet()" aria-label="Close">\u2715</button></div>${renderMessage()}<h2 class="section-heading">Stock list</h2><p class="note">Copies the stock list as text, ready to paste somewhere else.</p><div class="add-row"><button id="copy-stock-button" onclick="copyStockText()">${makeSafeForHtml(viewState.copyLabel)}</button></div><h2 class="section-heading">Backup</h2><p class="note">Data lives only in this browser on this device. Export a copy now and then, and keep it somewhere safe.</p><div class="add-row"><button onclick="exportBackup()">Export backup</button><label class="button">Import backup<input type="file" accept="application/json" onchange="importBackup(event)" hidden></label></div><h2 class="section-heading">Server sync</h2><p class="note">Push sends this inventory to your relay server and needs the read-write token. Pull replaces this device's inventory with the server's copy and works with either token. Tokens save as you type. They stay on this device and are never part of a backup or a push.</p><label for="relay-read-token-input">Read-only token</label><div class="add-row"><input id="relay-read-token-input" ${tokenAttributes} value="${makeSafeForHtml(loadRelayToken(relayReadTokenKey))}"${readDisabledAttribute} oninput="handleRelayTokenInput()"></div><label for="relay-write-token-input">Read-write token</label><div class="add-row"><input id="relay-write-token-input" ${tokenAttributes} value="${makeSafeForHtml(loadRelayToken(relayWriteTokenKey))}" oninput="handleRelayTokenInput()"></div><div class="sync-row"><button class="primary" onclick="pushStateToServer()"${disabledAttribute}>${viewState.isSyncing ? `Syncing\u2026` : `Push to server`}</button><label class="check-row"><input type="checkbox"${loadFlag(autoPushKey) ? ` checked` : ``} onchange="toggleAutoPush(this.checked)">Push every change</label></div><div class="sync-row"><button onclick="pullStateFromServer()"${disabledAttribute}>Pull from server</button><label class="check-row"><input type="checkbox"${loadFlag(autoPullKey) ? ` checked` : ``} onchange="toggleAutoPull(this.checked)">Pull when the page loads</label></div><p class="note">Pulling, by hand or on load, still asks before replacing anything that differs. Results show in a banner at the bottom of the page.</p></div>`
}

// Shown over the sheet before an import or a pull replaces the inventory. It lists what would change, offers an export of the current inventory first, and for a pull has a box to stop offering that export.
let renderReplacePrompt = () => {
	if (viewState.replacePrompt === null) return ``

	let isServer = viewState.replacePrompt.source === `server`
	let isSkippingExport = loadFlag(skipSyncExportPromptKey)
	let changeItems = viewState.replacePrompt.changeLines.map(line => `<li>${makeSafeForHtml(line)}</li>`).join(``)
	let exportControl = isServer && isSkippingExport ? `` : `<p class="note">Export the current inventory first if you might want it back.</p><div class="sheet-actions"><button id="export-first-button" onclick="exportBeforeReplace()">Export current inventory</button></div>`
	let skipControl = isServer ? `<label class="check-row"><input type="checkbox"${isSkippingExport ? ` checked` : ``} onchange="toggleSkipSyncExportPrompt(this.checked)">Don't offer the export when syncing</label>` : ``

	return `<div class="sheet-backdrop prompt-backdrop" onclick="closeReplacePrompt()"></div><div class="sheet prompt-modal"><div class="sheet-header"><h2>Replace this inventory?</h2><button onclick="closeReplacePrompt()" aria-label="Close">\u2715</button></div><p class="note">Replacing it with ${isServer ? `the server copy` : `this backup`} would change:</p><ul class="change-list">${changeItems}</ul>${exportControl}${skipControl}<div class="sheet-actions"><button onclick="closeReplacePrompt()">Cancel</button><button class="primary" onclick="replaceStateFromPrompt()">Replace</button></div></div>`
}

let renderProductsTab = () => {
	let rows = sortProducts(state.products).map(product => `<li><button class="product-name" onclick="openProductEdit(${product.id})" aria-label="Edit ${makeSafeForHtml(product.name)}">${makeSwatchHtml(product)}${makeSafeForHtml(product.name)}</button><button class="danger" onclick="removeProductConfirm(${product.id})">Remove</button></li>`).join(``)

	return `${viewState.productEdit === null ? renderMessage() : ``}<form class="add-row" onsubmit="submitProduct();return false"><input id="product-name-input" placeholder="New product name" autocomplete="off"><select id="product-colour-input" aria-label="Colour">${makeColourOptionsHtml(``)}</select><button class="primary">Add</button></form><ul class="item-list product-list">${rows}</ul>`
}

// Each room with its racks (rename, remove, restore unavailable locations) and a form to add a rack, then a form to add a room.
let renderRoomsTab = () => {
	let roomBlocks = state.rooms.map((room, roomIndex) => {
		let rackRows = room.racks.map((rack, rackIndex) => {
			let restoreItems = rack.spaces.map((space, spaceIndex) => space.isUnavailable === true ? `<li><span>Level ${Math.floor(spaceIndex / rack.bayCount) + 1}, bay ${(spaceIndex % rack.bayCount) + 1}</span><button onclick="restoreLocation(${roomIndex},${rackIndex},${spaceIndex})">Restore</button></li>` : ``).join(``)
			let unavailable = restoreItems === `` ? `` : `<div class="unavailable-locations"><span class="note">Unavailable locations</span><ul>${restoreItems}</ul></div>`

			return `<li><span><strong>${makeSafeForHtml(rack.name)}</strong> <span class="note">${rack.bayCount} bays \u00D7 ${rack.levelCount} levels</span></span><button onclick="renameRackPrompt(${roomIndex},${rackIndex})">Rename</button><button class="danger" onclick="removeRackConfirm(${roomIndex},${rackIndex})">Remove</button>${unavailable}</li>`
		}).join(``)
		let rackList = room.racks.length === 0 ? `<p class="note">No racks in this room yet.</p>` : `<ul class="item-list">${rackRows}</ul>`

		return `<section class="room-block"><div class="room-header"><h2>${makeSafeForHtml(room.name)}</h2><button onclick="renameRoomPrompt(${roomIndex})">Rename</button><button class="danger" onclick="removeRoomConfirm(${roomIndex})">Remove</button></div><p class="note">${makeSpaceCountText(room.floorSpaces.length)} on the floor.</p>${rackList}<h3>Add a rack to ${makeSafeForHtml(room.name)}</h3><form class="add-rack-form" onsubmit="submitRack(${roomIndex});return false"><input id="rack-name-input-${roomIndex}" value="${makeSafeForHtml(suggestRackName(room))}" aria-label="Rack name" autocomplete="off"><label>Bays across<input id="rack-bays-input-${roomIndex}" type="number" inputmode="numeric" min="1" max="${maxRackSideCount}" value="${defaultBayCount}"></label><label>Levels high<input id="rack-levels-input-${roomIndex}" type="number" inputmode="numeric" min="1" max="${maxRackSideCount}" value="${defaultLevelCount}"></label><button class="primary">Add rack</button></form></section>`
	}).join(``)

	return `${renderMessage()}${roomBlocks}<h2>Add a room</h2><form class="add-row" onsubmit="submitRoom();return false"><input id="room-name-input" value="${makeSafeForHtml(suggestRoomName(state))}" aria-label="Room name" autocomplete="off"><button class="primary">Add room</button></form><p class="note">A rack's size is set when it is added and cannot be changed later. Levels are numbered from the floor up. Racks and rooms can only be removed when they hold no products. Floor spaces are added and removed on the Overview tab.</p>`
}

let renderSheet = () => {
	let location = viewState.openLocation

	if (location === null) return ``

	let isFloor = isFloorLocation(location)
	let isHeld = isHeldLocation(location)
	let space = getSpace(state, location)
	let now = new Date()
	let entryBlocks = space.entries.map(entry => {
		let isEditing = viewState.editingProductId === entry.productId
		let product = findProduct(state, entry.productId)
		let batchLabel = (batch) => {
			let expiry = parseBatchExpiry(batch.code, now)
			let statusText = makeExpiryStatusText(expiry, true)
			let expiryLine = expiry === null ? `` : `<span class="batch-expiry ${makeExpiryClassName(expiry.status)}">Exp ${makeExpiryDateText(expiry)}${statusText === `` ? `` : ` \u00B7 ${statusText}`}</span>`

			return batch.code === `` ? `<span class="batch-code unbatched">(no batch)</span>` : `<span class="batch-code">${makeSafeForHtml(batch.code)}${expiryLine}</span>`
		}
		let batchRows = entry.batches.map((batch, batchIndex) => isEditing ? `<li class="batch-row">${batchLabel(batch)}<button onclick="nudgeBatch(${entry.productId},${batchIndex},-1)" aria-label="Remove one box">\u2212</button><span class="batch-count">${batch.boxCount}</span><button onclick="nudgeBatch(${entry.productId},${batchIndex},1)" aria-label="Add one box">+</button><button class="danger" onclick="removeBatch(${entry.productId},${batchIndex})" aria-label="Delete batch">\u2715</button></li>` : `<li class="batch-row compact">${batchLabel(batch)}<span class="batch-count">${batch.boxCount}</span></li>`).join(``)
		let uncounted = entry.batches.length === 0 ? `<p class="note">No batches yet, so the box count is unknown.</p>` : ``
		let actions = isEditing ? `<button onclick="finishEntryEdit()">Done</button><button class="danger" onclick="removeEntryConfirm(${entry.productId})">Remove</button>` : `<button onclick="startEntryEdit(${entry.productId})">Edit</button>`
		let addBatchForm = isEditing ? `<form class="add-row" onsubmit="submitBatch(${entry.productId});return false"><input id="batch-code-input-${entry.productId}" placeholder="Batch code (optional)" autocomplete="off"><input id="batch-count-input-${entry.productId}" type="number" inputmode="numeric" min="1" value="1"><button class="primary">Add batch</button></form>` : ``

		return `<section class="entry-block ${isEditing ? `` : `compact`}"><div class="entry-header"><h3>${makeSwatchHtml(product)}${makeSafeForHtml(product.name)}</h3><div class="entry-actions">${actions}</div></div>${uncounted}<ul class="batch-list">${batchRows}</ul>${addBatchForm}</section>`
	}).join(``)
	let availableProducts = state.products.filter(product => findEntry(space, product.id) === null)
	let options = `<option value="">Choose a product\u2026</option>` + sortProducts(availableProducts).map(product => `<option value="${product.id}">${makeSafeForHtml(makeProductHeading(product))}</option>`).join(``)
	let addProductControl = space.isUnavailable === true ? `` : availableProducts.length === 0 ? `<p class="note">${state.products.length === 0 ? `Add products on the Products tab first.` : `Every product is already in this space.`}</p>` : `<label>Add a product to this space<select onchange="addProductToSpaceChosen(this.value)">${options}</select></label>`
	let unfinishedControl = space.entries.length === 0 ? `` : `<label class="check-row"><input type="checkbox"${space.isUnfinished === true ? ` checked` : ``} onchange="toggleSpaceUnfinished(this.checked)">Unfinished pallet</label>`
	let unavailableControl = isFloor || isHeld || space.entries.length > 0 ? `` : `<label class="check-row"><input type="checkbox"${space.isUnavailable === true ? ` checked` : ``} onchange="toggleSpaceUnavailable(this.checked)">Location unavailable (hides this space)</label>${space.isUnavailable === true ? `<p class="note">To bring it back later, open the Rooms tab and choose Restore.</p>` : ``}`
	let emptyButton = space.entries.length === 0 ? `` : `<button class="danger" onclick="clearSpace()">${isHeld ? `Remove this pallet` : `Empty this space`}</button>`
	let holdDropControl = isHeld || space.isUnavailable === true ? `` : space.entries.length > 0 ? `<div class="sheet-actions"><button onclick="holdSpaceHere()">Hold</button></div>` : `<div class="sheet-actions"><button class="primary" onclick="openDropModal()"${state.heldSpaces.length === 0 ? ` disabled` : ``}>Drop (${state.heldSpaces.length})</button></div>`

	return `<div class="sheet-backdrop" onclick="closeSheet()"></div><div class="sheet"><div class="sheet-header"><h2>${makeSafeForHtml(makeSpaceLabel(state, location))}</h2><button onclick="closeSheet()" aria-label="Close">\u2715</button></div>${holdDropControl}${viewState.heldModal === null ? renderMessage() : ``}${entryBlocks}${unfinishedControl}${addProductControl}${unavailableControl}${emptyButton}</div>`
}

// The edit sheet of one product, opened by tapping its name on the Products tab. It works on a draft kept in viewState, so a refused save keeps what was typed.
let renderProductEditSheet = () => {
	if (viewState.productEdit === null) return ``

	return `<div class="sheet-backdrop" onclick="closeProductEdit()"></div><div class="sheet"><div class="sheet-header"><h2>Edit product</h2><button onclick="closeProductEdit()" aria-label="Close">\u2715</button></div>${renderMessage()}<label>Name<input id="product-edit-name-input" value="${makeSafeForHtml(viewState.productEdit.name)}" autocomplete="off" onkeydown="if(event.key===\`Enter\`)submitProductEdit()"></label><label>Colour<select id="product-edit-colour-input">${makeColourOptionsHtml(viewState.productEdit.colour)}</select></label><div class="sheet-actions"><button onclick="closeProductEdit()">Cancel</button><button class="primary" onclick="submitProductEdit()">Save</button></div></div>`
}

// The held pallets drawn as tiles like a rack. When opened from an empty space's sheet (a target location is set) tapping a tile drops that pallet there. Otherwise it is for looking only.
let renderHeldModal = () => {
	if (viewState.heldModal === null) return ``

	let targetLocation = viewState.heldModal.targetLocation
	let isDropMode = targetLocation !== null
	let title = isDropMode ? `Drop into ${makeSpaceLabel(state, targetLocation)}` : `Held (${state.heldSpaces.length})`
	let tiles = state.heldSpaces.map((space, heldIndex) => renderSpaceTile(space, isDropMode ? `dropHeldSpaceHere(${heldIndex})` : `openHeldSpace(${heldIndex})`, `Held pallet ${heldIndex + 1}`)).join(``)
	let actions = state.heldSpaces.length === 0 ? `` : `<div class="sheet-actions"><button id="copy-held-button" onclick="copyHeldStockText()">Copy held stock</button>${isDropMode ? `` : `<button class="danger" onclick="clearHeldConfirm()">Clear all held</button>`}</div>`
	let content = state.heldSpaces.length === 0 ? `<p class="note">Nothing is held. Open an occupied space and tap Hold to move its pallet here.</p>` : `<div class="held-grid">${tiles}</div>${actions}`

	return `<div class="sheet-backdrop held-backdrop" onclick="closeHeldModal()"></div><div class="sheet held-modal"><div class="sheet-header"><h2>${makeSafeForHtml(title)}</h2><button onclick="closeHeldModal()" aria-label="Close">\u2715</button></div>${isDropMode ? `<p class="note">Tap a held pallet to place it here.</p>` : state.heldSpaces.length === 0 ? `` : `<p class="note">Tap a held pallet to edit it.</p>`}${renderMessage()}${content}</div>`
}

// Redraws only the part of the Overview under the search box, so the box itself is never replaced while the person types.
let handleSearchInput = (searchText) => {
	viewState.searchQuery = searchText
	document.getElementById(`overview-results`).innerHTML = renderOverviewResults()
	restoreSwitchScrolls()
	restoreRackScrolls()
	document.querySelectorAll(`.space-cell`).forEach(fitSpaceCell)
}

let render = () => {
	let sheetElement = document.querySelector(`.sheet`)
	let sheetScrollTopPx = sheetElement ? sheetElement.scrollTop : 0

	if (viewState.roomIndex >= state.rooms.length) viewState.roomIndex = 0
	if (viewState.rackIndex >= state.rooms[viewState.roomIndex].racks.length) viewState.rackIndex = 0

	let tabContent = viewState.tab === `overview` ? renderOverviewTab() : viewState.tab === `stock` ? renderStockTab() : viewState.tab === `products` ? renderProductsTab() : renderRoomsTab()
	let saveText = viewState.saveFailed ? `Not saved` : state.savedAtMillis === null ? `` : `Saved ${new Date(state.savedAtMillis).toLocaleTimeString(`en-AU`, {
		hour: `numeric`,
		minute: `2-digit`
	})}`
	let warning = viewState.loadWarning === `` ? `` : `<p class="message">${makeSafeForHtml(viewState.loadWarning)}</p>`
	let tabButtons = [[`overview`, `Overview`], [`stock`, `Stock`], [`products`, `Products`], [`rooms`, `Rooms`]].map(([tabName, tabLabel]) => `<button class="${viewState.tab === tabName ? `selected` : ``}" onclick="switchTab(\`${tabName}\`)">${tabLabel}</button>`).join(``)

	document.getElementById(`app`).innerHTML = `<header class="app-header"><h1>Racking Inventory</h1><div class="header-actions"><span class="save-status ${viewState.saveFailed ? `failed` : ``}">${saveText}</span><button onclick="openTransferSheet()">Share</button></div></header>${warning}<main>${tabContent}</main><nav class="tab-bar">${tabButtons}</nav>${renderSheet()}${renderHeldModal()}${renderProductEditSheet()}${renderTransferSheet()}${renderReplacePrompt()}<div id="banner-holder">${renderBanner()}</div>`

	sheetElement = document.querySelector(`.sheet`)
	if (sheetElement) sheetElement.scrollTop = sheetScrollTopPx

	restoreSwitchScrolls()
	restoreRackScrolls()
	document.querySelectorAll(`.space-cell`).forEach(fitSpaceCell)
}

let switchTab = (tabName) => {
	viewState.tab = tabName
	viewState.message = ``
	render()
}

let switchRoom = (roomIndex) => {
	viewState.roomIndex = roomIndex
	viewState.rackIndex = 0
	viewState.switchScrollPositions.rack = 0
	render()
}

let switchRack = (rackIndex) => {
	viewState.rackIndex = rackIndex
	render()
}

let openSpace = (roomIndex, rackIndex, spaceIndex) => {
	viewState.openLocation = makeLocation(roomIndex, rackIndex, spaceIndex)
	viewState.editingProductId = null
	viewState.message = ``
	render()
}

// Closing the sheet of a floor space that was left empty removes that space, so the floor never keeps unused tiles.
let closeSheet = () => {
	let location = viewState.openLocation
	let wasSpaceRemoved = removeEmptyFloorOrHeldSpace(state, location)

	viewState.openLocation = null
	viewState.editingProductId = null

	if (isHeldLocation(location)) reopenHeldView()
	if (wasSpaceRemoved) return commitChange(``)

	viewState.message = ``
	render()
}

// Removes the open floor space or held pallet once it is empty and closes its sheet, going back to the held list for a held pallet. Called after anything that can empty a space.
let removeOpenEmptySpace = () => {
	let location = viewState.openLocation

	if (!removeEmptyFloorOrHeldSpace(state, location)) return

	viewState.openLocation = null

	if (isHeldLocation(location)) reopenHeldView()
}

let holdSpaceHere = () => {
	let result = holdSpace(state, viewState.openLocation)

	if (result.isOk) {
		removeEmptyFloorOrHeldSpace(state, viewState.openLocation)
		viewState.openLocation = null
	}

	handleResult(result)
}

let openDropModal = () => {
	viewState.heldModal = {
		targetLocation: viewState.openLocation
	}
	viewState.message = ``
	render()
}

let reopenHeldView = () => {
	viewState.heldModal = {
		targetLocation: null
	}
}

let openHeldView = () => {
	reopenHeldView()
	viewState.message = ``
	render()
}

// A held pallet is edited in the same sheet as any space. The held list is closed while it is open, because it would sit on top of the sheet, and comes back when the sheet is closed.
let openHeldSpace = (heldIndex) => {
	viewState.heldModal = null
	openSpace(0, heldAreaIndex, heldIndex)
}

let clearHeldConfirm = () => {
	if (!confirm(`Clear all ${state.heldSpaces.length} held ${state.heldSpaces.length === 1 ? `pallet` : `pallets`} and delete everything on ${state.heldSpaces.length === 1 ? `it` : `them`}? This cannot be undone.`)) return

	handleResult(clearHeldSpaces(state))
}

let closeHeldModal = () => {
	viewState.heldModal = null
	viewState.message = ``
	render()
}

let dropHeldSpaceHere = (heldIndex) => {
	let result = dropHeldSpace(state, viewState.heldModal.targetLocation, heldIndex)

	if (result.isOk) {
		viewState.heldModal = null
		viewState.openLocation = null
	}

	handleResult(result)
}

// Adds a floor space and opens it straight away so it can be filled in.
let addFloorSpaceToRoom = (roomIndex) => {
	let result = addFloorSpace(state, roomIndex)

	handleResult(result)
	openSpace(roomIndex, floorAreaIndex, state.rooms[roomIndex].floorSpaces.length - 1)
}

let addProductToSpaceChosen = (value) => {
	if (value === ``) return

	let result = addProductToSpace(state, viewState.openLocation, Number(value))

	if (result.isOk) viewState.editingProductId = Number(value)

	handleResult(result)
}

// Only one product of the open space is edited at a time, so starting on another product collapses the previous one back to the read-only view.
let startEntryEdit = (productId) => {
	viewState.editingProductId = productId
	render()
}

let finishEntryEdit = () => {
	viewState.editingProductId = null
	render()
}

let toggleSpaceUnfinished = (isChecked) => handleResult(setSpaceUnfinished(state, viewState.openLocation, isChecked))

let toggleSpaceUnavailable = (isChecked) => handleResult(setSpaceUnavailable(state, viewState.openLocation, isChecked))

let restoreLocation = (roomIndex, rackIndex, spaceIndex) => handleResult(setSpaceUnavailable(state, makeLocation(roomIndex, rackIndex, spaceIndex), false))

let submitRoom = () => handleResult(addRoom(state, document.getElementById(`room-name-input`).value))

let renameRoomPrompt = (roomIndex) => {
	let newName = prompt(`New name for this room`, state.rooms[roomIndex].name)

	if (newName !== null) handleResult(renameRoom(state, roomIndex, newName))
}

let removeRoomConfirm = (roomIndex) => {
	if (!confirm(`Remove ${state.rooms[roomIndex].name}?`)) return

	let result = removeRoom(state, roomIndex)

	if (result.isOk) viewState.rackScrollPositions = {}

	handleResult(result)
}

let submitRack = (roomIndex) => handleResult(addRack(state, roomIndex, document.getElementById(`rack-name-input-${roomIndex}`).value, Number(document.getElementById(`rack-levels-input-${roomIndex}`).value), Number(document.getElementById(`rack-bays-input-${roomIndex}`).value)))

let renameRackPrompt = (roomIndex, rackIndex) => {
	let newName = prompt(`New name for this rack`, state.rooms[roomIndex].racks[rackIndex].name)

	if (newName !== null) handleResult(renameRack(state, roomIndex, rackIndex, newName))
}

let removeRackConfirm = (roomIndex, rackIndex) => {
	if (!confirm(`Remove ${state.rooms[roomIndex].racks[rackIndex].name}?`)) return

	let result = removeRack(state, roomIndex, rackIndex)

	if (result.isOk) viewState.rackScrollPositions = {}

	handleResult(result)
}

let removeEntryConfirm = (productId) => {
	let entry = findEntry(getSpace(state, viewState.openLocation), productId)

	if (entry.batches.length > 0 && !confirm(`Remove ${findProduct(state, productId).name} and its batches from this space?`)) return

	removeProductFromSpace(state, viewState.openLocation, productId)
	removeOpenEmptySpace()
	commitChange(``)
}

let clearSpace = () => {
	if (!confirm(isHeldLocation(viewState.openLocation) ? `Remove this held pallet and delete everything on it?` : `Empty this space and delete everything in it?`)) return

	emptySpace(state, viewState.openLocation)
	removeOpenEmptySpace()
	commitChange(``)
}

// The batch code may be left empty for boxes with no batch. Adding unbatched boxes to a product that already has some asks first, because it combines them into the existing count.
let submitBatch = (productId) => {
	let batchCode = document.getElementById(`batch-code-input-${productId}`).value
	let boxCount = Number(document.getElementById(`batch-count-input-${productId}`).value)
	let entry = findEntry(getSpace(state, viewState.openLocation), productId)
	let isCombiningUnbatched = batchCode.trim() === `` && Number.isInteger(boxCount) && boxCount >= 1 && findUnbatchedBatch(entry) !== null

	if (isCombiningUnbatched && !confirm(`This product already has unbatched boxes in this space. Add ${makeBoxCountText(boxCount)} to the existing count?`)) return

	handleResult(addBatch(state, viewState.openLocation, productId, batchCode, boxCount, isCombiningUnbatched))
}

let nudgeBatch = (productId, batchIndex, deltaBoxCount) => {
	adjustBatch(state, viewState.openLocation, productId, batchIndex, deltaBoxCount)
	commitChange(``)
}

let removeBatch = (productId, batchIndex) => {
	deleteBatch(state, viewState.openLocation, productId, batchIndex)
	commitChange(``)
}

let submitProduct = () => handleResult(addProduct(state, document.getElementById(`product-name-input`).value, document.getElementById(`product-colour-input`).value))

let openProductEdit = (productId) => {
	let product = findProduct(state, productId)

	viewState.productEdit = {
		productId: productId,
		name: product.name,
		colour: determineProductColour(product) || ``
	}
	viewState.message = ``
	render()
}

let closeProductEdit = () => {
	viewState.productEdit = null
	viewState.message = ``
	render()
}

// Saves the name and colour together. The sheet stays open with the typed values and the reason when the save is refused.
let submitProductEdit = () => {
	viewState.productEdit.name = document.getElementById(`product-edit-name-input`).value
	viewState.productEdit.colour = document.getElementById(`product-edit-colour-input`).value

	let result = updateProduct(state, viewState.productEdit.productId, viewState.productEdit.name, viewState.productEdit.colour)

	if (result.isOk) viewState.productEdit = null

	handleResult(result)
}

let removeProductConfirm = (productId) => {
	if (confirm(`Remove ${findProduct(state, productId).name}?`)) handleResult(removeProduct(state, productId))
}

let exportBackup = () => {
	let blob = new Blob([JSON.stringify(state, null, 2)], {
		type: `application/json`
	})
	let link = document.createElement(`a`)

	link.href = URL.createObjectURL(blob)
	link.download = `racking-backup-${new Date().toISOString().slice(0, 10)}.json`
	link.click()
}

let importBackup = (event) => {
	let file = event.target.files[0]

	if (!file) return

	let reader = new FileReader()

	reader.onload = () => {
		let importedState = null

		try {
			importedState = upgradeState(JSON.parse(reader.result))
		} catch (error) {
			return showTransferMessage(`That file could not be read as JSON.`)
		}

		let validation = validateImportedState(importedState)

		if (!validation.isOk) return showTransferMessage(validation.message)

		askToReplaceState(importedState, `backup`)
	}
	reader.readAsText(file)
}

let openTransferSheet = () => {
	viewState.isTransferOpen = true
	viewState.message = ``
	render()
}

let closeTransferSheet = () => {
	viewState.isTransferOpen = false
	viewState.message = ``
	render()
}

// For results of transfer actions that leave the inventory unchanged, so the redraw does not go through commitChange and stamp a new saved time. The message shows at the top of the sheet.
let showTransferMessage = (message) => {
	viewState.message = message
	render()
}

// Where an import or a pull ends up once the incoming inventory has passed the checks. Nothing is replaced until the person confirms in the prompt, and an incoming inventory that matches this one only gets a message.
let askToReplaceState = (incomingState, source) => {
	let changes = describeInventoryChanges(state, incomingState)

	if (!changes.hasChanges) return source === `server` ? showBanner(`The server copy matches this inventory, so nothing was changed.`, true) : showTransferMessage(`That backup matches this inventory, so nothing was changed.`)

	viewState.replacePrompt = {
		incomingState: incomingState,
		source: source,
		changeLines: changes.lines
	}
	viewState.message = ``
	render()
}

let closeReplacePrompt = () => {
	viewState.replacePrompt = null
	render()
}

// The button shows the result itself, without a redraw that would reset the prompt.
let exportBeforeReplace = () => {
	let buttonElement = document.getElementById(`export-first-button`)

	exportBackup()

	if (buttonElement) buttonElement.textContent = `Exported`
}

let toggleSkipSyncExportPrompt = (isChecked) => saveFlag(skipSyncExportPromptKey, isChecked)

let replaceStateFromPrompt = () => {
	let prompt = viewState.replacePrompt

	state = prompt.incomingState
	viewState.replacePrompt = null
	viewState.rackScrollPositions = {}
	viewState.openLocation = null
	viewState.heldModal = null

	if (prompt.source === `server`) {
		commitChange(``, false)
		showBanner(`Loaded from server.`, true)
	} else commitChange(`Backup imported.`)
}

// Runs on every edit of a token box, saving what is typed right away (an empty box removes that token). It never redraws, so typing is not interrupted, and it greys out the read-only box while there is a read-write token.
let handleRelayTokenInput = () => {
	let tokenRows = [[relayReadTokenKey, `relay-read-token-input`], [relayWriteTokenKey, `relay-write-token-input`]]

	for (let [tokenKey, inputId] of tokenRows) {
		let token = document.getElementById(inputId).value.trim()

		if (token === ``) {
			clearRelayToken(tokenKey)
			continue
		}

		let result = saveRelayToken(tokenKey, token)

		if (!result.isOk && viewState.message !== result.message) return showTransferMessage(result.message)
	}

	document.getElementById(`relay-read-token-input`).disabled = document.getElementById(`relay-write-token-input`).value.trim() !== ``
}

let endSync = (isAutomatic) => {
	viewState.isSyncing = false

	if (!isAutomatic || viewState.isTransferOpen) render()
}

// Auto-push is paused when the saved data could not be read at load, because the empty inventory shown then would replace the server copy.
let requestAutoPush = () => viewState.loadWarning === `` ? pushStateToServer(true) : showBanner(`Auto-push is paused because the saved data could not be read when the page loaded.`, false)

// Sends the inventory to the server and reports on the banner. An automatic push does not redraw the page, so it never interrupts what the person is doing, and a change made while one is in flight is sent in one more push when it ends.
let pushStateToServer = async (isAutomatic = false) => {
	if (viewState.isSyncing) {
		if (isAutomatic) viewState.isPushQueued = true
		else showBanner(`Another sync is still running.`, false)

		return
	}

	let token = loadRelayToken(relayWriteTokenKey)

	if (token === ``) return showBanner(`Pushing needs the read-write token. Enter it first.`, false)

	viewState.isSyncing = true

	if (!isAutomatic) render()

	let reply = await requestRelay(`POST`, token, JSON.stringify(state))
	let wasAutoPushOn = loadFlag(autoPushKey)
	let isRejected = reply !== null && reply.status === 401

	if (isRejected) {
		clearRelayToken(relayWriteTokenKey)
		saveFlag(autoPushKey, false)
	}

	endSync(isAutomatic)

	let isPushed = reply !== null && reply.isOk
	let shouldPushAgain = viewState.isPushQueued && isPushed

	viewState.isPushQueued = false

	if (reply === null) showBanner(`Could not reach server.`, false)
	else if (isRejected) showBanner(`Server rejected token (401). Enter a valid read-write token.${wasAutoPushOn ? ` Push every change was turned off.` : ``}`, false)
	else showBanner(isPushed ? `Pushed to server.` : `Server error (${reply.status}).`, isPushed)

	if (shouldPushAgain) pushStateToServer(true)
}

// Uses the read-write token when there is one, otherwise the read-only token. The server copy goes through the same upgrade and checks as an imported backup, then the same prompt. A push that was waiting is dropped, because what to keep is decided by the prompt.
let pullStateFromServer = async (isAutomatic = false) => {
	if (viewState.isSyncing) return isAutomatic ? undefined : showBanner(`Another sync is still running.`, false)

	let tokenKey = loadRelayToken(relayWriteTokenKey) === `` ? relayReadTokenKey : relayWriteTokenKey
	let token = loadRelayToken(tokenKey)

	if (token === ``) return showBanner(isAutomatic ? `Pull on load needs a token. Enter one in the Share sheet.` : `Enter a token first.`, false)

	viewState.isSyncing = true

	if (!isAutomatic) render()

	let reply = await requestRelay(`GET`, token, null)

	viewState.isPushQueued = false

	if (reply !== null && reply.status === 401) clearRelayToken(tokenKey)

	endSync(isAutomatic)

	if (reply === null) return showBanner(`Could not reach server.`, false)
	if (reply.status === 401) return showBanner(`Server rejected the ${tokenKey === relayWriteTokenKey ? `read-write` : `read-only`} token (401). Enter a valid token.`, false)
	if (reply.status === 404) return showBanner(`No save state found on server yet.`, false)
	if (!reply.isOk) return showBanner(`Server error (${reply.status}).`, false)

	let pulledState = null

	try {
		pulledState = upgradeState(JSON.parse(reply.text))
	} catch (error) {
		return showBanner(`The server's data could not be read, so nothing was changed.`, false)
	}

	if (!validateImportedState(pulledState).isOk) return showBanner(`The server's data is not a valid inventory, so nothing was changed.`, false)

	askToReplaceState(pulledState, `server`)
}

// Switching push every change on needs the read-write token and a confirmation that spells out the risk. Cancelling puts the box back to off.
let toggleAutoPush = (isChecked) => {
	if (!isChecked) return saveFlag(autoPushKey, false)

	if (loadRelayToken(relayWriteTokenKey) === ``) {
		render()

		return showBanner(`Push every change needs the read-write token. Enter it first.`, false)
	}

	if (!confirm(`Push every change to the server?\n\nEvery change made on this device will be sent to the server straight away and will replace the server copy, with no prompt and no undo. Anything changed on another device that this device has not pulled yet will be overwritten.\n\nOnly turn this on if this device is the master copy.`)) return render()

	saveFlag(autoPushKey, true)
}

let toggleAutoPull = (isChecked) => saveFlag(autoPullKey, isChecked)

let updateCopyButton = () => {
	let buttonElement = document.getElementById(`copy-stock-button`)

	if (buttonElement) buttonElement.textContent = viewState.copyLabel
}

// Shows the result on the button for two seconds, then puts the normal label back.
let flashCopyLabel = (labelText) => {
	viewState.copyLabel = labelText
	updateCopyButton()
	setTimeout(() => {
		viewState.copyLabel = `Copy stock`
		updateCopyButton()
	}, 2000)
}

// The older copy command through a hidden text box, used when the modern clipboard is unavailable (it needs a secure page, such as https).
let copyWithHiddenTextBox = (text) => {
	try {
		let textBox = document.createElement(`textarea`)

		textBox.value = text
		textBox.setAttribute(`readonly`, ``)
		textBox.style.opacity = `0`
		textBox.style.position = `fixed`
		document.body.append(textBox)
		textBox.select()
		textBox.setSelectionRange(0, text.length)

		let didCopy = document.execCommand(`copy`)

		textBox.remove()

		return didCopy
	} catch (error) {
		return false
	}
}

let makeTimestampText = () => new Date().toLocaleString(`en-AU`, {
	year: `numeric`,
	month: `2-digit`,
	day: `2-digit`,
	hour: `numeric`,
	minute: `2-digit`
})

let copyTextToClipboard = (text, showResult) => {
	if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => showResult(true), () => showResult(copyWithHiddenTextBox(text)))
	else showResult(copyWithHiddenTextBox(text))
}

let copyStockText = () => copyTextToClipboard(makeStockText(state, makeTimestampText()), (didCopy) => flashCopyLabel(didCopy ? `Copied` : `Copy failed`))

// The button of the held list shows the result itself and goes back to its normal label, without a redraw that would reset the list.
let copyHeldStockText = () => copyTextToClipboard(makeHeldStockText(state, makeTimestampText()), (didCopy) => {
	let buttonElement = document.getElementById(`copy-held-button`)

	if (buttonElement) buttonElement.textContent = didCopy ? `Copied` : `Copy failed`

	setTimeout(() => {
		let resetElement = document.getElementById(`copy-held-button`)

		if (resetElement) resetElement.textContent = `Copy held stock`
	}, 2000)
})

let loaded = loadState()

state = loaded.state
viewState.loadWarning = loaded.warning
render()

if (loadFlag(autoPullKey)) pullStateFromServer(true)

// Refits the overview cells when the window size or orientation changes, unless a sheet is open and a re-render would interrupt typing.
window.addEventListener(`resize`, () => {
	if (viewState.openLocation === null && viewState.heldModal === null && viewState.productEdit === null && !viewState.isTransferOpen) render()
})
