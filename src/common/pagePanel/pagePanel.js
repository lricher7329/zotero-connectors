/*
	***** BEGIN LICENSE BLOCK *****

	Copyright © 2026 Lawrence Richer

	This file is part of a modified version of Zotero Connector. It was added
	on 2026-12-02 and is not part of Zotero.

	This program is free software: you can redistribute it and/or modify
	it under the terms of the GNU Affero General Public License as published by
	the Free Software Foundation, either version 3 of the License, or
	(at your option) any later version.

	This program is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
	GNU Affero General Public License for more details.

	You should have received a copy of the GNU Affero General Public License
	along with this program.  If not, see <http://www.gnu.org/licenses/>.

	***** END LICENSE BLOCK *****

/**
 * The card shown on article pages: whether the article is in the library, whether it has its
 * PDF, and what can be done about it. All it knows comes from Zotero.PagePanel in the
 * background.
 */
(function () {
	const POLL_INTERVAL = 4000;
	// After Save or Get PDF, keep asking Zotero for this long
	const POLL_TIME = 3 * 60 * 1000;

	let el = {};
	let panel = null;
	// 'save' or 'pdf' while waiting for Zotero to catch up with a click
	let waitingFor = null;
	let pollUntil = 0;
	let pollTimer = null;
	let message = '';
	let settingsOpen = false;
	// What the proxy last said about its session, asked when the settings are opened:
	// 'checking', or a state from Zotero.ProxyPDF.checkSession
	let proxyState = '';
	// The item's collections and tags while the picker is open: see Zotero.PagePanel.filing
	let filing = null;
	let filingFor = null;
	let filingMessage = { text: '', ok: false };
	// Changes to the item are sent one at a time, in the order they were made
	let filingQueue = Promise.resolve();
	// What the library offers for the text being typed in the tag box
	let suggestions = [];
	let suggestionIndex = -1;
	let suggestTimer = null;
	let suggestCount = 0;
	// A save the card is showing in place of Zotero's save box: see progressWindow_inject.js
	let saving = false;
	let savingTimer = null;
	let saveRows = new Map();
	// Open the collection picker once a newly saved article turns up in the library
	let fileAfterSave = false;
	// PDF key -> the picture of its first page, or null while it is drawn or when it can't be
	let thumbnails = new Map();
	const SUGGEST_DELAY = 150;
	// A save that says nothing for this long is taken to be over
	const SAVE_QUIET_TIME = 90 * 1000;

	let getString = (name, sub) => Zotero.getString('pagePanel_' + name, sub);

	/**
	 * What to draw for a status. Pure, so it can be tested without a page.
	 *
	 * @return {Object} { label, tone, primary, primaryLabel, canOpen, canSaveAgain, detail }
	 *     primary is one of 'save', 'open', 'getPDF', 'retryPDF', 'signIn' or null
	 */
	function describe(status, waiting) {
		if (status.online === false) {
			return { label: getString('zoteroOffline'), tone: '', primary: null };
		}
		// Zotero is running without the plugin: saving still works, the library state is unknown
		if (status.plugin === false) {
			return { label: '', tone: '', primary: 'save' };
		}
		if (!status.inLibrary) {
			return {
				label: getString(waiting == 'save' ? 'saving' : 'notInLibrary'),
				tone: '',
				primary: 'save',
				busy: waiting == 'save',
			};
		}
		let held = getString('inLibrary');
		if (status.hasPDF) {
			return {
				label: `${held} · ${getString('pdf')} ✓`,
				tone: 'held', primary: 'open', canOpen: true, canSaveAgain: true,
			};
		}
		let common = { tone: 'partial', canOpen: true, canSaveAgain: true };
		if (status.queueStatus == 'queued' || status.queueStatus == 'fetching' || waiting == 'pdf') {
			// "Getting PDF" only while a download is under way, or just after the click.
			// A PDF that is waiting its turn says so, with its place and any reason the
			// queue is standing still.
			let fetching = status.queueStatus == 'fetching' || status.queueStatus != 'queued';
			if (!fetching && status.queueHold && status.queueHold.reason == 'signIn') {
				// The one thing that gets this PDF moving is the reader's to do, so it is the
				// button
				return Object.assign(common, {
					label: `${held} · ${getString('pdfQueued')}`,
					primary: 'signIn',
					primaryLabel: Zotero.getString('proxySignIn_action'),
					detail: `${describePlace(status)}. ${describeHold(status.queueHold)}`,
				});
			}
			return Object.assign(common, {
				label: `${held} · ${getString(fetching ? 'pdfFetching' : 'pdfQueued')}`,
				primary: 'getPDF',
				busy: true,
				primaryLabel: fetching ? getString('pdfFetching') : describePlace(status),
				detail: fetching ? '' : describeHold(status.queueHold),
			});
		}
		if (status.queueStatus == 'failed') {
			return Object.assign(common, {
				label: `${held} · ${getString('pdfFailed')}`,
				primary: 'retryPDF',
				detail: status.lastError || '',
			});
		}
		return Object.assign(common, {
			label: `${held} · ${getString('noPDF')}`, primary: 'getPDF',
		});
	}

	/**
	 * A queued PDF's place in the queue, for the button
	 */
	function describePlace(status) {
		let position = status.queuePosition;
		let waiting = status.queueWaiting;
		// An older plugin gives no place
		if (!position || !waiting) return getString('queued');
		if (position == 1) return getString('queuedNext');
		return getString('queuedPlace', [position, waiting]);
	}

	/**
	 * Why the queue is standing still, in a sentence, or '' if it isn't
	 */
	function describeHold(hold) {
		if (!hold) return '';
		let time = hold.until
			? new Date(hold.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
			: '';
		if (hold.reason == 'dailyLimit') return getString('hold_dailyLimit', [hold.max, time]);
		if (hold.reason == 'signIn') return getString('hold_signIn');
		if (hold.reason == 'paused') return getString('hold_paused', [time]);
		if (hold.reason == 'off') return getString('hold_off');
		if (hold.reason == 'docs') return getString('hold_docs');
		return '';
	}

	function render() {
		let status = panel.status;
		let view = describe(status, waitingFor);
		el.card.hidden = false;
		el.card.classList.toggle('collapsed', !!panel.collapsed);
		el.status.textContent = saving ? getString('saving') : view.label;
		el.status.className = saving ? '' : (view.tone || '');
		el.collapse.textContent = panel.collapsed ? '▴' : '▾';
		el.collapse.title = getString(panel.collapsed ? 'expand' : 'collapse');
		el.title.textContent = status.inLibrary ? (status.title || '') : '';
		el.detail.textContent = message || view.detail || '';

		let openIsPrimary = view.primary == 'open';
		el.primary.hidden = !view.primary || openIsPrimary;
		el.primary.disabled = !!view.busy || saving;
		renderProgress();
		el.primary.dataset.action = view.primary || '';
		el.primary.textContent = {
			save: getString(view.busy || saving ? 'saving' : 'save'),
			getPDF: view.primaryLabel || getString(view.busy ? 'pdfFetching' : 'getPDF'),
			retryPDF: getString('tryAgain'),
			signIn: view.primaryLabel,
		}[view.primary] || '';
		// Queued PDFs are waiting for a library-proxy sign-in: said on every article's card,
		// unless this card's own button already says it
		el.signInNotice.hidden = !panel.signInNeeded || view.primary == 'signIn';

		// With the PDF's key the PDF is the main action and the item in the library a link;
		// an older plugin gives no key, and the item is all there is to open
		let canOpenPDF = openIsPrimary && !!status.pdfKey;
		el.openPDF.hidden = !canOpenPDF;
		if (canOpenPDF) el.openPDF.href = 'zotero://open-pdf/library/items/' + status.pdfKey;
		let picture = canOpenPDF && panel.thumbnail !== false && thumbnail(status.pdfKey);
		el.thumbnail.hidden = !picture;
		if (picture) {
			el.thumbnail.href = el.openPDF.href;
			el.thumbnail.title = getString('openPDF');
			if (el.thumbnail.firstElementChild.src != picture) el.thumbnail.firstElementChild.src = picture;
		}
		el.open.hidden = !view.canOpen;
		el.open.classList.toggle('primary', openIsPrimary && !canOpenPDF);
		el.open.textContent = getString(canOpenPDF ? 'showInLibrary' : 'openInZotero');
		if (view.canOpen) el.open.href = 'zotero://select/library/items/' + status.itemKey;
		el.settings.hidden = !settingsOpen;
		el.proxyRow.hidden = !panel.hasProxy;
		el.proxyState.textContent = proxyState ? Zotero.getString('proxySignIn_state_' + proxyState) : '';
		el.proxyState.className = proxyState || '';
		el.siteHidden.textContent = getString(panel.siteHidden ? 'showOnSite' : 'hideOnSite');
		el.filingToggle.hidden = !(status.inLibrary && status.plugin !== false);
		// The picker belongs to one item; a different one on screen closes it
		if (filing && filingFor != status.itemKey) filing = null;
		el.filing.hidden = !filing;
		el.filingMessage.textContent = filingMessage.text;
		el.filingMessage.className = filingMessage.ok ? 'ok' : '';
		el.autoPDF.checked = !!(panel.settings && panel.settings.autoPDF);
		el.showCard.checked = !panel.settings || panel.settings.showCard !== false;
		el.saveAgain.hidden = !view.canSaveAgain || saving;
		el.publisherProxy.hidden = !(status.doi && panel.hasProxy);
		el.publisher.hidden = !status.doi;
		reportHeight();
	}

	/**
	 * The picture of a PDF's first page if there is one yet. The first call for a PDF starts
	 * getting it: from this browser session's store, or drawn from the file in Zotero.
	 */
	function thumbnail(pdfKey) {
		if (!thumbnails.has(pdfKey)) {
			thumbnails.set(pdfKey, null);
			loadThumbnail(pdfKey).then((picture) => {
				if (!picture) return;
				thumbnails.set(pdfKey, picture);
				if (panel && panel.status.pdfKey == pdfKey) render();
			}).catch(() => {});
		}
		return thumbnails.get(pdfKey);
	}

	async function loadThumbnail(pdfKey) {
		let picture = await Zotero.PagePanel.getThumbnail(pdfKey);
		if (picture) return picture;
		let file = await Zotero.PagePanel.getPDFFile(pdfKey);
		if (!file) return null;
		picture = await Zotero.PagePanelThumbnail.render(file);
		Zotero.PagePanel.setThumbnail(pdfKey, picture);
		return picture;
	}

	function reportHeight() {
		// The frame has to fit the card and its shadow
		Zotero.PagePanel.resize(Math.ceil(el.card.getBoundingClientRect().height) + 10);
	}

	async function refresh(fresh) {
		let next = await Zotero.PagePanel.getPanel({ fresh: !!fresh });
		if (!next || !next.show) return;
		// The collapsed state on screen wins over the saved one once the card is up
		if (panel) next.collapsed = panel.collapsed;
		panel = next;
		let status = panel.status;
		if (waitingFor == 'save' && status.inLibrary) waitingFor = null;
		if (fileAfterSave && !saving && status.inLibrary) {
			fileAfterSave = false;
			if (!filing) {
				await openFiling();
				return;
			}
		}
		if (waitingFor == 'pdf' && (status.hasPDF || status.queueStatus == 'failed')) waitingFor = null;
		render();
	}

	function poll(what) {
		waitingFor = what;
		pollUntil = Date.now() + POLL_TIME;
		clearTimeout(pollTimer);
		let tick = async () => {
			pollTimer = null;
			await refresh(true).catch(() => {});
			let queued = panel.status.queueStatus == 'queued' || panel.status.queueStatus == 'fetching';
			if ((waitingFor || queued) && Date.now() < pollUntil) {
				pollTimer = setTimeout(tick, POLL_INTERVAL);
			}
			else {
				waitingFor = null;
				render();
			}
		};
		pollTimer = setTimeout(tick, POLL_INTERVAL);
		render();
	}

	async function save() {
		message = '';
		// Filing is offered after a first save; another copy of a held paper is just saved
		fileAfterSave = !panel.status.inLibrary;
		poll('save');
		await Zotero.PagePanel.save();
	}

	function renderProgress() {
		el.progress.textContent = '';
		if (!saving) return;
		for (let row of saveRows.values()) {
			let line = document.createElement('div');
			if (row.parentItem) line.className = 'child';
			let name = document.createElement('span');
			name.className = 'name';
			name.textContent = row.title || '';
			name.title = row.title || '';
			let state = document.createElement('span');
			if (row.progress === false) {
				state.textContent = '✗';
				state.className = 'failed';
			}
			else if (row.progress >= 100) {
				state.textContent = '✓';
			}
			else {
				state.textContent = '…';
			}
			line.append(name, state);
			el.progress.append(line);
		}
	}

	function setSaving(on) {
		saving = on;
		clearTimeout(savingTimer);
		if (on) {
			savingTimer = setTimeout(() => {
				setSaving(false);
				render();
			}, SAVE_QUIET_TIME);
		}
		else {
			saveRows.clear();
		}
	}

	// The save is shown here, not in Zotero's save box
	function saveStarted() {
		if (!panel) return;
		if (!saving) {
			saveRows.clear();
			fileAfterSave = !panel.status.inLibrary;
		}
		message = '';
		setSaving(true);
		panel.collapsed = false;
		settingsOpen = false;
		render();
	}

	function saveProgress(row) {
		if (!panel || !row) return;
		if (!saving) saveStarted();
		setSaving(true);
		saveRows.set(row.id, row);
		render();
	}

	/**
	 * @param {Boolean} saved - false when the save stopped or went to the save box
	 */
	function saveEnded(saved) {
		if (!panel) return;
		setSaving(false);
		if (saved) {
			poll('save');
			// Usually there already; the poll covers a slow write
			refresh(true).catch(() => {});
		}
		else {
			fileAfterSave = false;
			waitingFor = null;
			render();
		}
	}

	/**
	 * Open the library proxy's sign-in page, and keep asking until the queue moves again
	 */
	async function signIn() {
		message = '';
		await Zotero.ProxyPDF.openSignIn();
		watchSignIn();
	}

	function watchSignIn() {
		// A queued PDF is already being asked after
		if (waitingFor || pollTimer) return;
		let until = Date.now() + POLL_TIME;
		let tick = async () => {
			pollTimer = null;
			await refresh(false).catch(() => {});
			if (!panel.signInNeeded) {
				// Signed in: this article's PDF, if it is waiting, is now on its way
				if (panel.status.queueStatus == 'queued') poll('pdf');
			}
			else if (Date.now() < until) {
				pollTimer = setTimeout(tick, POLL_INTERVAL);
			}
		};
		pollTimer = setTimeout(tick, POLL_INTERVAL);
	}

	/**
	 * Ask the proxy whether it has a session, for the line in the card's settings. Only when
	 * the settings are opened: viewing a page sends nothing to the proxy.
	 */
	async function checkProxy() {
		if (!panel.hasProxy) return;
		proxyState = 'checking';
		render();
		let answer = await Zotero.ProxyPDF.getSignInStatus().catch(() => null);
		proxyState = (answer && answer.state) || 'unknown';
		// A session found live ends the queue's wait
		await refresh(false).catch(() => render());
	}

	async function getPDF() {
		message = '';
		let result = await Zotero.PagePanel.requestPDF(panel.status.itemKey);
		if (['queued', 'requeued', 'already_queued'].includes(result && result.outcome)) {
			poll('pdf');
			return;
		}
		let reason = (result && result.reason) || 'unknown';
		message = ['no_doi', 'import_scope_disabled'].includes(reason)
			? getString('reason_' + reason)
			: getString('reason_other', reason);
		await refresh(true);
	}

	function filingError(error) {
		let known = ['scope_collections', 'scope_tags', 'not_available'];
		return known.includes(error) ? getString('filing_' + error) : getString('filing_failed', error);
	}

	function renderFiling() {
		// Redrawn after every change: keep the list where the reader had scrolled it
		let scrolled = el.collections.scrollTop;
		el.collections.textContent = '';
		if (!filing.collections.length) el.collections.textContent = getString('noCollections');
		for (let collection of filing.collections) {
			let label = document.createElement('label');
			label.style.paddingLeft = (collection.level * 14) + 'px';
			label.title = collection.name;
			let box = document.createElement('input');
			box.type = 'checkbox';
			box.value = collection.key;
			box.checked = collection.member;
			box.disabled = !filing.canFile;
			// A tick takes effect at once
			box.addEventListener('change', () => applyFiling({
				collections: Array.from(el.collections.querySelectorAll('input:checked'), other => other.value),
			}));
			label.append(box, collection.name);
			el.collections.append(label);
		}
		el.collections.scrollTop = scrolled;
		el.tags.textContent = '';
		for (let tag of filing.tags) {
			let chip = document.createElement('span');
			chip.textContent = tag;
			if (filing.canTag) {
				let remove = document.createElement('button');
				remove.type = 'button';
				remove.textContent = '×';
				remove.title = getString('removeTag', tag);
				remove.addEventListener('click', () => applyFiling({ removeTags: [tag] }));
				chip.append(remove);
			}
			el.tags.append(chip);
		}
		renderSuggestions();
		el.addTags.disabled = !filing.canTag;
		if (!filing.canFile && !filingMessage.text) {
			filingMessage = { text: filingError('scope_collections'), ok: false };
		}
	}

	/**
	 * Send one change to Zotero and draw what the item looks like afterwards
	 *
	 * @param {Object} change - { collections }, { addTags } or { removeTags }
	 */
	function applyFiling(change) {
		filingQueue = filingQueue.then(async () => {
			if (!filing) return;
			let result = await Zotero.PagePanel.filing(filingFor, change);
			if (!filing) return;
			if (!result || result.error) {
				filingMessage = { text: filingError((result && result.error) || 'unknown'), ok: false };
			}
			else {
				filing = result;
				filingMessage = { text: getString('applied'), ok: true };
			}
			// On a refusal this puts the ticks back as Zotero has them
			renderFiling();
			render();
		}).catch(() => {});
		return filingQueue;
	}

	function renderSuggestions() {
		el.suggestions.textContent = '';
		el.suggestions.hidden = !suggestions.length;
		el.addTags.setAttribute('aria-expanded', String(!!suggestions.length));
		suggestions.forEach((tag, index) => {
			let option = document.createElement('button');
			option.type = 'button';
			option.setAttribute('role', 'option');
			option.textContent = tag;
			option.title = tag;
			option.classList.toggle('active', index == suggestionIndex);
			// mousedown, so the tag box keeps the focus
			option.addEventListener('mousedown', (event) => {
				event.preventDefault();
				addTag(tag);
			});
			el.suggestions.append(option);
		});
	}

	function clearSuggestions() {
		clearTimeout(suggestTimer);
		suggestCount++;
		suggestions = [];
		suggestionIndex = -1;
	}

	function hasTag(list, tag) {
		return list.some(other => other.toLowerCase() == tag.toLowerCase());
	}

	// A tag picked or typed goes on the item at once
	function addTag(tag) {
		tag = (tag || '').trim();
		el.addTags.value = '';
		clearSuggestions();
		renderSuggestions();
		reportHeight();
		if (tag && filing && !hasTag(filing.tags, tag)) applyFiling({ addTags: [tag] });
	}

	// Look the typed text up among the library's tags, a moment after the typing stops
	function suggestTags() {
		// A comma ends a tag, as it did when the box took a list
		let parts = el.addTags.value.split(',');
		if (parts.length > 1) {
			let rest = parts.pop();
			parts.forEach(part => part.trim() && addTag(part));
			el.addTags.value = rest.replace(/^\s+/, '');
		}
		let text = el.addTags.value.trim();
		clearSuggestions();
		if (!text) {
			renderSuggestions();
			reportHeight();
			return;
		}
		let count = suggestCount;
		suggestTimer = setTimeout(async () => {
			let found = await Zotero.PagePanel.tagSearch(text).catch(() => []);
			// The text has moved on, or the picker has closed
			if (count != suggestCount || !filing) return;
			suggestions = (found || []).filter(tag => !hasTag(filing.tags, tag));
			suggestionIndex = -1;
			renderSuggestions();
			reportHeight();
		}, SUGGEST_DELAY);
	}

	function tagKey(event) {
		if (event.key == 'ArrowDown' || event.key == 'ArrowUp') {
			if (!suggestions.length) return;
			event.preventDefault();
			let step = event.key == 'ArrowDown' ? 1 : -1;
			// One step past either end is the typed text itself
			suggestionIndex = ((suggestionIndex + 1 + step + suggestions.length + 1) % (suggestions.length + 1)) - 1;
			renderSuggestions();
		}
		else if (event.key == 'Enter') {
			event.preventDefault();
			if (suggestionIndex >= 0) addTag(suggestions[suggestionIndex]);
			else addTag(el.addTags.value);
		}
		else if (event.key == 'Escape' && suggestions.length) {
			clearSuggestions();
			renderSuggestions();
			reportHeight();
		}
	}

	async function toggleFiling() {
		if (filing) {
			filing = null;
			render();
			return;
		}
		await openFiling();
	}

	async function openFiling() {
		filingMessage = { text: '', ok: false };
		clearSuggestions();
		let result = await Zotero.PagePanel.filing(panel.status.itemKey);
		if (!result || result.error) {
			message = filingError((result && result.error) || 'unknown');
			render();
			return;
		}
		filing = result;
		filingFor = panel.status.itemKey;
		panel.collapsed = false;
		settingsOpen = false;
		renderFiling();
		render();
	}

	function setCollapsed(collapsed) {
		panel.collapsed = collapsed;
		Zotero.PagePanel.setCollapsed(collapsed);
		render();
	}

	window.onload = async function () {
		Zotero.Messaging.init();
		await Zotero.i18n.init();
		for (let [name, id] of [
			['card', 'card'], ['status', 'status'], ['collapse', 'collapse'], ['close', 'close'],
			['title', 'title'], ['detail', 'detail'], ['primary', 'primary'], ['open', 'open'],
			['saveAgain', 'save-again'], ['publisherProxy', 'publisher-proxy'], ['publisher', 'publisher'],
			['openPDF', 'open-pdf'], ['thumbnail', 'thumbnail'], ['gear', 'gear'], ['settings', 'settings'],
			['autoPDF', 'setting-autoPDF'], ['showCard', 'setting-showCard'], ['allSettings', 'all-settings'],
			['siteHidden', 'site-hidden'], ['filingToggle', 'filing-toggle'], ['filing', 'filing'], ['collections', 'collections'],
			['tags', 'tags'], ['addTags', 'add-tags'],
			['suggestions', 'tag-suggestions'], ['progress', 'progress'], ['filingMessage', 'filing-message'],
			['signInNotice', 'sign-in-notice'], ['signInNoticeText', 'sign-in-notice-text'],
			['signInNow', 'sign-in-now'], ['proxyRow', 'proxy-row'], ['proxyState', 'proxy-state'],
			['proxySignIn', 'proxy-sign-in'],
		]) {
			el[name] = document.getElementById(id);
		}
		el.close.title = getString('close');
		el.openPDF.textContent = getString('openPDF');
		el.filingToggle.textContent = getString('filing');
		el.addTags.placeholder = getString('addTags');
		el.gear.title = getString('settings');
		el.autoPDF.nextElementSibling.textContent = getString('setting_autoPDF');
		el.showCard.nextElementSibling.textContent = getString('setting_showCard');
		el.allSettings.textContent = getString('allSettings');
		el.saveAgain.textContent = getString('saveAgain');
		el.publisherProxy.textContent = Zotero.getString('goToPublisherWithProxy');
		el.publisher.textContent = Zotero.getString('goToPublisher');
		el.signInNoticeText.textContent = Zotero.getString('proxySignIn_queueWaiting');
		// The words beside each of these already name the proxy
		el.signInNow.textContent = Zotero.getString('proxySignIn_signIn');
		el.proxySignIn.textContent = Zotero.getString('proxySignIn_signIn');

		el.collapse.addEventListener('click', () => setCollapsed(!panel.collapsed));
		el.status.addEventListener('click', () => panel.collapsed && setCollapsed(false));
		el.close.addEventListener('click', () => Zotero.PagePanel.close());
		el.siteHidden.addEventListener('click', () => {
			panel.siteHidden = !panel.siteHidden;
			Zotero.PagePanel.setSiteHidden(panel.siteHidden);
			render();
		});
		el.gear.addEventListener('click', () => {
			settingsOpen = !settingsOpen;
			if (settingsOpen) filing = null;
			panel.collapsed = false;
			render();
			if (settingsOpen) checkProxy();
		});
		el.signInNow.addEventListener('click', signIn);
		el.proxySignIn.addEventListener('click', signIn);
		for (let name of ['autoPDF', 'showCard']) {
			el[name].addEventListener('change', () => {
				panel.settings = Object.assign({}, panel.settings, { [name]: el[name].checked });
				Zotero.PagePanel.setSetting(name, el[name].checked);
			});
		}
		el.allSettings.addEventListener('click', () => Zotero.Connector_Browser.openPreferences('general'));
		el.primary.addEventListener('click', () => {
			let action = el.primary.dataset.action;
			if (action == 'save') save();
			else if (action == 'getPDF' || action == 'retryPDF') getPDF();
			else if (action == 'signIn') signIn();
		});
		el.saveAgain.addEventListener('click', save);
		el.filingToggle.addEventListener('click', toggleFiling);
		el.addTags.addEventListener('keydown', tagKey);
		el.addTags.addEventListener('input', suggestTags);
		// Ask Zotero directly, which needs no prompt from the browser and leaves no empty tab.
		// The links' own zotero:// addresses are the fallback for an older plugin.
		for (let [link, what, key] of [
			[el.openPDF, 'pdf', 'pdfKey'], [el.thumbnail, 'pdf', 'pdfKey'], [el.open, 'item', 'itemKey'],
		]) {
			link.addEventListener('click', async (event) => {
				event.preventDefault();
				if (!(await Zotero.PagePanel.openInZotero(what, panel.status[key]))) {
					window.open(link.href, '_blank');
				}
			});
		}
		el.publisherProxy.addEventListener('click', () => Zotero.PagePanel.openPublisher(true));
		el.publisher.addEventListener('click', () => Zotero.PagePanel.openPublisher(false));

		// A click on the page outside the card
		Zotero.Messaging.addMessageListener('pagePanelFrame.collapse', function () {
			// Not saved as the preference: the next page opens as the collapse button left it
			if (!panel || panel.collapsed) return;
			panel.collapsed = true;
			render();
		});
		Zotero.Messaging.addMessageListener('pagePanelFrame.saveStarted', () => saveStarted());
		Zotero.Messaging.addMessageListener('pagePanelFrame.saveProgress', args => saveProgress(args && args[0]));
		Zotero.Messaging.addMessageListener('pagePanelFrame.saveEnded', args => saveEnded(!!(args && args[0])));
		// The save box has closed: the save may have changed the answer
		Zotero.Messaging.addMessageListener('pagePanelFrame.refresh', function () {
			if (!panel) return;
			setSaving(false);
			// Zotero may still be writing the item, so ask now and once more shortly after
			refresh(true).catch(() => {});
			setTimeout(() => refresh(true).catch(() => {}), 3000);
		});
		// A click on the toolbar button for an article already in the library
		Zotero.Messaging.addMessageListener('pagePanelFrame.show', async function () {
			if (!panel) return;
			panel.collapsed = false;
			await refresh(true).catch(() => render());
		});

		await refresh(false);
		// Pick up a fetch that was already under way
		if (panel && (panel.status.queueStatus == 'queued' || panel.status.queueStatus == 'fetching')) {
			poll('pdf');
		}

		// To enable testing with mocha
		Zotero.PagePanelFrame = { describe };
		Zotero.isInject = true;
		Zotero.initDeferred.resolve();
	};
})();
