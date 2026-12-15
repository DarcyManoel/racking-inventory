// Returns the saved inventory. Unreadable data is copied to a second key before an empty inventory is returned, so a later save cannot destroy it.
let loadState = () => {
	let loaded = {
		state: makeEmptyState(),
		warning: ``
	}

	try {
		let storedText = localStorage.getItem(storageKey)

		if (storedText === null) return loaded

		let storedState = upgradeState(JSON.parse(storedText))

		if (validateImportedState(storedState).isOk) {
			loaded.state = storedState
			return loaded
		}

		localStorage.setItem(`${storageKey}.unreadable`, storedText)
		loaded.warning = `Saved data could not be read, so the inventory is shown empty. The old data was kept under a second key and has not been deleted.`
	} catch (error) {
		loaded.warning = `Saved data could not be read, so the inventory is shown empty.`
	}

	return loaded
}

let saveState = (state) => {
	try {
		state.savedAtMillis = Date.now()
		localStorage.setItem(storageKey, JSON.stringify(state))

		return makeResult(true, ``)
	} catch (error) {
		return makeResult(false, `Could not save. Storage may be full or blocked (private browsing).`)
	}
}

let loadRelayToken = (tokenKey) => {
	try {
		return localStorage.getItem(tokenKey) || ``
	} catch (error) {
		return ``
	}
}

let saveRelayToken = (tokenKey, token) => {
	try {
		localStorage.setItem(tokenKey, token)

		return makeResult(true, ``)
	} catch (error) {
		return makeResult(false, `Could not save the token. Storage may be full or blocked (private browsing).`)
	}
}

let clearRelayToken = (tokenKey) => {
	try {
		localStorage.removeItem(tokenKey)
	} catch (error) {
		return
	}
}

// A saved on or off choice, such as skipping the export reminder. Anything other than the saved word true counts as off.
let loadFlag = (flagKey) => {
	try {
		return localStorage.getItem(flagKey) === `true`
	} catch (error) {
		return false
	}
}

let saveFlag = (flagKey, isOn) => {
	try {
		if (isOn) localStorage.setItem(flagKey, `true`)
		else localStorage.removeItem(flagKey)
	} catch (error) {
		return
	}
}

// Sends one request to the relay and reads the whole reply inside the time limit. Returns null when the server could not be reached in time, otherwise the status, whether it was a success, and the reply text.
let requestRelay = async (method, token, bodyText) => {
	let abortController = new AbortController()
	let timeoutId = setTimeout(() => abortController.abort(), relayTimeoutMillis)
	let options = {
		method: method,
		headers: {
			[`X-Auth-Token`]: token
		},
		signal: abortController.signal
	}

	if (bodyText !== null) {
		options.body = bodyText
		options.headers[`Content-Type`] = `application/json`
	}

	try {
		let response = await fetch(RELAY_SYNC_URL, options)

		return {
			status: response.status,
			isOk: response.ok,
			text: await response.text()
		}
	} catch (error) {
		return null
	} finally {
		clearTimeout(timeoutId)
	}
}
