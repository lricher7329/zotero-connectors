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

import { Tab, background, getExtensionURL, delay } from '../support/utils.mjs';

describe('Preferences', function() {
	var tab = new Tab();
	
	before(async function () {
		await tab.init(getExtensionURL('preferences/preferences.html'));
		await delay(200);
	});
	
	after(async function () {
		await tab.close();
	});
	
	describe('General', function() {
		describe('Card on Article Pages', function () {
			it('shows the card settings and clears the hidden sites', async function () {
				await background(async function () {
					await Zotero.Prefs.set('panel.hiddenHosts', ['example.org', 'example.com']);
					await Zotero.Prefs.set('panel.steadyIcon', true);
				});
				await tab.navigate(getExtensionURL('preferences/preferences.html'));
				await delay(400);
				let read = () => tab.runInPage(function () {
					let button = document.getElementById('general-button-panel-show-everywhere');
					return {
						enabled: document.getElementById('general-checkbox-panel-enabled').checked,
						steady: document.getElementById('general-checkbox-panel-steadyIcon').checked,
						hidden: document.getElementById('general-panel-hidden-count').textContent,
						button: button.style.display != 'none',
					};
				});
				assert.deepEqual(await read(), {
					enabled: true, steady: true,
					hidden: 'The card is hidden on 2 site(s): example.org, example.com', button: true,
				});
				await tab.runInPage(function () {
					document.getElementById('general-button-panel-show-everywhere').click();
					document.getElementById('general-checkbox-panel-steadyIcon').click();
				});
				await delay(200);
				assert.deepEqual(await read(), {
					enabled: true, steady: false, hidden: 'The card is not hidden on any site.', button: false,
				});
				let prefs = await background(async function () {
					let result = [await Zotero.Prefs.getAsync('panel.hiddenHosts'), await Zotero.Prefs.getAsync('panel.steadyIcon')];
					await Zotero.Prefs.set('panel.steadyIcon', true);
					return result;
				});
				assert.deepEqual(prefs, [[], false]);
			});
		});

		describe('Zotero Status', function() {
			before(async function () {
				await background(function() {
					sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(true);
				});
			});
		
			beforeEach(async function () {
				await background(function() {
					Zotero.Connector.checkIsOnline.reset();
				});	
			});
			
			after(async function () {
				await background(function() {
					Zotero.Connector.checkIsOnline.restore();
				});	
			});
			
			function clickAndReturnStatus() {
				return tab.run(function() {
					var spy = sinon.spy(Zotero.Connector, 'checkIsOnline');
					document.querySelector('input[value="Update Status"]').click();
					return spy.lastCall.returnValue.then(function() {
						spy.restore();
						return document.querySelector('#client-status p').textContent;
					});
				});	
			}
			
			it('shows Zotero as available after clicking "Update Status" when Zotero is available', async function () {
				await background(function() {
					Zotero.Connector.checkIsOnline.resolves(true);
				});	
				let status = await clickAndReturnStatus();
				assert.include(status, 'currently available');
			});
			
			it('shows Zotero as unavailable after clicking "Update Status" when Zotero is not available', async function () {
				await background(function() {
					Zotero.Connector.checkIsOnline.resolves(false);
				});	
				let status = await clickAndReturnStatus();
				assert.include(status, 'currently unavailable');
			});
		});
	});
	
	describe('Advanced', function() {	
		/**
		 * Clicks a report button and says what was copied, what was shown and what was sent
		 */
		function copyReport(buttonID) {
			return tab.run(async function (buttonID) {
				let copied = null;
				let request = sinon.stub(Zotero.HTTP, 'request').resolves({ responseText: '' });
				let write = sinon.stub(navigator.clipboard, 'writeText').callsFake(async (text) => {
					copied = text;
				});
				let deferred = Zotero.Promise.defer();
				let confirm = sinon.stub(Zotero.ModalPrompt, 'confirm').callsFake((config) => {
					deferred.resolve(config);
					return { button: 0 };
				});
				try {
					document.getElementById(buttonID).click();
					let config = await deferred.promise;
					return { copied, message: config.message, requests: request.callCount };
				}
				finally {
					request.restore();
					write.restore();
					confirm.restore();
				}
			}, buttonID);
		}

		it('copies an error report and sends nothing to zotero.org', async function () {
			let { copied, message, requests } = await copyReport('advanced-button-report-errors');
			assert.include(copied, '"userAgent"');
			assert.include(message, 'copied to the clipboard');
			assert.include(message, 'not sent to Zotero');
			assert.equal(requests, 0);
		});

		it('copies a debug log and sends nothing to zotero.org', async function () {
			var testDebugLine = 'testDebugLine';
			await tab.run(function(testDebugLine) {
				document.getElementById('advanced-checkbox-enable-logging').click();
				Zotero.debug(testDebugLine);
				return Zotero_Preferences.refreshData();
			}, testDebugLine);
			let { copied, message, requests } = await copyReport('advanced-button-submit-output');
			await tab.run(function () {
				document.getElementById('advanced-checkbox-enable-logging').click();
				document.getElementById('advanced-button-clear-output').click();
			});
			assert.include(copied, testDebugLine);
			assert.include(message, 'copied to the clipboard');
			assert.equal(requests, 0);
		});

		it('has no setting for reporting broken translators to zotero.org', async function () {
			let checkbox = await tab.run(() => !!document.getElementById('advanced-checkbox-report-translator-failure'));
			assert.isFalse(checkbox);
		});

		it('refuses to send any report to zotero.org, and nothing else', async function () {
			let results = await background(async function () {
				let is = Zotero.HTTP.isZoteroReport;
				let refused = await Zotero.HTTP.request(
					'POST', ZOTERO_CONFIG.REPOSITORY_URL + 'report', { body: 'id=1' }
				).then(() => null, e => e.message);
				return {
					refused,
					report: [
						is('POST', 'https://repo.zotero.org/repo/report'),
						is('post', 'https://repo.zotero.org/repo/report?debug=1'),
						is('POST', 'https://www.zotero.org/repo/report'),
					],
					other: [
						is('GET', 'https://repo.zotero.org/repo/report'),
						is('POST', 'https://repo.zotero.org/repo/metadata?version=1'),
						is('GET', 'https://repo.zotero.org/settings'),
						is('POST', 'https://example.org/repo/report'),
						is('POST', 'http://127.0.0.1:23119/connector/saveItems'),
						is('POST', 'not a url'),
					],
				};
			});
			assert.include(results.refused, 'does not send reports');
			assert.deepEqual(results.report, [true, true, true]);
			assert.deepEqual(results.other, [false, false, false, false, false, false]);
		});
	});
});