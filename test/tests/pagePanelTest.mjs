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
*/

import { readFileSync } from 'fs';
import { Tab, background, getExtensionURL, delay } from '../support/utils.mjs';

const TAB = { id: 7, url: 'https://www.nejm.org/doi/full/10.1056/NEJMoa0900854' };

/**
 * Runs Zotero.PagePanel calls in the background page with the page, Zotero and the browser
 * button stubbed.
 *
 * @param {Object} s
 * @param {Object} [s.page] - What the page's meta tags give: { doi, pmid }
 * @param {Object} [s.answer] - What libraryStatus answers
 * @param {Number} [s.failStatus] - Make connector calls fail with this HTTP status (0: offline)
 * @param {Boolean} [s.offline]
 * @param {Object} [s.prefs]
 * @param {String} [s.loginURL] - The library proxy's login link, if one is set
 * @param {Boolean} [s.hasCard] - Whether the page says it has a card (default true)
 * @param {String} [s.title] - The toolbar button's title before the calls
 * @param {Object[]} [s.activeTabs] - The tabs in front, in place of the browser's own
 * @param {Array} s.steps - [method, ...args] calls on Zotero.PagePanel, in order
 */
async function run(s) {
	return background(async function (s) {
		let panel = Zotero.PagePanel;
		panel._cache.clear();
		let prefs = Object.assign({
			'panel.enabled': true, 'panel.steadyIcon': true, 'panel.collapsed': false,
			'panel.hiddenHosts': [], 'proxyPDF.enabled': true,
		}, s.prefs || {});
		let calls = [];
		let button = {};
		// Each badge as it was set: for one tab, or for every tab without its own
		let badges = [];
		let stubs = [
			sinon.stub(Zotero.Prefs, 'get').callsFake(name => prefs[name]),
			sinon.stub(Zotero.Prefs, 'set').callsFake((name, value) => { prefs[name] = value; }),
			sinon.stub(Zotero.ProxyPDF, '_getLoginURL').returns(s.loginURL || ''),
			sinon.stub(Zotero.Messaging, 'sendMessage').callsFake(async (name, args) => {
				calls.push([name, args]);
				return s.hasCard !== false;
			}),
			sinon.stub(Zotero.Messaging, 'sendToZoteroFrames').callsFake(async (name) => {
				calls.push([name]);
			}),
			sinon.stub(panel, '_readPage').callsFake(async () => s.page || null),
			sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(!s.offline),
			sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (method, data) => {
				calls.push([method, data]);
				if (s.failStatus !== undefined) {
					throw new Zotero.Connector.CommunicationError('failed', s.failStatus);
				}
				if (method == 'tagSearch') return { tags: ['migraine', 'Migraine with aura'] };
				return method == 'libraryStatus' ? s.answer : { outcome: 'queued', reason: null };
			}),
			sinon.stub(Zotero.PDFQueueWorker, 'tick').callsFake(async () => calls.push(['tick'])),
			sinon.stub(browser.action, 'setIcon').callsFake(async o => { button.icon = o.path[32]; }),
			sinon.stub(browser.action, 'setBadgeText').callsFake(async (o) => {
				button.text = o.text;
				badges.push([o.tabId === undefined ? 'all' : o.tabId, o.text]);
			}),
			sinon.stub(browser.action, 'setBadgeBackgroundColor').callsFake(async o => { button.color = o.color; }),
			sinon.stub(browser.action, 'getTitle').resolves(s.title || 'Save to Zotero'),
			sinon.stub(browser.action, 'setTitle').callsFake(async o => { button.title = o.title; }),
		];
		if (s.activeTabs) stubs.push(sinon.stub(browser.tabs, 'query').resolves(s.activeTabs));
		try {
			let results = [];
			for (let [method, ...args] of s.steps) {
				results.push(await panel[method](...args));
			}
			return { results, calls, button, badges, prefs };
		}
		finally {
			stubs.forEach(stub => stub.restore());
			panel._cache.clear();
		}
	}, s);
}

const HELD = {
	inLibrary: true, itemKey: 'ABCD1234', title: 'Paper', hasPDF: true, pdfKey: 'PDFKEY01',
	queueStatus: null, lastError: null,
};

