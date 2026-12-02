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
	// The item's collections and tags while the picker is open: see Zotero.PagePanel.filing
	let filing = null;
	let filingFor = null;
	let filingMessage = { text: '', ok: false };

	let getString = (name, sub) => Zotero.getString('pagePanel_' + name, sub);

	/**
	 * What to draw for a status. Pure, so it can be tested without a page.
	 *
	 * @return {Object} { label, tone, primary, canOpen, canSaveAgain, detail }
	 *     primary is one of 'save', 'open', 'getPDF', 'retryPDF' or null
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
			let state = status.queueStatus == 'fetching' ? 'pdfFetching' : 'pdfQueued';
			return Object.assign(common, {
				label: `${held} · ${getString(state)}`, primary: 'getPDF', busy: true,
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

	function render() {
		let status = panel.status;
		let view = describe(status, waitingFor);
		el.card.hidden = false;
		el.card.classList.toggle('collapsed', !!panel.collapsed);
		el.status.textContent = view.label;
		el.status.className = view.tone || '';
		el.collapse.textContent = panel.collapsed ? '▴' : '▾';
		el.collapse.title = getString(panel.collapsed ? 'expand' : 'collapse');
		el.title.textContent = status.inLibrary ? (status.title || '') : '';
		el.detail.textContent = message || view.detail || '';

		let openIsPrimary = view.primary == 'open';
		el.primary.hidden = !view.primary || openIsPrimary;
		el.primary.disabled = !!view.busy;
		el.primary.dataset.action = view.primary || '';
		el.primary.textContent = {
			save: getString(view.busy ? 'saving' : 'save'),
			getPDF: getString(view.busy ? 'pdfFetching' : 'getPDF'),
			retryPDF: getString('tryAgain'),
		}[view.primary] || '';

		// With the PDF's key the PDF is the main action and the item in the library a link;
		// an older plugin gives no key, and the item is all there is to open
		let canOpenPDF = openIsPrimary && !!status.pdfKey;
		el.openPDF.hidden = !canOpenPDF;
		if (canOpenPDF) el.openPDF.href = 'zotero://open-pdf/library/items/' + status.pdfKey;
		el.open.hidden = !view.canOpen;
		el.open.classList.toggle('primary', openIsPrimary && !canOpenPDF);
		el.open.textContent = getString(canOpenPDF ? 'showInLibrary' : 'openInZotero');
		if (view.canOpen) el.open.href = 'zotero://select/library/items/' + status.itemKey;
		el.settings.hidden = !settingsOpen;
		el.siteHidden.textContent = getString(panel.siteHidden ? 'showOnSite' : 'hideOnSite');
		el.filingToggle.hidden = !(status.inLibrary && status.plugin !== false);
		// The picker belongs to one item; a different one on screen closes it
		if (filing && filingFor != status.itemKey) filing = null;
		el.filing.hidden = !filing;
		el.filingMessage.textContent = filingMessage.text;
		el.filingMessage.className = filingMessage.ok ? 'ok' : '';
		el.autoPDF.checked = !!(panel.settings && panel.settings.autoPDF);
		el.showCard.checked = !panel.settings || panel.settings.showCard !== false;
		el.saveAgain.hidden = !view.canSaveAgain;
		el.publisherProxy.hidden = !(status.doi && panel.hasProxy);
		el.publisher.hidden = !status.doi;
		reportHeight();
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
		if (waitingFor == 'pdf' && (status.hasPDF || status.queueStatus == 'failed')) waitingFor = null;
		render();
	}

	function poll(what) {
		waitingFor = what;
		pollUntil = Date.now() + POLL_TIME;
		clearTimeout(pollTimer);
		let tick = async () => {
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
		poll('save');
		await Zotero.PagePanel.save();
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
			label.append(box, collection.name);
			el.collections.append(label);
		}
		el.tags.textContent = '';
		for (let tag of filing.tags) {
			let chip = document.createElement('span');
			chip.textContent = tag;
			el.tags.append(chip);
		}
		el.addTags.disabled = !filing.canTag;
		el.apply.disabled = !filing.canFile && !filing.canTag;
		if (!filing.canFile && !filingMessage.text) {
			filingMessage = { text: filingError('scope_collections'), ok: false };
		}
	}

	async function toggleFiling() {
		if (filing) {
			filing = null;
			render();
			return;
		}
		filingMessage = { text: '', ok: false };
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

	async function applyFiling() {
		let change = {};
		if (filing.canFile) {
			change.collections = Array.from(el.collections.querySelectorAll('input:checked'), box => box.value);
		}
		let tags = el.addTags.value.split(',').map(tag => tag.trim()).filter(Boolean);
		if (tags.length) change.addTags = tags;
		el.apply.disabled = true;
		let result = await Zotero.PagePanel.filing(filingFor, change);
		if (!result || result.error) {
			filingMessage = { text: filingError((result && result.error) || 'unknown'), ok: false };
		}
		else {
			filing = result;
			el.addTags.value = '';
			filingMessage = { text: getString('applied'), ok: true };
		}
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
			['openPDF', 'open-pdf'], ['gear', 'gear'], ['settings', 'settings'],
			['autoPDF', 'setting-autoPDF'], ['showCard', 'setting-showCard'], ['allSettings', 'all-settings'],
			['siteHidden', 'site-hidden'], ['filingToggle', 'filing-toggle'], ['filing', 'filing'], ['collections', 'collections'],
			['tags', 'tags'], ['addTags', 'add-tags'], ['filingMessage', 'filing-message'], ['apply', 'apply'],
		]) {
			el[name] = document.getElementById(id);
		}
		el.close.title = getString('close');
		el.openPDF.textContent = getString('openPDF');
		el.filingToggle.textContent = getString('filing');
		el.addTags.placeholder = getString('addTags');
		el.apply.textContent = getString('apply');
		el.gear.title = getString('settings');
		el.autoPDF.nextElementSibling.textContent = getString('setting_autoPDF');
		el.showCard.nextElementSibling.textContent = getString('setting_showCard');
		el.allSettings.textContent = getString('allSettings');
		el.saveAgain.textContent = getString('saveAgain');
		el.publisherProxy.textContent = Zotero.getString('goToPublisherWithProxy');
		el.publisher.textContent = Zotero.getString('goToPublisher');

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
		});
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
		});
		el.saveAgain.addEventListener('click', save);
		el.filingToggle.addEventListener('click', toggleFiling);
		el.apply.addEventListener('click', applyFiling);
		el.addTags.addEventListener('keydown', (event) => {
			if (event.key == 'Enter') applyFiling();
		});
		// Ask Zotero directly, which needs no prompt from the browser and leaves no empty tab.
		// The links' own zotero:// addresses are the fallback for an older plugin.
		for (let [link, what, key] of [[el.openPDF, 'pdf', 'pdfKey'], [el.open, 'item', 'itemKey']]) {
			link.addEventListener('click', async (event) => {
				event.preventDefault();
				if (!(await Zotero.PagePanel.openInZotero(what, panel.status[key]))) {
					window.open(link.href, '_blank');
				}
			});
		}
		el.publisherProxy.addEventListener('click', () => Zotero.PagePanel.openPublisher(true));
		el.publisher.addEventListener('click', () => Zotero.PagePanel.openPublisher(false));

		// The save box has closed: the save may have changed the answer
		Zotero.Messaging.addMessageListener('pagePanelFrame.refresh', function () {
			if (!panel) return;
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
