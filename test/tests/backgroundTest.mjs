/*
	***** BEGIN LICENSE BLOCK *****
	
	Copyright © 2017 Center for History and New Media
					George Mason University, Fairfax, Virginia, USA
					http://zotero.org
	
	This file is part of Zotero.
	
	Zotero is free software: you can redistribute it and/or modify
	it under the terms of the GNU Affero General Public License as published by
	the Free Software Foundation, either version 3 of the License, or
	(at your option) any later version.
	
	Zotero is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
	GNU Affero General Public License for more details.

	You should have received a copy of the GNU Affero General Public License
	along with Zotero.  If not, see <http://www.gnu.org/licenses/>.
	
	***** END LICENSE BLOCK *****
*/

import { Tab, background, getExtensionURL } from '../support/utils.mjs';

describe('Connector_Browser', function() {
	var tab = new Tab();

	describe('#getAllCookies()', function() {
		it('uses only the Firefox FPI cookie jar associated with the tab', async function() {
			let result = await background(async function() {
				let isFirefox = Zotero.isFirefox;
				Zotero.isFirefox = true;
				sinon.stub(browser.tabs, 'get').resolves({
					id: 123,
					url: 'https://reader.example.com/article',
					cookieStoreId: 'firefox-container-1',
				});
				sinon.stub(browser.cookies, 'getAll');
				browser.cookies.getAll.onFirstCall().rejects(new Error(
					"First-Party Isolation is enabled, but the required 'firstPartyDomain' attribute was not set."
				));
				browser.cookies.getAll.onSecondCall().resolves([
					{name: 'correct', firstPartyDomain: 'example.com'},
					{name: 'unrelated', firstPartyDomain: 'unrelated.example'},
					{name: 'unpartitioned', firstPartyDomain: ''},
				]);
				browser.cookies.getAll.onThirdCall().resolves([
					{name: 'correct', firstPartyDomain: 'example.com'},
				]);
				try {
					let cookies = await Zotero.Connector_Browser.getAllCookies({
						url: 'https://attachments.example.net/file.pdf',
						partitionKey: {},
					}, {
						id: 123,
						url: 'https://reader.example.com/article',
						cookieStoreId: 'firefox-container-1',
					});
					return {
						cookies,
						secondCallDetails: browser.cookies.getAll.secondCall.args[0],
						thirdCallDetails: browser.cookies.getAll.thirdCall.args[0],
						tabsGetCalled: browser.tabs.get.called,
					};
				}
				finally {
					browser.tabs.get.restore();
					browser.cookies.getAll.restore();
					Zotero.isFirefox = isFirefox;
				}
			});

			assert.deepEqual(result.cookies, [
				{name: 'correct', firstPartyDomain: 'example.com'}
			]);
			assert.deepEqual(result.secondCallDetails, {
				url: 'https://attachments.example.net/file.pdf',
				partitionKey: {},
				storeId: 'firefox-container-1',
				firstPartyDomain: null,
			});
			assert.deepEqual(result.thirdCallDetails, {
				url: 'https://attachments.example.net/file.pdf',
				partitionKey: {},
				storeId: 'firefox-container-1',
				firstPartyDomain: 'example.com',
			});
			assert.isFalse(result.tabsGetCalled);
		});

		it('uses the Safari cookie store associated with the tab', async function() {
			let details = await background(async function() {
				let isSafari = Zotero.isSafari;
				Zotero.isSafari = true;
				sinon.stub(browser.cookies, 'getAllCookieStores').resolves([
					{id: 'persistent-1', tabIds: []},
					{id: 'persistent-2', tabIds: [123]}
				]);
				sinon.stub(browser.cookies, 'getAll').resolves([]);
				try {
					await Zotero.Connector_Browser.getAllCookies({url: 'https://example.com/'}, { id: 123 });
					return browser.cookies.getAll.firstCall.args[0];
				}
				finally {
					browser.cookies.getAllCookieStores.restore();
					browser.cookies.getAll.restore();
					Zotero.isSafari = isSafari;
				}
			});

			assert.deepEqual(details, {
				url: 'https://example.com/',
				storeId: 'persistent-2'
			});
		});
	});
	
	describe('migrate', function () {
		it("runs Zotero Connector's old migrations once for a profile that needs them, never again as Offprint", async function () {
			let results = await background(async function () {
				let run = async function (prefs) {
					let set = {};
					let stubs = [
						sinon.stub(Zotero.Prefs, 'get').callsFake((name) => {
							if (name == 'migration.resetTranslators') return true;
							return prefs[name];
						}),
						sinon.stub(Zotero.Prefs, 'set').callsFake((name, value) => { set[name] = value; }),
					];
					try {
						await Zotero.migrate();
					}
					finally {
						stubs.forEach(stub => stub.restore());
					}
					return set;
				};
				return {
					version: Zotero.version,
					old: await run({ lastVersion: '5.0.80' }),
					dev: await run({ lastVersion: '4.999.0' }),
					fresh: await run({}),
					offprint: await run({ lastVersion: '1.0.0', 'migration.offprint': true }),
				};
			});
			let done = { lastVersion: results.version, 'migration.offprint': true };
			assert.equal(results.version, '1.1.0');
			assert.deepEqual(results.old, Object.assign({
				firstUse: false, 'integration.googleDocs.useGoogleDocsAPI': false,
			}, done));
			assert.deepEqual(results.dev, done);
			assert.deepEqual(results.fresh, done);
			assert.deepEqual(results.offprint, done);
		});
	});

	describe('a tab that closed', function () {
		it('is recognised from the browser\'s error, and nothing else is', async function () {
			let answers = await background(function () {
				let is = Zotero.Connector_Browser.isClosedTabError;
				return [
					is(new Error('No tab with id: 257314871.')),
					is(new Error('Cannot access contents of the page')),
					is(undefined),
				];
			});
			assert.deepEqual(answers, [true, false, false]);
		});

		it('does not turn into an uncaught error when nothing waits for the call', async function () {
			// A rejection made from the test is not reported to the worker's own listener,
			// so the handler is called with the event it would get
			let prevented = await background(function () {
				return ['No tab with id: 257314871.', 'Something else went wrong'].map((message) => {
					let event = { reason: new Error(message), prevented: false, preventDefault() { this.prevented = true; } };
					Zotero.Connector_Browser._onUnhandledRejection(event);
					return [message, event.prevented];
				});
			});
			assert.deepEqual(prevented, [
				['No tab with id: 257314871.', true],
				['Something else went wrong', false],
			]);
		});

		it('does not fail a toolbar button change, and logs nothing', async function () {
			let outcome = await background(async function () {
				let logged = sinon.stub(Zotero, 'logError');
				try {
					let gone = 987654321;
					let results = [
						await Zotero.Connector_Browser._action('setIcon', { tabId: gone, path: 'images/toolbar/offprint.png' }),
						await Zotero.Connector_Browser._action('setTitle', { tabId: gone, title: 'x' }),
						await Zotero.Connector_Browser._action('setBadgeText', { tabId: gone, text: '1' }),
						await Zotero.Connector_Browser._action('enable', gone),
						await Zotero.Connector_Browser._action('disable', gone),
					];
					return { results, logged: logged.callCount };
				}
				finally {
					logged.restore();
				}
			});
			assert.deepEqual(outcome, { results: [null, null, null, null, null], logged: 0 });
		});

		it('logs a toolbar button change that fails for another reason', async function () {
			let logged = await background(async function () {
				let stub = sinon.stub(Zotero, 'logError');
				try {
					await Zotero.Connector_Browser._action('setIcon', { path: 'images/does-not-exist.png' });
					return stub.callCount;
				}
				finally {
					stub.restore();
				}
			});
			assert.equal(logged, 1);
		});

		it('is ignored when a PDF frame was reported for it', async function () {
			let outcome = await background(async function () {
				let seen = [];
				let listener = event => seen.push(event.reason.message);
				self.addEventListener('unhandledrejection', listener);
				let stub = sinon.stub(browser.tabs, 'get').rejects(new Error('No tab with id: 5.'));
				try {
					Zotero.Connector_Browser.onPDFFrame('https://example.com/a.pdf', 2, 5);
					await new Promise(resolve => setTimeout(resolve, 50));
					return seen;
				}
				finally {
					stub.restore();
					self.removeEventListener('unhandledrejection', listener);
				}
			});
			assert.deepEqual(outcome, []);
		});
	});

	describe('_ensurePageResponds', function () {
		// answers: what each ping gets, in order (false: no reply)
		const run = (answers, hasTab = true) => background(async function (answers, hasTab) {
			let cb = Zotero.Connector_Browser;
			let reloads = 0;
			let timeout = cb.PING_TIMEOUT;
			cb.PING_TIMEOUT = 20;
			let stubs = [
				sinon.stub(Zotero.Messaging, 'sendMessage').callsFake(async () => {
					let answer = answers.length ? answers.shift() : false;
					if (answer === 'throw') throw new Error('Receiving end does not exist');
					return answer || new Promise(() => {});
				}),
				sinon.stub(browser.tabs, 'reload').callsFake(async () => { reloads++; }),
				sinon.stub(browser.tabs, 'get').callsFake(async () => {
					if (!hasTab) throw new Error('No tab');
					return { id: 5, status: 'complete' };
				}),
				sinon.stub(cb, 'getTabInfo').returns({ translators: [{}] }),
			];
			try {
				return { ok: await cb._ensurePageResponds({ id: 5 }), reloads };
			}
			finally {
				cb.PING_TIMEOUT = timeout;
				stubs.forEach(stub => stub.restore());
			}
		}, answers, hasTab);

		it('leaves a page that answers alone', async function () {
			assert.deepEqual(await run([true]), { ok: true, reloads: 0 });
		});

		it('reloads a page whose content script is gone, then carries on', async function () {
			assert.deepEqual(await run(['throw', true]), { ok: true, reloads: 1 });
			assert.deepEqual(await run([false, false, true]), { ok: true, reloads: 1 });
		});

		it('gives up if the tab closes', async function () {
			assert.deepEqual(await run([false], false), { ok: false, reloads: 1 });
		});
	});

	describe('injectTranslationScripts', function () {
		// pings: whether the frame answers; present: whether the scripts are already in it
		const run = (frameId, pings, present) => background(async function (frameId, pings, present) {
			let cb = Zotero.Connector_Browser;
			let injected = 0;
			let stubs = [
				sinon.stub(Zotero.Messaging, 'sendMessage').resolves(pings),
				sinon.stub(cb, '_hasInjectedScripts').resolves(present),
				sinon.stub(cb, 'injectScripts').callsFake(async () => { injected++; }),
			];
			try {
				await cb.injectTranslationScripts({ id: 7, url: 'https://example.com/' }, frameId);
				return injected;
			}
			finally {
				stubs.forEach(stub => stub.restore());
			}
		}, frameId, pings, present);

		it('injects into a frame that has no scripts', async function () {
			assert.equal(await run(0, false, false), 1);
			assert.equal(await run(3, false, false), 1);
		});

		it('does not inject a second copy into a frame that has them', async function () {
			// The top frame answers
			assert.equal(await run(0, true, false), 0);
			// The scripts are there but did not answer: still loading, or cut off by a reload
			assert.equal(await run(0, false, true), 0);
			assert.equal(await run(3, true, true), 0);
		});
	});

	describe('isIncognito', function () {
		it('answers for a tab, and for a message that came from no tab', async function () {
			let answers = await background(function () {
				let cb = Zotero.Connector_Browser;
				return [cb.isIncognito({ incognito: true }), cb.isIncognito({ incognito: false }), cb.isIncognito(undefined)];
			});
			assert.deepEqual(answers, [true, false, false]);
		});
	});

	describe('onPDFFrame', function() {
		it('sets icon to PDF if no translators present', async function () {
			try {
				let bgPromise = background(function() {
					Zotero.Prefs.set('firstUse', false);
					let stub = sinon.stub(Zotero.Connector_Browser, '_showPDFIcon');
					var deferred = Zotero.Promise.defer();
					stub.callsFake(deferred.resolve);
					
					// Independent of the online status of Zotero client we need to observe content types
					// to trigger the onPDFFrame icon, but don't want to affect the already attached
					// observer state, so we generate a custom function to work with
					let customObserver = details => Zotero.ContentTypeHandler.onHeadersReceived(details);
					Zotero.WebRequestIntercept.addListener('headersReceived', customObserver);
					deferred.promise.then(() => Zotero.WebRequestIntercept.removeListener('headersReceived', customObserver));
					return deferred.promise;
				});
				const url = getExtensionURL('test/data/framePDF.html');
				await tab.init(url);
				await bgPromise;
	
				let result = await background(() => {
					return Zotero.Connector_Browser._showPDFIcon.called;
				});
				assert.isTrue(result);
			} finally {
				await background(function() {
					Zotero.Connector_Browser._showPDFIcon.restore()
				});
				if (tab.tabId) {
					await tab.close();
				}
			}
		});
	});
});