describe('PagePanel', function () {
	describe('identifiers', function () {
		const identify = (page, url) => background(
			(page, url) => Zotero.PagePanel._getIdentifiers(page, url), page, url
		);

		it('takes the DOI and PMID from the citation tags', async function () {
			assert.deepEqual(
				await identify({ doi: 'doi:10.2337/diacare.8.5.491', pmid: ' 4053936 ' }, 'https://example.org/a'),
				{ doi: '10.2337/diacare.8.5.491', pmid: '4053936' }
			);
		});

		it('falls back to a DOI in the address', async function () {
			for (let url of [
				'https://www.nejm.org/doi/full/10.1056/NEJMoa0900854',
				'https://www-nejm-org.login.ezproxy.library.ualberta.ca/doi/10.1056/NEJMoa0900854?query=x',
				'https://onlinelibrary.wiley.com/doi/epdf/10.1056%2FNEJMoa0900854',
			]) {
				assert.equal((await identify(null, url)).doi, '10.1056/NEJMoa0900854', url);
			}
		});

		it('falls back to a PubMed address, proxied or not', async function () {
			for (let url of [
				'https://pubmed.ncbi.nlm.nih.gov/4053936/',
				'https://pubmed-ncbi-nlm-nih-gov.login.ezproxy.library.ualberta.ca/4053936',
			]) {
				assert.equal((await identify({}, url)).pmid, '4053936', url);
			}
		});

		it('finds nothing on a page that names no article', async function () {
			for (let url of [
				'https://pubmed.ncbi.nlm.nih.gov/?term=autonomic',
				'https://example.org/12345/',
				'https://www.nejm.org/toc/nejm/current',
				'not a url',
			]) {
				assert.deepEqual(await identify({ doi: 'see paper', pmid: 'n/a' }, url), { doi: null, pmid: null }, url);
			}
		});
	});

	describe('getStatus', function () {
		it('asks Zotero about the page\'s article', async function () {
			let { results, calls } = await run({
				page: { pmid: '123' }, answer: HELD, steps: [['getStatus', TAB]],
			});
			assert.deepEqual(calls, [['libraryStatus', { doi: '10.1056/NEJMoa0900854', pmid: '123' }]]);
			assert.deepEqual(results[0], Object.assign(
				{ doi: '10.1056/NEJMoa0900854', pmid: '123', online: true, plugin: true }, HELD
			));
		});

		it('asks nothing for a page without an identifier', async function () {
			let { results, calls } = await run({
				steps: [['getStatus', { id: 7, url: 'https://example.org/' }]],
			});
			assert.deepEqual(calls, []);
			assert.deepEqual(results[0], { doi: null, pmid: null });
		});

		it('keeps the answer for the same page, unless asked afresh', async function () {
			let { calls } = await run({
				answer: HELD,
				steps: [
					['getStatus', TAB],
					['getStatus', TAB],
					['getStatus', { fresh: true }, TAB],
					['getStatus', { id: 7, url: 'https://www.nejm.org/doi/full/10.1056/other' }],
				],
			});
			assert.lengthOf(calls, 3);
		});

		it('says when Zotero is closed', async function () {
			let { results, calls } = await run({ offline: true, steps: [['getStatus', TAB]] });
			assert.equal(results[0].online, false);
			assert.deepEqual(calls, []);
			({ results } = await run({ failStatus: 0, steps: [['getStatus', TAB]] }));
			assert.equal(results[0].online, false);
		});

		it('says when Zotero has no plugin to answer', async function () {
			let { results } = await run({ failStatus: 404, steps: [['getStatus', TAB]] });
			assert.include(results[0], { online: true, plugin: false });
			assert.notProperty(results[0], 'inLibrary');
		});
	});

	describe('toolbar button', function () {
		it('shows a tick for an article held with its PDF', async function () {
			let { button } = await run({ answer: HELD, steps: [['updateToolbar', TAB]] });
			assert.equal(button.text, '✓');
			assert.equal(button.icon, 'images/toolbar/offprint.png');
			assert.equal(button.title, 'Save to Zotero (In Library, with PDF)');
		});

		it('shows a dot for an article held without a PDF', async function () {
			let { button } = await run({
				answer: Object.assign({}, HELD, { hasPDF: false }), steps: [['updateToolbar', TAB]],
			});
			assert.equal(button.text, '•');
			assert.include(button.title, 'no PDF');
		});

		it('shows no badge otherwise', async function () {
			for (let s of [{ answer: { inLibrary: false } }, { offline: true }, { failStatus: 404 }]) {
				let { button } = await run(Object.assign({ steps: [['updateToolbar', TAB]] }, s));
				assert.equal(button.text, '', JSON.stringify(s));
				assert.notProperty(button, 'title');
			}
		});

		it('leaves the icon alone when the steady icon is off', async function () {
			let { button } = await run({
				answer: HELD, prefs: { 'panel.steadyIcon': false }, steps: [['updateToolbar', TAB]],
			});
			assert.notProperty(button, 'icon');
			assert.equal(button.text, '✓');
		});

		it('does nothing when the panel is off', async function () {
			let { button, calls } = await run({
				answer: HELD, prefs: { 'panel.enabled': false }, steps: [['updateToolbar', TAB]],
			});
			assert.deepEqual(button, {});
			assert.deepEqual(calls, []);
		});

		it('shows that the PDF queue is waiting for a sign-in, whatever the page', async function () {
			let prefs = { 'proxyPDF.queue.signIn': { since: Date.now() - 60000, retryAt: Date.now() + 60000, retries: 0 } };
			for (let s of [{ answer: HELD }, { answer: { inLibrary: false } }, { offline: true }]) {
				let { button } = await run(Object.assign({ prefs, steps: [['updateToolbar', TAB]] }, s));
				assert.equal(button.text, '!', JSON.stringify(s));
				assert.equal(button.color, '#c62828');
				assert.equal(button.title, 'Save to Zotero (Library proxy sign-in needed)');
			}
		});

		it("goes back to the article's own badge once the sign-in is seen", async function () {
			// Lifted, and kept only in case it turns out not to be over
			let prefs = { 'proxyPDF.queue.signIn': { since: 1000, retryAt: 2000, retries: 0, lifted: Date.now() } };
			let title = 'Save to Zotero (Library proxy sign-in needed)';
			let { button } = await run({ answer: HELD, prefs, title, steps: [['updateToolbar', TAB]] });
			assert.equal(button.text, '✓');
			assert.equal(button.title, 'Save to Zotero (In Library, with PDF)');

			({ button } = await run({ answer: { inLibrary: false }, prefs, title, steps: [['updateToolbar', TAB]] }));
			assert.equal(button.text, '');
			assert.equal(button.title, 'Save to Zotero');
		});

		it('puts the sign-in badge on every tab at once, and takes it off again', async function () {
			let hold = { since: Date.now(), retryAt: Date.now() + 60000, retries: 0 };
			let { badges, button } = await run({
				prefs: { 'proxyPDF.queue.signIn': hold, 'panel.enabled': false },
				activeTabs: [TAB], steps: [['showSignInBadge', true]],
			});
			// Tabs without a badge of their own, then the tab in front, which has one
			assert.deepEqual(badges, [['all', '!'], [TAB.id, '!']]);
			assert.equal(button.color, '#c62828');

			({ badges } = await run({ activeTabs: [TAB], steps: [['showSignInBadge', false]] }));
			assert.deepEqual(badges, [['all', ''], [TAB.id, '']]);
		});

		it("gives the tab in front its article's badge back when the sign-in badge comes off", async function () {
			let { badges } = await run({
				answer: HELD, page: { doi: '10.1056/NEJMoa0900854' }, activeTabs: [TAB],
				steps: [['getStatus', {}, TAB], ['showSignInBadge', false]],
			});
			assert.deepEqual(badges, [['all', ''], [TAB.id, '✓']]);
		});
	});

	describe('card', function () {
		it('is offered on a page that names an article', async function () {
			let { results } = await run({
				answer: HELD, loginURL: 'https://login.example.edu/login?url=',
				steps: [['getPanel', {}, TAB]],
			});
			assert.include(results[0], { show: true, hasProxy: true, collapsed: false });
			assert.equal(results[0].status.itemKey, 'ABCD1234');
			assert.deepEqual(results[0].settings, { autoPDF: true, showCard: true });
		});

		it('says when the queue is waiting for a sign-in, and gives a queued article the reason', async function () {
			let hold = { since: 1000, retryAt: Date.now() + 60000, retries: 0 };
			let queued = Object.assign({}, HELD, { hasPDF: false, queueStatus: 'queued' });
			let page = { doi: '10.1056/NEJMoa0900854' };
			let { results } = await run({
				answer: queued, page, prefs: { 'proxyPDF.queue.signIn': hold }, steps: [['getPanel', {}, TAB]],
			});
			assert.isTrue(results[0].signInNeeded);
			assert.deepEqual(results[0].status.queueHold, { reason: 'signIn', since: 1000, until: hold.retryAt });

			// Said on any article's card, since the sign-in is not about the article
			({ results } = await run({
				answer: HELD, page, prefs: { 'proxyPDF.queue.signIn': hold }, steps: [['getPanel', {}, TAB]],
			}));
			assert.isTrue(results[0].signInNeeded);
			assert.notProperty(results[0].status, 'queueHold');

			({ results } = await run({ answer: queued, page, steps: [['getPanel', {}, TAB]] }));
			assert.isFalse(results[0].signInNeeded);
			assert.isNull(results[0].status.queueHold);
		});

		it('is not offered without an identifier, on a hidden site, or when turned off', async function () {
			for (let s of [
				{ steps: [['getPanel', {}, { id: 7, url: 'https://example.org/' }]] },
				{ prefs: { 'panel.hiddenHosts': ['www.nejm.org'] }, steps: [['getPanel', {}, TAB]] },
				{ prefs: { 'panel.enabled': false }, steps: [['getPanel', {}, TAB]] },
			]) {
				let { results } = await run(Object.assign({ answer: HELD }, s));
				assert.equal(results[0].show, false);
			}
		});

		it('takes a button click for an article already in the library', async function () {
			let { results, calls } = await run({ answer: HELD, steps: [['acknowledge', TAB]] });
			assert.equal(results[0], true);
			assert.deepEqual(calls.map(c => c[0]), ['libraryStatus', 'pagePanel.show', 'pagePanelFrame.show']);
		});

		it('takes the click on a site where the card is hidden, too', async function () {
			let { results } = await run({
				answer: HELD, prefs: { 'panel.hiddenHosts': ['www.nejm.org'] }, steps: [['acknowledge', TAB]],
			});
			assert.equal(results[0], true);
		});

		it('leaves the click to the save otherwise', async function () {
			for (let s of [
				{ answer: { inLibrary: false } },
				{ answer: HELD, hasCard: false },
				{ offline: true },
			]) {
				let { results, calls } = await run(Object.assign({ steps: [['acknowledge', TAB]] }, s));
				assert.equal(results[0], false, JSON.stringify(s));
				assert.notInclude(calls.map(c => c[0]), 'pagePanelFrame.show');
			}
		});

		it('changes the settings its gear offers, and goes away when turned off', async function () {
			let { calls, prefs, button } = await run({
				steps: [['setSetting', 'autoPDF', false, TAB], ['setSetting', 'showCard', false, TAB]],
			});
			assert.equal(prefs['proxyPDF.enabled'], false);
			assert.equal(prefs['panel.enabled'], false);
			assert.deepEqual(calls.map(c => c[0]), ['pagePanel.remove']);
			assert.equal(button.text, '');
			let failed = await run({ steps: [['setSetting', 'debug.log', true, TAB]] }).catch(e => e);
			assert.instanceOf(failed, Error);
		});

		it('asks Zotero to open a PDF or an item, and says when it could not', async function () {
			let { results, calls } = await run({
				steps: [['openInZotero', 'pdf', 'PDFKEY01']],
			});
			assert.deepEqual(calls, [['openItem', { itemKey: 'PDFKEY01', what: 'pdf' }]]);
			// The stubbed answer has no { opened: true }
			assert.equal(results[0], false);
			({ results } = await run({ failStatus: 404, steps: [['openInZotero', 'item', 'ABCD1234']] }));
			assert.equal(results[0], false);
		});

		it('gets a PDF from Zotero for the card to draw, or nothing', async function () {
			let { results, calls } = await run({
				steps: [['getPDFFile', 'PDFKEY01'], ['getPDFFile', '../secret']],
			});
			// The stubbed answer has no file in it
			assert.deepEqual(results, [null, null]);
			assert.deepEqual(calls, [['pdfFile', { pdfKey: 'PDFKEY01' }]]);
			({ results } = await run({ failStatus: 404, steps: [['getPDFFile', 'PDFKEY01']] }));
			assert.deepEqual(results, [null]);
		});

		it('keeps the pictures the card has drawn, up to a limit', async function () {
			const JPEG = 'data:image/jpeg;base64,AAAA';
			let key = n => 'THUMB' + String(n).padStart(3, '0');
			let steps = [
				['getThumbnail', key(0)],
				['setThumbnail', key(0), JPEG + '0'],
				['getThumbnail', key(0)],
				// Not a picture, not a key, too large
				['setThumbnail', key(1), 'data:text/html;base64,AAAA'],
				['setThumbnail', 'nokey', JPEG],
				['setThumbnail', key(1), JPEG + 'A'.repeat(400000)],
				['getThumbnail', key(1)],
			];
			for (let n = 1; n <= 40; n++) steps.push(['setThumbnail', key(n), JPEG + n]);
			steps.push(['getThumbnail', key(0)], ['getThumbnail', key(1)], ['getThumbnail', key(40)]);
			let { results } = await run({ steps });
			assert.deepEqual(results.slice(0, 7), [null, true, JPEG + '0', false, false, false, null]);
			// The oldest made way for the fortieth
			assert.deepEqual(results.slice(-3), [null, JPEG + '1', JPEG + '40']);
		});

		it('reads and changes an item\'s collections and tags through Zotero', async function () {
			let { calls } = await run({
				steps: [
					['filing', 'ABCD1234'],
					['filing', 'ABCD1234', { collections: ['COLLHEAD'], addTags: ['rct'] }],
				],
			});
			assert.deepEqual(calls, [
				['itemFiling', { itemKey: 'ABCD1234' }],
				['itemFiling', { itemKey: 'ABCD1234', collections: ['COLLHEAD'], addTags: ['rct'] }],
			]);
			for (let [failStatus, error] of [[404, 'not_available'], [0, 'zotero_offline'], [403, 'scope_unknown']]) {
				let { results } = await run({ failStatus, steps: [['filing', 'ABCD1234']] });
				assert.deepEqual(results[0], { error });
			}
		});

		it('looks up the library\'s tags for the tag box, and offers none when it cannot', async function () {
			let { results, calls } = await run({ steps: [['tagSearch', ' mig '], ['tagSearch', '  ']] });
			assert.deepEqual(results, [['migraine', 'Migraine with aura'], []]);
			assert.deepEqual(calls, [['tagSearch', { query: 'mig' }]]);
			({ results } = await run({ failStatus: 404, steps: [['tagSearch', 'mig']] }));
			assert.deepEqual(results, [[]]);
		});

		it('can be closed for the page, or hidden for the site and brought back', async function () {
			let { calls, prefs, results } = await run({
				answer: HELD,
				steps: [
					['close', TAB],
					['setSiteHidden', true, TAB], ['setSiteHidden', true, TAB],
					['getPanel', {}, TAB], ['getPanel', { force: true }, TAB],
				],
			});
			assert.deepEqual(prefs['panel.hiddenHosts'], ['www.nejm.org']);
			assert.deepEqual(calls.filter(c => c[0] == 'pagePanel.remove').length, 3);
			assert.equal(results[3].show, false);
			assert.include(results[4], { show: true, siteHidden: true });
			({ prefs } = await run({
				prefs: { 'panel.hiddenHosts': ['a.org', 'www.nejm.org'] },
				steps: [['setSiteHidden', false, TAB]],
			}));
			assert.deepEqual(prefs['panel.hiddenHosts'], ['a.org']);
		});
	});

	describe('card page', function () {
		let tab = new Tab();
		const STATUS = { doi: '10.1056/NEJMoa0900854', pmid: null, online: true, plugin: true };

		/**
		 * Loads the card with a given panel and says what it shows
		 */
		async function show(status, panel = {}, pdf = {}, inspect = null) {
			await background(function (panel, pdf) {
				sinon.stub(Zotero.PagePanel, 'getPanel').resolves(panel);
				sinon.stub(Zotero.PagePanel, 'resize').resolves();
				// No picture of the PDF unless a test gives one
				sinon.stub(Zotero.PagePanel, 'getThumbnail').resolves(pdf.kept || null);
				sinon.stub(Zotero.PagePanel, 'getPDFFile').resolves(pdf.file || null);
				sinon.stub(Zotero.PagePanel, 'setThumbnail').resolves(true);
			}, Object.assign({ show: true, hasProxy: true, collapsed: false, status }, panel), pdf);
			try {
				let url = getExtensionURL('pagePanel/pagePanel.html');
				if (tab.page) await tab.navigate(url);
				else await tab.init(url);
				let card = await tab.runInPage(async function () {
					await Zotero.initDeferred.promise;
					let shown = id => {
						let node = document.getElementById(id);
						return !node.hidden && node.getClientRects().length > 0;
					};
					let primary = document.getElementById('primary');
					return {
						status: document.getElementById('status').textContent,
						title: shown('title') ? document.getElementById('title').textContent : null,
						detail: shown('detail') ? document.getElementById('detail').textContent : null,
						primary: shown('primary') ? primary.dataset.action : null,
						primaryText: primary.textContent,
						busy: primary.disabled,
						open: shown('open') ? document.getElementById('open').getAttribute('href') : null,
						openPDF: shown('open-pdf') ? document.getElementById('open-pdf').getAttribute('href') : null,
						settings: shown('settings'),
						saveAgain: shown('save-again'),
						publisherProxy: shown('publisher-proxy'),
						publisher: shown('publisher'),
						signInNotice: shown('sign-in-notice')
							? document.getElementById('sign-in-notice-text').textContent : null,
					};
				});
				// Anything that needs the stubs still in place is looked at here
				return inspect ? await inspect() : card;
			}
			finally {
				lastThumbnailCalls = await background(function () {
					let calls = {
						file: Zotero.PagePanel.getPDFFile.args.map(a => a[0]),
						kept: Zotero.PagePanel.setThumbnail.args.map(a => [a[0], String(a[1]).slice(0, 23)]),
					};
					Zotero.PagePanel.getPanel.restore();
					Zotero.PagePanel.resize.restore();
					Zotero.PagePanel.getThumbnail.restore();
					Zotero.PagePanel.getPDFFile.restore();
					Zotero.PagePanel.setThumbnail.restore();
					return calls;
				});
			}
		}
		let lastThumbnailCalls;

		/**
		 * Waits for the card's picture of the PDF, and says what it is
		 */
		function picture(wait = 15000) {
			return tab.runInPage(async function (wait) {
				let link = document.getElementById('thumbnail');
				let img = link.firstElementChild;
				let until = Date.now() + wait;
				while (Date.now() < until && !(img.complete && img.naturalWidth)) {
					await new Promise(resolve => setTimeout(resolve, 100));
				}
				return {
					shown: !link.hidden && link.getClientRects().length > 0,
					href: link.getAttribute('href'),
					width: img.naturalWidth,
					height: img.naturalHeight,
					type: (img.src || '').slice(0, 23),
				};
			}, wait);
		}

		after(async function () {
			if (tab.page) await tab.close();
		});

		it('offers to add an article that is not in the library', async function () {
			let card = await show(Object.assign({ inLibrary: false }, STATUS));
			assert.equal(card.status, 'Not in Library');
			assert.equal(card.primary, 'save');
			assert.isNull(card.open);
			assert.isFalse(card.saveAgain);
			assert.isTrue(card.publisherProxy);
			assert.isTrue(card.publisher);
		});

		it('acknowledges an article held with its PDF, and still lets it be saved', async function () {
			let card = await show(Object.assign({}, STATUS, HELD));
			assert.equal(card.status, 'In Library · PDF ✓');
			assert.equal(card.title, 'Paper');
			assert.isNull(card.primary);
			assert.equal(card.openPDF, 'zotero://open-pdf/library/items/PDFKEY01');
			assert.equal(card.open, 'zotero://select/library/items/ABCD1234');
			assert.isTrue(card.saveAgain);
			assert.isFalse(card.settings);
		});

		it('draws the first page of the PDF, and keeps the picture', async function () {
			this.timeout(30000);
			let file = readFileSync(
				new URL('../../src/zotero/test/tests/data/recognizePDF_test_title.pdf', import.meta.url)
			).toString('base64');
			let seen = await show(Object.assign({}, STATUS, HELD), {}, { file }, () => picture());
			assert.isTrue(seen.shown);
			assert.equal(seen.width, 480);
			assert.isAbove(seen.height, 300);
			assert.equal(seen.type, 'data:image/jpeg;base64,');
			assert.equal(seen.href, 'zotero://open-pdf/library/items/PDFKEY01');
			assert.deepEqual(lastThumbnailCalls.file, ['PDFKEY01']);
			assert.deepEqual(lastThumbnailCalls.kept, [['PDFKEY01', 'data:image/jpeg;base64,']]);
		});

		it('shows a kept picture without asking Zotero for the PDF again', async function () {
			const KEPT = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////'
				+ '////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
			let seen = await show(Object.assign({}, STATUS, HELD), {}, { kept: KEPT }, () => picture(3000));
			assert.isTrue(seen.shown);
			assert.deepEqual(lastThumbnailCalls.file, []);
		});

		it('shows no picture when Zotero has no file to give, or the setting is off', async function () {
			let quick = () => picture(500);
			assert.isFalse((await show(Object.assign({}, STATUS, HELD), {}, {}, quick)).shown);
			assert.isFalse((await show(
				Object.assign({}, STATUS, HELD), { thumbnail: false }, { kept: 'data:image/jpeg;base64,AAAA' }, quick
			)).shown);
			assert.isFalse((await show(
				Object.assign({}, STATUS, HELD, { hasPDF: false, pdfKey: null }), {}, {}, quick
			)).shown);
		});

		it('offers the PDF for an article held without one', async function () {
			let card = await show(Object.assign({}, STATUS, HELD, { hasPDF: false }));
			assert.equal(card.status, 'In Library · no PDF');
			assert.equal(card.primary, 'getPDF');
			assert.isFalse(card.busy);
			assert.isNotNull(card.open);
		});

		it('shows a fetch under way', async function () {
			let card = await show(Object.assign({}, STATUS, HELD, { hasPDF: false, queueStatus: 'fetching' }));
			assert.equal(card.status, 'In Library · Getting PDF…');
			assert.equal(card.primaryText, 'Getting PDF…');
			assert.isTrue(card.busy);
		});

		it('says a queued PDF is waiting, and where it stands', async function () {
			let queued = Object.assign({}, STATUS, HELD, { hasPDF: false, queueStatus: 'queued' });
			let card = await show(Object.assign({}, queued, { queuePosition: 4, queueWaiting: 123 }));
			assert.equal(card.status, 'In Library · PDF queued');
			assert.equal(card.primaryText, 'Queued · 4 of 123');
			assert.isTrue(card.busy);
			assert.isNull(card.detail);

			card = await show(Object.assign({}, queued, { queuePosition: 1, queueWaiting: 123 }));
			assert.equal(card.primaryText, 'Queued · next in line');

			// An older plugin gives no place
			card = await show(queued);
			assert.equal(card.primaryText, 'Queued');
		});

		it('says why the queue is standing still', async function () {
			let queued = Object.assign({}, STATUS, HELD, {
				hasPDF: false, queueStatus: 'queued', queuePosition: 1, queueWaiting: 123,
			});
			let until = new Date(2026, 11, 3, 18, 0).getTime();
			let card = await show(Object.assign({}, queued, {
				queueHold: { reason: 'dailyLimit', until, max: 50 },
			}));
			assert.match(card.detail, /^Today's limit of 50 PDFs is reached\. Fetching starts again at 6:00/);

			card = await show(Object.assign({}, queued, { queueHold: { reason: 'paused', until } }));
			assert.match(card.detail, /^Fetching is paused until 6:00/);

			card = await show(Object.assign({}, queued, { queueHold: { reason: 'docs' } }));
			assert.match(card.detail, /^PDFs are being fetched for Docs now/);

			card = await show(Object.assign({}, queued, { queueHold: { reason: 'off' } }));
			assert.equal(card.detail, 'Automatic PDF fetching is turned off in the settings.');
		});

		it('offers the sign-in when a queued PDF is waiting for it', async function () {
			let queued = Object.assign({}, STATUS, HELD, {
				hasPDF: false, queueStatus: 'queued', queuePosition: 1, queueWaiting: 11,
				queueHold: { reason: 'signIn', since: 1000, until: 2000 },
			});
			let card = await show(queued, { signInNeeded: true });
			assert.equal(card.status, 'In Library · PDF queued');
			assert.equal(card.primary, 'signIn');
			assert.equal(card.primaryText, 'Sign In to Library Proxy');
			assert.isFalse(card.busy);
			assert.equal(card.detail, 'Queued · next in line. Waiting for you to sign in to your library proxy.');
			// The button says it, so the line for other articles' cards is left out
			assert.isNull(card.signInNotice);
		});

		it("says on any article's card that the queue is waiting for a sign-in", async function () {
			let card = await show(Object.assign({}, STATUS, HELD), { signInNeeded: true });
			assert.equal(card.status, 'In Library · PDF ✓');
			assert.equal(card.signInNotice, 'PDFs in the queue are waiting for you to sign in to your library proxy.');

			card = await show(Object.assign({}, STATUS, HELD));
			assert.isNull(card.signInNotice);
		});

		it('opens the sign-in page from the card, and carries on once the queue is free', async function () {
			this.timeout(15000);
			let queued = Object.assign({}, STATUS, HELD, {
				hasPDF: false, queueStatus: 'queued', queuePosition: 1, queueWaiting: 11,
				queueHold: { reason: 'signIn', since: 1000, until: 2000 },
			});
			let seen = await show(queued, { signInNeeded: true }, {}, async function () {
				await background(function () {
					sinon.stub(Zotero.ProxyPDF, 'openSignIn').resolves(true);
				});
				try {
					await tab.runInPage(() => document.getElementById('primary').click());
					await delay(100);
					let opened = await background(() => Zotero.ProxyPDF.openSignIn.callCount);
					// The sign-in is seen: the next look finds nothing holding the queue
					await background(function (status) {
						Zotero.PagePanel.getPanel.resolves({
							show: true, hasProxy: true, collapsed: false, signInNeeded: false, status,
						});
					}, Object.assign({}, queued, { queueHold: null }));
					let primary = await tab.runInPage(async function () {
						let button = document.getElementById('primary');
						let until = Date.now() + 10000;
						while (Date.now() < until && button.dataset.action == 'signIn') {
							await new Promise(resolve => setTimeout(resolve, 100));
						}
						return { action: button.dataset.action || null, text: button.textContent, busy: button.disabled };
					});
					return { opened, primary };
				}
				finally {
					await background(() => Zotero.ProxyPDF.openSignIn.restore());
				}
			});
			assert.equal(seen.opened, 1);
			assert.equal(seen.primary.text, 'Queued · next in line');
			assert.isTrue(seen.primary.busy);
		});

		it('gives the reason when the PDF was not found', async function () {
			let card = await show(Object.assign({}, STATUS, HELD, {
				hasPDF: false, queueStatus: 'failed', lastError: 'No PDF link on journals.lww.com',
			}));
			assert.equal(card.status, 'In Library · PDF not found');
			assert.equal(card.detail, 'No PDF link on journals.lww.com');
			assert.equal(card.primary, 'retryPDF');
			assert.isTrue(card.publisherProxy);
		});

		it('opens the settings from the gear', async function () {
			await show(Object.assign({}, STATUS, HELD), { settings: { autoPDF: false, showCard: true } });
			let settings = await tab.runInPage(function () {
				document.getElementById('gear').click();
				let node = document.getElementById('settings');
				return {
					shown: !node.hidden && node.getClientRects().length > 0,
					autoPDF: document.getElementById('setting-autoPDF').checked,
					showCard: document.getElementById('setting-showCard').checked,
				};
			});
			assert.deepEqual(settings, { shown: true, autoPDF: false, showCard: true });
		});

		it("shows the library proxy's session under the gear, with a way to sign in", async function () {
			let seen = await show(Object.assign({}, STATUS, HELD), {}, {}, async function () {
				await background(function () {
					sinon.stub(Zotero.ProxyPDF, 'getSignInStatus').resolves({
						state: 'signInNeeded', host: 'login.proxy.example.edu', hold: null,
					});
					sinon.stub(Zotero.ProxyPDF, 'openSignIn').resolves(true);
				});
				try {
					// Nothing is asked of the proxy until the settings are opened
					let before = await background(() => Zotero.ProxyPDF.getSignInStatus.callCount);
					await tab.runInPage(() => document.getElementById('gear').click());
					await delay(200);
					let row = await tab.runInPage(function () {
						let node = document.getElementById('proxy-row');
						let button = document.getElementById('proxy-sign-in');
						let row = {
							shown: !node.hidden && node.getClientRects().length > 0,
							state: document.getElementById('proxy-state').textContent,
							button: button.textContent,
						};
						button.click();
						return row;
					});
					await delay(100);
					row.before = before;
					row.asked = await background(() => Zotero.ProxyPDF.getSignInStatus.callCount);
					row.opened = await background(() => Zotero.ProxyPDF.openSignIn.callCount);
					return row;
				}
				finally {
					await background(function () {
						Zotero.ProxyPDF.getSignInStatus.restore();
						Zotero.ProxyPDF.openSignIn.restore();
					});
				}
			});
			assert.deepEqual(seen, {
				shown: true, state: 'Library proxy: sign-in needed', button: 'Sign In', before: 0, asked: 1, opened: 1,
			});
		});

		it('offers no sign-in under the gear without a proxy', async function () {
			await show(Object.assign({}, STATUS, HELD), { hasProxy: false });
			let shown = await tab.runInPage(function () {
				document.getElementById('gear').click();
				let node = document.getElementById('proxy-row');
				return !node.hidden && node.getClientRects().length > 0;
			});
			assert.isFalse(shown);
		});

		it('files a held paper into collections and adds tags', async function () {
			await background(function () {
				let state = {
					collections: [
						{ key: 'COLLHEAD', name: 'Headache', level: 0, member: false },
						{ key: 'COLLCLUS', name: 'Cluster', level: 1, member: true },
					],
					tags: ['autonomic'], canFile: true, canTag: true,
				};
				sinon.stub(Zotero.PagePanel, 'filing').callsFake(async (itemKey, change) => {
					if (change) {
						if (change.collections) state.collections.forEach(c => { c.member = change.collections.includes(c.key); });
						state.tags = state.tags.concat(change.addTags || [])
							.filter(tag => !(change.removeTags || []).includes(tag));
					}
					return JSON.parse(JSON.stringify(state));
				});
			});
			try {
				await show(Object.assign({}, STATUS, HELD));
				let wait = () => new Promise(resolve => setTimeout(resolve, 150));
				let read = function () {
					let node = document.getElementById('filing');
					return {
						shown: !node.hidden && node.getClientRects().length > 0,
						rows: Array.from(document.querySelectorAll('#collections label'),
							label => [label.textContent, label.querySelector('input').checked, label.style.paddingLeft]),
						tags: Array.from(document.querySelectorAll('#tags span'), chip => chip.firstChild.textContent),
						message: document.getElementById('filing-message').textContent,
					};
				};
				await tab.runInPage(() => document.getElementById('filing-toggle').click());
				await tab.runInPage(wait);
				let picker = await tab.runInPage(read);
				assert.isTrue(picker.shown);
				assert.deepEqual(picker.rows, [['Headache', false, '0px'], ['Cluster', true, '14px']]);
				assert.deepEqual(picker.tags, ['autonomic']);

				// Each change is made as it happens: a tick, a comma, Enter, a tag's x
				await tab.runInPage(function () {
					document.querySelector('#collections input[value="COLLHEAD"]').click();
					let box = document.getElementById('add-tags');
					box.value = 'rct, diabetes ';
					box.dispatchEvent(new Event('input'));
					box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
				});
				await tab.runInPage(wait);
				picker = await tab.runInPage(read);
				assert.deepEqual(picker.rows.map(row => row[1]), [true, true]);
				assert.deepEqual(picker.tags, ['autonomic', 'rct', 'diabetes']);
				assert.equal(picker.message, 'Saved.');

				await tab.runInPage(() => document.querySelector('#tags span button').click());
				await tab.runInPage(wait);
				picker = await tab.runInPage(read);
				assert.deepEqual(picker.tags, ['rct', 'diabetes']);
			}
			finally {
				await background(() => Zotero.PagePanel.filing.restore());
			}
		});

		it('finds tags as they are typed and adds the one picked at once', async function () {
			await background(function () {
				let state = { collections: [], tags: ['Migraine'], canFile: true, canTag: true };
				sinon.stub(Zotero.PagePanel, 'filing').callsFake(async (itemKey, change) => {
					if (change) state.tags = state.tags.concat(change.addTags || []);
					return JSON.parse(JSON.stringify(state));
				});
				sinon.stub(Zotero.PagePanel, 'tagSearch').callsFake(async (query) => {
					return ['Migraine', 'migraine with aura', 'Chronic migraine'].filter(tag => tag.toLowerCase().includes(query));
				});
			});
			try {
				await show(Object.assign({}, STATUS, HELD));
				let wait = () => new Promise(resolve => setTimeout(resolve, 400));
				let type = function (text) {
					let box = document.getElementById('add-tags');
					box.value = text;
					box.dispatchEvent(new Event('input'));
				};
				let key = function (name) {
					document.getElementById('add-tags').dispatchEvent(new KeyboardEvent('keydown', { key: name }));
				};
				let read = function () {
					return {
						offered: Array.from(document.querySelectorAll('#tag-suggestions button'), b => b.textContent),
						offeredShown: !document.getElementById('tag-suggestions').hidden,
						tags: Array.from(document.querySelectorAll('#tags span'), chip => chip.firstChild.textContent),
						box: document.getElementById('add-tags').value,
					};
				};
				await tab.runInPage(() => document.getElementById('filing-toggle').click());
				await tab.runInPage(wait);
				await tab.runInPage(type, 'mig');
				await tab.runInPage(wait);
				let picker = await tab.runInPage(read);
				// The item's own tag is not offered again
				assert.deepEqual(picker.offered, ['migraine with aura', 'Chronic migraine']);
				assert.isTrue(picker.offeredShown);

				// Arrow down and Enter picks the first; typed text and Enter adds a new tag
				await tab.runInPage(key, 'ArrowDown');
				await tab.runInPage(key, 'Enter');
				await tab.runInPage(type, 'brand new');
				await tab.runInPage(key, 'Enter');
				await tab.runInPage(wait);
				picker = await tab.runInPage(read);
				assert.deepEqual(picker.tags, ['Migraine', 'migraine with aura', 'brand new']);
				assert.isFalse(picker.offeredShown);
				assert.equal(picker.box, '');
			}
			finally {
				await background(function () {
					Zotero.PagePanel.filing.restore();
					Zotero.PagePanel.tagSearch.restore();
				});
			}
		});

		it('says when Zotero is closed', async function () {
			let card = await show({ doi: STATUS.doi, pmid: null, online: false });
			assert.equal(card.status, "Zotero isn't running");
			assert.isNull(card.primary);
			assert.isTrue(card.publisher);
		});

		it('still offers the save when Zotero has no plugin', async function () {
			let card = await show({ doi: STATUS.doi, pmid: null, online: true, plugin: false });
			assert.equal(card.primary, 'save');
			assert.isNull(card.open);
		});

		it('shows only the status line when collapsed, and no proxy link without a proxy', async function () {
			let card = await show(Object.assign({}, STATUS, HELD), { collapsed: true, hasProxy: false });
			assert.equal(card.status, 'In Library · PDF ✓');
			assert.isNull(card.open);
			assert.isFalse(card.publisher);
			card = await show(Object.assign({}, STATUS, HELD), { hasProxy: false });
			assert.isFalse(card.publisherProxy);
			assert.isTrue(card.publisher);
		});
	});

	describe('on a page', function () {
		let tab = new Tab();

		before(async function () {
			await background(function (held) {
				sinon.stub(Zotero.PagePanel, '_readPage').resolves({ doi: '10.1056/NEJMoa0900854' });
				sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(true);
				sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (method) => {
					if (method == 'getSelectedCollection') {
						let library = { id: 'L1', name: 'My Library', level: 0, filesEditable: true };
						return Object.assign({ libraryID: 1, libraryEditable: true, targets: [library], tags: {} }, library);
					}
					return method == 'libraryStatus' ? held : {};
				});
				Zotero.PagePanel._cache.clear();
			}, HELD);
			await tab.init(getExtensionURL('test/data/article-with-doi.html'));
		});

		after(async function () {
			await background(function () {
				Zotero.PagePanel._readPage.restore();
				Zotero.Connector.checkIsOnline.restore();
				Zotero.Connector.callMethod.restore();
				Zotero.PagePanel._cache.clear();
			});
			await tab.close();
		});

		it('puts the card on the page and fills it in', async function () {
			let frame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'), { timeout: 5000 });
			await frame.waitForFunction(() => !document.getElementById('card').hidden, { timeout: 5000 });
			assert.equal(
				await frame.evaluate(() => document.getElementById('status').textContent),
				'In Library · PDF ✓'
			);
		});

		it('sits in the save box\'s corner and steps aside while it is shown', async function () {
			let read = () => tab.run(function () {
				// The frame is in a closed shadow root, so ask the page script's own handle
				return Zotero.Messaging.receiveMessage(['pagePanel.show']);
			});
			assert.isTrue(await read());
			let style = async () => {
				let frame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'));
				let element = await frame.frameElement();
				return element.evaluate(node => ({ display: node.style.display, top: node.style.top, right: node.style.right }));
			};
			assert.deepEqual(await style(), { display: 'block', top: '15px', right: '8px' });
			await tab.run(() => Zotero.PagePanelInject.onSaveBox(true));
			assert.equal((await style()).display, 'none');
			await tab.run(() => Zotero.PagePanelInject.onSaveBox(false));
			assert.equal((await style()).display, 'block');
		});

		it('shows a save in the card and keeps the save box away', async function () {
			let cardFrame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'));
			let read = () => cardFrame.evaluate(() => ({
				status: document.getElementById('status').textContent,
				rows: Array.from(document.querySelectorAll('#progress div'), row => row.textContent),
			}));
			let pause = () => new Promise(resolve => setTimeout(resolve, 300));
			await tab.run(async function () {
				await Zotero.Messaging.receiveMessage(['progressWindow.show', ['session1']]);
				await Zotero.Messaging.receiveMessage(['progressWindow.itemProgress',
					{ sessionID: 'session1', id: 1, title: 'Paper', parentItem: false, progress: 100 }]);
				await Zotero.Messaging.receiveMessage(['progressWindow.itemProgress',
					{ sessionID: 'session1', id: 2, title: 'Full Text PDF', parentItem: 1, progress: 40 }]);
			});
			await pause();
			assert.deepEqual(await read(), { status: 'Saving…', rows: ['Paper✓', 'Full Text PDF…'] });
			assert.isFalse(tab.page.frames().some(f => f.url().includes('progressWindow/')));

			await tab.run(() => Zotero.Messaging.receiveMessage(['progressWindow.done', [true]]));
			await pause();
			assert.deepEqual(await read(), { status: 'In Library · PDF ✓', rows: [] });
			assert.isFalse(tab.page.frames().some(f => f.url().includes('progressWindow/')));
		});

		it('hands a save that fails back to the save box', async function () {
			await tab.run(async function () {
				await Zotero.Messaging.receiveMessage(['progressWindow.show', ['session2']]);
				await Zotero.Messaging.receiveMessage(['progressWindow.done', [false, 'unexpectedError']]);
			});
			await tab.page.waitForFrame(f => f.url().includes('progressWindow/'), { timeout: 5000 });
			let cardFrame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'));
			let element = await cardFrame.frameElement();
			assert.equal(await element.evaluate(node => node.style.display), 'none');
			await tab.run(() => Zotero.Messaging.receiveMessage(['progressWindow.close', null]));
			assert.equal(await element.evaluate(node => node.style.display), 'block');
		});

		it('collapses when the page outside it is clicked', async function () {
			let cardFrame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'));
			let collapsed = () => cardFrame.evaluate(() => document.getElementById('card').classList.contains('collapsed'));
			assert.isFalse(await collapsed());
			await tab.page.mouse.click(20, 300);
			await cardFrame.waitForFunction(() => document.getElementById('card').classList.contains('collapsed'), { timeout: 3000 });
			assert.isTrue(await collapsed());
		});

		it('closes with its x and comes back when the button is clicked', async function () {
			let frame = await tab.page.waitForFrame(f => f.url().includes('pagePanel/pagePanel.html'));
			await frame.evaluate(() => document.getElementById('close').click());
			await tab.page.waitForFunction(() => true);
			for (let i = 0; i < 20 && tab.page.frames().some(f => f.url().includes('pagePanel/')); i++) {
				await new Promise(resolve => setTimeout(resolve, 100));
			}
			assert.isFalse(tab.page.frames().some(f => f.url().includes('pagePanel/')));
			let taken = await background(async function (tabId) {
				return Zotero.PagePanel.acknowledge(await browser.tabs.get(tabId));
			}, tab.tabId);
			assert.isTrue(taken);
			assert.isTrue(tab.page.frames().some(f => f.url().includes('pagePanel/')));
		});

		it('opens the card instead of saving when the button is clicked', async function () {
			let taken = await background(async function (tabId) {
				let tab = await browser.tabs.get(tabId);
				return Zotero.PagePanel.acknowledge(tab);
			}, tab.tabId);
			assert.isTrue(taken);
		});
	});

	describe('requestPDF', function () {
		it('queues the item, starts the worker and forgets the cached status', async function () {
			let { results, calls } = await run({
				answer: HELD,
				steps: [['getStatus', TAB], ['requestPDF', 'ABCD1234', TAB], ['getStatus', TAB]],
			});
			assert.deepEqual(results[1], { outcome: 'queued', reason: null });
			assert.deepEqual(calls.map(c => c[0]), ['libraryStatus', 'pdfQueue/request', 'tick', 'libraryStatus']);
			assert.deepEqual(calls[1][1], { itemKey: 'ABCD1234' });
		});

		it('explains a refusal', async function () {
			for (let [failStatus, reason] of [[403, 'import_scope_disabled'], [404, 'plugin_missing'], [0, 'zotero_offline']]) {
				let { results } = await run({ failStatus, steps: [['requestPDF', 'ABCD1234', TAB]] });
				assert.deepEqual(results[0], { outcome: 'error', reason });
			}
		});
	});
});
