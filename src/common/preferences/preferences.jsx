/*
    ***** BEGIN LICENSE BLOCK *****
    
    Copyright © 2011 Center for History and New Media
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


/**
 * Sets or removes the "disabled" attribute on an element.
 */
function toggleDisabled(element, status) {
	if(status) {
		element.setAttribute("disabled", "true");
	} else if(element.hasAttribute("disabled")) {
		element.removeAttribute("disabled");
	}
}

var Zotero_Preferences = {
	pane: {},
	content: {},
	visiblePaneName: null,
	init: async function() {
		Zotero.isPreferences = true;
		// Resolved once the pane's host-permission prompt has been dismissed (immediately on
		// browsers where no prompt is displayed)
		Zotero_Preferences.permissionsPromptDeferred = Zotero.Promise.defer();
		Zotero.Messaging.init();
		Zotero.Messaging.addMessageListener('confirm', props => Zotero.ModalPrompt.confirm(props));
		await Zotero.i18n.init();
		Zotero.i18n.translateFragment(document);

		await Zotero.Prefs.loadNamespace(['interceptKnownFileTypes', 'allowedInterceptHosts']);
		
		var panesDiv = document.getElementById("panes");
		var id;
		for(var i in panesDiv.childNodes) {
			var paneDiv = panesDiv.childNodes[i];
			id = paneDiv.id;
			if(id) {
				if(id.substr(0, 5) === "pane-") {
					var paneName = id.substr(5);
					Zotero_Preferences.pane[paneName] = paneDiv;
					Zotero_Preferences.content[paneName] = document.getElementById("content-"+paneName);
					paneDiv.addEventListener("click", Zotero_Preferences.onPaneClick, false);
				}
			}
		}
		
		let hashPane = window.location.hash && window.location.hash.substr(1);
		if (hashPane in Zotero_Preferences.pane) {
			Zotero_Preferences.selectPane(hashPane);
		} else {
			Zotero_Preferences.selectPane("general");
		}

		var checkboxes = document.querySelectorAll('[type="checkbox"][data-pref]');
		for (let checkbox of checkboxes) {
			checkbox.addEventListener('change', Zotero_Preferences.onPrefCheckboxChange);
			checkbox.checked = await Zotero.Prefs.getAsync(checkbox.dataset.pref);
		}		
		
		Zotero_Preferences.General.init();
		Zotero_Preferences.Advanced.init();

		Zotero.Prefs.loadNamespace(['proxies', 'proxyPDF']).then(function() {
			Zotero_Preferences.Proxies.init();
		});


		Zotero.initDeferred.resolve();
		Zotero.isInject = true;

		Zotero_Preferences.refreshData();
		window.setInterval(() => Zotero_Preferences.refreshData(), 1000);

		if (Zotero.isSafari) {
			// Let the initialized preferences pane render before displaying a modal over it.
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			try {
				// A single combined prompt covers missing localhost access and the all-hosts
				// recommendation. The client status check suppresses its own localhost prompt.
				await Zotero.HostPermissions.prompt({domains: ['127.0.0.1'], recommendAllHosts: true});
			}
			finally {
				Zotero_Preferences.permissionsPromptDeferred.resolve();
			}
		}
		else {
			Zotero_Preferences.permissionsPromptDeferred.resolve();
		}
	},

	/**
	 * Called when a pane is clicked.
	 */
	onPaneClick: function(e) {
		Zotero_Preferences.selectPane(e.currentTarget.id.substr(5));
	},
	
	onPrefCheckboxChange: function(event) {
		Zotero.Prefs.set(event.target.dataset.pref, event.target.checked);
	},
	
	/**
	 * Selects a pane.
	 */
	selectPane: function(paneName) {
		if(this.visiblePaneName === paneName) return;
		
		if(this.visiblePaneName) {
			this.pane[this.visiblePaneName].classList.toggle('selected', false);
			this.content[this.visiblePaneName].classList.toggle('selected', false);
		}
		
		this.visiblePaneName = paneName;

		this.pane[paneName].classList.toggle('selected', true);
		this.content[paneName].classList.toggle('selected', true);
	},
	
	/**
	 * Refreshes data that may have changed while the options window is open
	 */
	refreshData: function() {
		// get errors
		return Zotero.Errors.getErrors().then(function(errors) {
			if(errors.length) {
				document.getElementById('advanced-no-errors').style.display = "none";
				document.getElementById('advanced-have-errors').style.display = "block";
				document.getElementById('advanced-textarea-errors').textContent = errors.join("\n\n");
			}
			// get debug logging info
			return Zotero.Connector_Debug.count();
		}).then(function(count) {
			document.getElementById('advanced-span-lines-logged').textContent
				= Zotero.getString('preferences_debugOutput_linesLogged', count);
			toggleDisabled(document.getElementById('advanced-button-view-output'), !count);
			toggleDisabled(document.getElementById('advanced-button-clear-output'), !count);
			toggleDisabled(document.getElementById('advanced-button-submit-output'), !count);
		});
	}
};

Zotero_Preferences.General = {
	/**
	 * Added to Zotero Connector on 2026-12-03: the sites where the card on article pages was
	 * hidden from its gear, and a button to show it on all of them again
	 */
	initPagePanel: async function () {
		let count = document.getElementById('general-panel-hidden-count');
		let button = document.getElementById('general-button-panel-show-everywhere');
		let show = (hosts) => {
			hosts = Array.isArray(hosts) ? hosts : [];
			count.textContent = hosts.length
				? Zotero.getString('preferences_pagePanel_hiddenCount', [hosts.length, hosts.join(', ')])
				: Zotero.getString('preferences_pagePanel_hiddenNone');
			button.style.display = hosts.length ? null : 'none';
		};
		button.onclick = function () {
			Zotero.Prefs.set('panel.hiddenHosts', []);
			show([]);
		};
		show(await Zotero.Prefs.getAsync('panel.hiddenHosts'));
	},

	init: function() {

		let elem = document.getElementById('intercept-and-import');
		elem.style.display = null;
		this.mimeTypeHandlingComponent = React.createElement(Zotero_Preferences.Components.MIMETypeHandling, null);
		ReactDOM.render(this.mimeTypeHandlingComponent, elem.querySelectorAll('.group-content')[0]);

		ReactDOM.render(React.createElement(Zotero_Preferences.Components.ClientStatus, null),
			document.getElementById("client-status"));
		document.getElementById("general-button-clear-credentials").onclick = Zotero_Preferences.General.clearCredentials;
		Zotero_Preferences.General.initPagePanel();

		Zotero.API.getUserInfo().then(Zotero_Preferences.General.updateAuthorization);

	},

	/**
	 * Updates the "Authorization" group based on a username
	 */
	updateAuthorization: function(userInfo) {
		document.getElementById('general-authorization-not-authorized').style.display = (userInfo ? 'none' : 'block');
		document.getElementById('general-authorization-authorized').style.display = (!userInfo ? 'none' : 'block');
		if(userInfo) {
			document.getElementById('general-authorization-authorized-message').textContent
					= Zotero.getString('preferences_onlineLibrary_authorized', [
						ZOTERO_CONFIG.CLIENT_NAME, userInfo.username
					]);
		}
	},

	/**
	 * Clears authorization
	 */
	clearCredentials: function() {
		Zotero.API.clearCredentials();
		Zotero_Preferences.General.updateAuthorization(null);
	},

	/**
	 * Opens the translator tester in a new window.
	 */
	openTranslatorTester: function() {
		window.open(Zotero.getExtensionURL("tools/testTranslators/testTranslators.html"), "translatorTester");
	}
};

Zotero_Preferences.Proxies = {
	init: function() {
		document.getElementById('pane-proxies').style.display = null;
		this.proxiesComponent = React.createElement(Zotero_Preferences.Components.ProxySettings, null);
		ReactDOM.render(this.proxiesComponent, document.getElementById('content-proxies'));
	}
};


Zotero_Preferences.Advanced = {
	init: function() {
		
		document.getElementById("advanced-checkbox-enable-logging").onchange =
			function() { Zotero.Debug.setStore(this.checked); };
		document.getElementById("advanced-checkbox-enable-at-startup").onchange =
			function() { Zotero.Prefs.set('debug.store', this.checked); };
		document.getElementById("advanced-button-view-output").onclick = Zotero_Preferences.Advanced.viewDebugOutput;
		document.getElementById("advanced-button-clear-output").onclick = Zotero_Preferences.Advanced.clearDebugOutput;
		document.getElementById("advanced-button-submit-output").onclick = Zotero_Preferences.Advanced.submitDebugOutput;
		document.getElementById("advanced-button-reset-translators").addEventListener('click', async (event) => { 
			event.target.value = Zotero.getString('preferences_translators_resetting');
			try {
				// Otherwise "Resetting translators..." flash-appears and it looks glitchy
				await Promise.all([Zotero.Promise.delay(1000), (async () => {
					await Zotero.Prefs.removeAllCachedTranslators();
					return Zotero.Translators.updateFromRemote(true)
				})()]);
				event.target.value = Zotero.getString('preferences_translators_updated');
			} catch (e) {
				event.target.value = Zotero.getString('preferences_translators_updateFailed');
			}
		});
		document.getElementById("advanced-button-report-errors").onclick = Zotero_Preferences.Advanced.submitErrors;

		const googleDocsEnabledCheckbox = document.getElementById("advanced-checkbox-google-docs-enabled");
		function onGoogleDocsEnabledChange() {
			let inputs = document.querySelectorAll('#advanced-google-docs-subprefs input');
			inputs.forEach(input => input.disabled = !googleDocsEnabledCheckbox.checked);
		}
		googleDocsEnabledCheckbox.addEventListener('change', onGoogleDocsEnabledChange);
		setTimeout(() => onGoogleDocsEnabledChange.call(googleDocsEnabledCheckbox), 20);


		var openTranslatorTesterButton = document.getElementById("advanced-button-open-translator-tester");
		if (openTranslatorTesterButton) openTranslatorTesterButton.onclick = Zotero_Preferences.General.openTranslatorTester;
		var testRunnerButton = document.getElementById("advanced-button-open-test-runner");
		if (testRunnerButton) testRunnerButton.onclick = function() {
			Zotero.Connector_Browser.openTab(Zotero.getExtensionURL(`test/test.html`));
		};
		document.getElementById("advanced-button-config-editor").onclick = function() {
			let msg = "Changing these advanced settings can be harmful to the stability, security, "
				+ "and performance of the browser and the Zotero Connector. You should only "
				+ "proceed if you are sure of what you are doing.";
			if (confirm(msg)) {
				Zotero.Connector_Browser.openConfigEditor();
			}
		};
		
		// get preference values
		Zotero.Connector_Debug.storing(function(status) {
			document.getElementById('advanced-checkbox-enable-logging').checked = !!status;
		});
		Zotero.Prefs.getAsync("debug.store").then(function(status) {
			document.getElementById('advanced-checkbox-enable-at-startup').checked = !!status;
		});
	},
		
	/**
	 * Opens a new window to view debug output.
	 */
	viewDebugOutput: function() {
		Zotero.Connector_Debug.get(function(log) {
			var textarea = document.getElementById("advanced-textarea-debug");
			textarea.textContent = log;
			textarea.style.display = "";
		});
	},

	/**
	 * Clears stored debug output.
	 */
	clearDebugOutput: function() {
		Zotero.Debug.clear();
		Zotero_Preferences.refreshData();
		var textarea = document.getElementById("advanced-textarea-debug");
		textarea.style.display = 'none';
	},

	/**
	 * Puts a report on the clipboard and says so. Reports aren't sent to zotero.org from
	 * this modified version (changed from Zotero Connector on 2026-12-03).
	 *
	 * @param {HTMLElement} button
	 * @param {Function} getReport - Returns the report's text
	 */
	_copyReport: async function (button, getReport) {
		toggleDisabled(button, true);

		// We have to request permissions within a user gesture (even though we use this in Zotero.getSystemInfo())
		// Safari doesn't support the management permission
		if (!Zotero.isDebug && !Zotero.isSafari) {
			try {
				await browser.permissions.request({permissions: ['management']});
			} catch (e) {
				Zotero.debug(`Management permission request failed: ${e.message || e}`);
			}
		}

		try {
			let report = await getReport();
			await navigator.clipboard.writeText(report);
			await Zotero.ModalPrompt.confirm({
				message: Zotero.getString('reports_copied').replace(/\n/g, '<br/>'),
				button1Text: Zotero.getString('general_ok'),
				button2Text: "",
			});
		}
		catch (e) {
			alert(Zotero.getString("reports_copy_failed", e.message));
		}
		finally {
			toggleDisabled(button, false);
		}
	},

	/**
	 * Copies the debug output, with the errors and system information
	 */
	submitDebugOutput: function () {
		return Zotero_Preferences.Advanced._copyReport(
			document.getElementById('advanced-button-submit-output'),
			() => Zotero.Connector_Debug.getReport()
		);
	},

	/**
	 * Copies the error report
	 */
	submitErrors: function () {
		return Zotero_Preferences.Advanced._copyReport(
			document.getElementById('advanced-button-report-errors'),
			() => Zotero.Errors.getErrorReport()
		);
	}
};

Zotero_Preferences.Components = {};

Zotero_Preferences.Components.ClientStatus = class ClientStatus extends React.Component {
	constructor(props) {
		super(props);
		this.state = {
			available: false
		};
		
		this.checkStatus = this.checkStatus.bind(this);
		// Run the initial status check only after the pane's host-permission prompt has been
		// dismissed, so the request cannot trigger Safari's native permission dialog while the
		// explanation is still displayed
		Zotero_Preferences.permissionsPromptDeferred.promise.then(this.checkStatus);
	}
	
	checkStatus() {
		// The preferences pane explains missing localhost access in its combined permission
		// prompt, so don't show another one here. The request itself still triggers Safari's
		// native permission dialog where possible.
		return Zotero.Connector.checkIsOnline({active: true, permissionPromptShown: true}).then(function(status) {
			this.setState({available: status});
		}.bind(this));
	}
	
	render() {
		let status = this.state.available
			? Zotero.getString('preferences_zoteroStatus_available', ZOTERO_CONFIG.CLIENT_NAME)
			: Zotero.getString('preferences_zoteroStatus_unavailable',
				[ZOTERO_CONFIG.CLIENT_NAME,
					'https://www.zotero.org/support/kb/connector_zotero_unavailable']);
		return (<div>
			<p dangerouslySetInnerHTML={{__html: status}}/>
			<p><input type="button" value={Zotero.getString('preferences_zoteroStatus_update')} onClick={this.checkStatus}/></p>
		</div>)
	}
};


Zotero_Preferences.Components.ProxySettings = class ProxySettings extends React.Component {
	constructor(props) {
		super(props);
		this.state = {
			transparent: Zotero.Prefs.get('proxies.transparent')
		};
		
		this.handleTransparentChange = this.handleTransparentChange.bind(this);
	}

	handleTransparentChange(transparent) {
		this.setState({transparent});
	}

	render() {
		return (
			<div>
				<div className="group">
					<div className="group-title">{Zotero.getString('preferences_proxySettings')}</div>
					<div className="group-content">
						<p dangerouslySetInnerHTML={{__html: Zotero.getString(
							'preferences_proxySettings_description',
							[ZOTERO_CONFIG.CLIENT_NAME,
								'https://www.zotero.org/support/connector_preferences#proxies'])
						}}/>
						<Zotero_Preferences.Components.ProxyPreferences onTransparentChange={this.handleTransparentChange}/>
					</div>
				</div>
				<div className="group">
					<label className="group-title" htmlFor="proxies-proxy-select">{Zotero.getString('preferences_proxySettings_configured')}</label>
					<div className="group-content">
						<Zotero_Preferences.Components.Proxies transparent={this.state.transparent}/>
					</div>
				</div>
				<div className="group">
					<div className="group-title">{Zotero.getString('preferences_proxyPDF')}</div>
					<div className="group-content">
						<Zotero_Preferences.Components.ProxyPDFPreferences/>
					</div>
				</div>
			</div>
		)
	}
};

/**
 * Settings for fetching publisher PDFs through the institutional proxy when the saved page
 * (e.g., a PubMed record) doesn't offer one. Not part of Zotero Connector; added 2026-12-02.
 */
Zotero_Preferences.Components.ProxyPDFPreferences = class ProxyPDFPreferences extends React.Component {
	constructor(props) {
		super(props);
		this.state = {
			enabled: Zotero.Prefs.get('proxyPDF.enabled'),
			loginURL: Zotero.Prefs.get('proxyPDF.loginURL') || '',
			dailyMax: Zotero.Prefs.get('proxyPDF.queue.dailyMax'),
			// The proxy session, as Zotero.ProxyPDF.checkSession gives it, or 'checking'
			session: 'checking',
			// { since, until } while the PDF queue waits for a sign-in
			hold: null,
		};
		this.handleEnabledChange = this.handleEnabledChange.bind(this);
		this.handleLoginURLChange = this.handleLoginURLChange.bind(this);
		this.handleDailyMaxChange = this.handleDailyMaxChange.bind(this);
		this.checkSignIn = this.checkSignIn.bind(this);
		this.handleSignIn = this.handleSignIn.bind(this);
		this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
	}
	
	componentDidMount() {
		this.checkSignIn();
		// Coming back to this tab from the sign-in page
		document.addEventListener('visibilitychange', this.handleVisibilityChange);
	}
	
	componentWillUnmount() {
		this.unmounted = true;
		document.removeEventListener('visibilitychange', this.handleVisibilityChange);
	}
	
	handleVisibilityChange() {
		if (!document.hidden) this.checkSignIn();
	}
	
	/**
	 * Ask the proxy whether it has a session for this browser (one request to its sign-in
	 * page, made by the background). Added 2026-12-09.
	 */
	async checkSignIn() {
		let status = null;
		try {
			status = await Zotero.ProxyPDF.getSignInStatus();
		}
		catch (e) {}
		if (this.unmounted) return;
		this.setState({
			session: (status && status.state) || 'unknown',
			hold: (status && status.hold) || null,
		});
	}
	
	// The library's own page, in a new tab. The sign-in itself is the user's.
	async handleSignIn() {
		await Zotero.ProxyPDF.openSignIn();
	}
	
	// The most the queue will fetch in a day. The pace (one a minute) and the pause after
	// repeated refusals are not offered here.
	static get DAILY_MAX_LIMIT() { return 500; }
	
	handleDailyMaxChange(event) {
		let dailyMax = parseInt(event.target.value);
		if (!Number.isInteger(dailyMax)) return;
		dailyMax = Math.min(Math.max(dailyMax, 1), ProxyPDFPreferences.DAILY_MAX_LIMIT);
		this.setState({ dailyMax });
		Zotero.Prefs.set('proxyPDF.queue.dailyMax', dailyMax);
	}
	
	handleEnabledChange(event) {
		let enabled = event.target.checked;
		this.setState({ enabled });
		Zotero.Prefs.set('proxyPDF.enabled', enabled);
		// Sent after the change, so the background answers for the new setting
		this.checkSignIn();
	}
	
	handleLoginURLChange(event) {
		let loginURL = event.target.value.trim();
		this.setState({ loginURL });
		Zotero.Prefs.set('proxyPDF.loginURL', loginURL);
	}
	
	render() {
		let invalid = this.state.loginURL && !/^https:\/\/[^/]+\/\S*$/.test(this.state.loginURL);
		return (
			<div>
				<p>{Zotero.getString('preferences_proxyPDF_description')}</p>
				<p>
					<label><input type="checkbox" id="proxyPDF-enabled" onChange={this.handleEnabledChange} defaultChecked={this.state.enabled}/>&nbsp;{Zotero.getString('preferences_proxyPDF_enabled')}</label>
				</p>
				<p>
					<label htmlFor="proxyPDF-loginURL">{Zotero.getString('preferences_proxyPDF_loginURL')}</label><br/>
					<input type="text" id="proxyPDF-loginURL" style={{width: "100%"}} disabled={!this.state.enabled}
						placeholder="https://login.proxy.example.edu/login?url="
						defaultValue={this.state.loginURL} onChange={this.handleLoginURLChange} onBlur={this.checkSignIn}/>
				</p>
				{invalid && <p style={{color: "red"}}>{Zotero.getString('preferences_proxyPDF_loginURL_invalid')}</p>}
				<p id="proxyPDF-signIn">
					<b id="proxyPDF-signIn-state" data-state={this.state.session}>{Zotero.getString('proxySignIn_state_' + this.state.session)}</b>
					{this.state.hold && <span id="proxyPDF-signIn-hold"><br/>{Zotero.getString('preferences_proxyPDF_signIn_hold',
						new Date(this.state.hold.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</span>}
					<br/>
					<input type="button" id="proxyPDF-signIn-button" value={Zotero.getString('proxySignIn_action')}
						disabled={this.state.session == 'notConfigured'} onClick={this.handleSignIn}/>&nbsp;
					<input type="button" id="proxyPDF-signIn-check" value={Zotero.getString('preferences_proxyPDF_signIn_check')}
						disabled={this.state.session == 'notConfigured'} onClick={this.checkSignIn}/>
					<br/><span style={{opacity: 0.7}}>{Zotero.getString('preferences_proxyPDF_signIn_note')}</span>
				</p>
				<p>
					<label htmlFor="proxyPDF-dailyMax">{Zotero.getString('preferences_proxyPDF_dailyMax')}</label>&nbsp;
					<input type="number" id="proxyPDF-dailyMax" style={{width: "5em"}} disabled={!this.state.enabled}
						min="1" max={ProxyPDFPreferences.DAILY_MAX_LIMIT} step="1"
						defaultValue={this.state.dailyMax} onChange={this.handleDailyMaxChange}/>
					<br/><span style={{opacity: 0.7}}>{Zotero.getString('preferences_proxyPDF_dailyMax_note')}</span>
				</p>
				<Zotero_Preferences.Components.PDFQueueDestination disabled={!this.state.enabled}/>
			</div>
		);
	}
};


/**
 * Whose PDF queue is worked, Zotero's or that of a Docs server, and the sign-in to the latter.
 * Not part of Zotero Connector; added 2026-12-17.
 */
Zotero_Preferences.Components.PDFQueueDestination = class PDFQueueDestination extends React.Component {
	constructor(props) {
		super(props);
		this.state = {
			destination: Zotero.Prefs.get('proxyPDF.queue.destination'),
			address: '',
			// As Zotero.PDFQueueDocs.getStatus gives it; null until it has
			docs: null,
			signingIn: false,
		};
		this.handleDestinationChange = this.handleDestinationChange.bind(this);
		this.handleSignIn = this.handleSignIn.bind(this);
		this.handleSignOut = this.handleSignOut.bind(this);
	}
	
	async componentDidMount() {
		let docs = await Zotero.PDFQueueDocs.getStatus();
		if (!this.unmounted) this.setState({ docs, address: this.state.address || docs.origin });
	}
	
	componentWillUnmount() {
		this.unmounted = true;
	}
	
	handleDestinationChange(event) {
		let destination = event.target.value;
		this.setState({ destination });
		Zotero.Prefs.set('proxyPDF.queue.destination', destination);
	}
	
	async handleSignIn() {
		this.setState({ signingIn: true });
		let docs = null;
		try {
			docs = await Zotero.PDFQueueDocs.signIn(this.state.address);
		}
		catch (e) {
			docs = Object.assign(await Zotero.PDFQueueDocs.getStatus(),
				{ problem: Zotero.getString('preferences_pdfQueue_docs_unfinished') });
		}
		if (!this.unmounted) this.setState({ docs, signingIn: false });
	}
	
	async handleSignOut() {
		let docs = await Zotero.PDFQueueDocs.signOut();
		if (!this.unmounted) this.setState({ docs });
	}
	
	renderDocs() {
		let { docs, signingIn, address } = this.state;
		let state = signingIn
			? Zotero.getString('preferences_pdfQueue_docs_signingIn')
			: docs.signedIn
				? Zotero.getString('preferences_pdfQueue_docs_signedIn', docs.origin)
				: Zotero.getString('preferences_pdfQueue_docs_signedOut');
		return (
			<div id="pdfQueue-docs">
				<p>
					<label htmlFor="pdfQueue-docs-address">{Zotero.getString('preferences_pdfQueue_docs_address')}</label><br/>
					<input type="text" id="pdfQueue-docs-address" style={{width: "100%"}} placeholder="https://docs.example.edu"
						disabled={signingIn || docs.signedIn} value={address}
						onChange={event => this.setState({ address: event.target.value })}/>
				</p>
				<p>
					<b id="pdfQueue-docs-state" role="status">{state}</b>
					{!signingIn && docs.problem && <span id="pdfQueue-docs-problem" style={{color: "red"}}><br/>{docs.problem}</span>}
					<br/>
					{docs.signedIn
						? <input type="button" id="pdfQueue-docs-signOut" value={Zotero.getString('preferences_pdfQueue_docs_signOut')}
							onClick={this.handleSignOut}/>
						: <input type="button" id="pdfQueue-docs-signIn" value={Zotero.getString('preferences_pdfQueue_docs_signIn')}
							disabled={signingIn || !address.trim()} onClick={this.handleSignIn}/>}
					<br/><span style={{opacity: 0.7}}>{Zotero.getString('preferences_pdfQueue_docs_note')}</span>
				</p>
			</div>
		);
	}
	
	render() {
		let { destination, docs } = this.state;
		return (
			<div>
				<p>
					<label htmlFor="pdfQueue-destination">{Zotero.getString('preferences_pdfQueue_destination')}</label>&nbsp;
					<select id="pdfQueue-destination" disabled={this.props.disabled} value={destination}
						onChange={this.handleDestinationChange}>
						<option value="zotero">{Zotero.getString('preferences_pdfQueue_destination_zotero')}</option>
						<option value="docs">{Zotero.getString('preferences_pdfQueue_destination_docs')}</option>
					</select>
					<br/><span style={{opacity: 0.7}}>{Zotero.getString('preferences_pdfQueue_destination_note')}</span>
				</p>
				{destination == 'docs' && docs && this.renderDocs()}
			</div>
		);
	}
};


Zotero_Preferences.Components.ProxyPreferences = class ProxyPreferences extends React.Component {
	constructor(props) {
		super(props);
		let state = {};
		let settings = ['transparent', 'autoRecognize', 'showRedirectNotification',
			 'disableByDomain', 'disableByDomainString', 'loopPreventionTimestamp'];
		for (let setting of settings) {
			state[setting] = Zotero.Prefs.get('proxies.'+setting);
		}
		this.state = state;
		
		this.handleCheckboxChange = this.handleCheckboxChange.bind(this);
		this.handleTextInputChange = this.handleTextInputChange.bind(this);
	}
	
	handleCheckboxChange(event) {
		this.updateState(event.target.name, event.target.checked);
	}
	
	handleTextInputChange(event) {
		this.updateState(event.target.name, event.target.value);
	}
	
	reenableProxyRedirection = () => {
		Zotero.Proxies.toggleRedirectLoopPrevention(false);
		this.setState({ loopPreventionTimestamp: 0 });
	}
	
	updateState(name, value) {
		let newState = {};
		newState[name] = value;
		this.setState(newState);
		Zotero.Prefs.set('proxies.'+name, value);
		// Refresh prefs in the background page
		Zotero.Proxies.loadPrefs();
		if (name === 'transparent') {
			this.props.onTransparentChange(value);
		}
	}
	
	render() {
		let autoRecognise = <label><input type="checkbox" disabled={!this.state.transparent} onChange={this.handleCheckboxChange} name="autoRecognize" defaultChecked={this.state.autoRecognize}/>&nbsp;{Zotero.getString('preferences_proxySettings_autoRecognize')}</label>;
		let redirectLoopPrevention = ''
		if (this.state.loopPreventionTimestamp > Date.now() && this.state.transparent) {
			redirectLoopPrevention = (
				<div className="group">
					<b>{Zotero.getString('preferences_proxySettings_redirectLoop', ZOTERO_CONFIG.CLIENT_NAME)}</b> <input type="button" onClick={this.reenableProxyRedirection} value={Zotero.getString('preferences_proxySettings_reenable')}/>
				</div>
			)
		}
		return (
			<div>
				{redirectLoopPrevention}
				<div>
					<label><input type="checkbox" name="transparent" onChange={this.handleCheckboxChange} defaultChecked={this.state.transparent}/>&nbsp;{Zotero.getString('preferences_proxySettings_enable')}</label>
					<div style={{marginLeft: "1em"}}>
						<label><input type="checkbox" disabled={!this.state.transparent} onChange={this.handleCheckboxChange} name="showRedirectNotification" defaultChecked={this.state.showRedirectNotification}/>&nbsp;{Zotero.getString('preferences_proxySettings_showRedirectNotification')}</label>
						<br/>
						{autoRecognise}
						<p>
							<label><input type="checkbox" disabled={!this.state.transparent} onChange={this.handleCheckboxChange} name="disableByDomain" defaultChecked={this.state.disableByDomain}/>&nbsp;{Zotero.getString('preferences_proxySettings_disableByDomain', ZOTERO_CONFIG.CLIENT_NAME)}</label>
							<br/>
							<input style={{marginTop: "0.5em", marginLeft: "1.5em"}} type="text" onChange={this.handleTextInputChange} disabled={!this.state.transparent || !this.state.disableByDomain} name="disableByDomainString" defaultValue={this.state.disableByDomainString}/>
						</p>
					</div>
				</div>
			</div>
		);
	}
};


Zotero_Preferences.Components.ProxyDetails = function ProxyDetails(props) {
	const { transparent, proxy, onProxyChange } = props;

	if (!transparent || !proxy) {
		return "";
	}

	const [toProxyScheme, setToProxyScheme] = React.useState(proxy.toProxyScheme);
	const [toProperScheme, setToProperScheme] = React.useState(proxy.toProperScheme);
	const [hosts, setHosts] = React.useState(proxy.hosts);
	const [currentHostIdx, setCurrentHostIdx] = React.useState(-1);
	const [autoAssociate, setAutoAssociate] = React.useState(proxy.autoAssociate);
	const [isOpenAthens, setIsOpenAthens] = React.useState(proxy.type === 'openathens');
	const [error, setError] = React.useState(null);

	const hostInputRef = React.useRef(null);
	const toProxyInputRef = React.useRef(null);
	const debouncedSetError = React.useRef(
		Zotero.Utilities.debounce(setError, 500)
	).current;

	React.useEffect(() => {
		setToProxyScheme(proxy.toProxyScheme);
		setToProperScheme(proxy.toProperScheme);
		setHosts(proxy.hosts);
		setCurrentHostIdx(-1);
		setAutoAssociate(proxy.autoAssociate);
		setIsOpenAthens(proxy.type === 'openathens');
	}, [proxy?.id]);

	React.useLayoutEffect(() => {
		// Focus the toProxyScheme input if proxy is new
		toProxyScheme.includes('example.com') && toProxyInputRef.current?.focus();
	}, [toProxyScheme])

	React.useLayoutEffect(() => {
		// Focus the host input if host is new
		hosts[currentHostIdx]?.length === 0 && hostInputRef.current?.focus();
	}, [currentHostIdx])

	React.useEffect(() => {
		(async () => {
			let updatedProxy = Object.assign(
				{},
				proxy,
				{
					toProxyScheme: toProxyScheme,
					toProperScheme: toProperScheme,
					hosts: hosts.filter(h => h.length),
					autoAssociate: autoAssociate
				}
			);
			if (isOpenAthens) {
				updatedProxy.type = 'openathens';
			} else {
				delete updatedProxy.type;
			}
			let error = await Zotero.Proxies.validate(updatedProxy);
			if (error?.[0] === "proxy_validate_schemeUnmodified") error = null;

			// Debounce showing errors, but clear them immediately when valid
			if (error) {
				debouncedSetError(error);
			} else {
				// But we still need to call it, otherwise the debounced function with the error
				// is called after the timeout
				debouncedSetError(null);
				setError(null);
			}
			if (error?.[0] === "proxy_validate_hostProxyExists") {
				updatedProxy.hosts = updatedProxy.hosts.filter(h => h != error[1]);
			}
			else if (error) return;

			saveProxy(updatedProxy);
			onProxyChange(updatedProxy);
		})();
	}, [toProxyScheme, toProperScheme, hosts, autoAssociate, isOpenAthens])

	var multiHost = toProperScheme?.includes('%h') || toProxyScheme?.includes('%u');

	const saveProxy = React.useRef(
		Zotero.Utilities.debounce(Zotero.Proxies.save.bind(Zotero.Proxies), 200)
	).current;

	let disableRemoveHost = currentHostIdx == -1;

	function handleSchemeChange(event) {
		var value = event.target.value;
		var name = event.target.name;
		if (name == 'toProxyScheme') {
			setToProxyScheme(value);
		}
		else if (name == 'toProperScheme') {
			setToProperScheme(value);
		}
	}

	function handleOpenAthensDomainChange(event) {
		var domain = event.target.value;
		var newToProxyScheme = domain ? `https://go.openathens.net/redirector/${domain}?url=%u` : '';
		setToProxyScheme(newToProxyScheme);
	}

	function handleCheckboxChange(event) {
		var target = event.target;
		setAutoAssociate(target.checked);
		
	}

	function handleTypeChange(event) {
		var value = event.target.value;
		const isOpenAthens = value === 'openathens';
		setIsOpenAthens(isOpenAthens);
		if (isOpenAthens) {
			setToProxyScheme('https://go.openathens.net/redirector/?url=%u');
		} else {
			setToProxyScheme('https://www.example.com/login?qurl=%u');
		}
	}

	function handleHostSelectChange(event) {
		setCurrentHostIdx(event.target.value !== "" ? parseInt(event.target.value) : -1);
	}

	function handleAddHost() {
		setHosts(hosts.concat(['']));
		setCurrentHostIdx(hosts.length);
	}

	function handleRemoveHost() {
		setHosts(hosts.filter((h, i) => i != currentHostIdx));
		if (hosts.length - 1) {
			setCurrentHostIdx(Math.max(0, currentHostIdx - 1));
		}
		else {
			setCurrentHostIdx(-1);
		}
	}

	function handleHostnameChange(event) {
		var value = event.target.value;
		setHosts(hosts.map((h, i) => i == currentHostIdx ? value : h));
	}

	function getOpenAthensDomain() {
		if (!toProxyScheme) return '';
		var match = toProxyScheme.match(/\/redirector\/([^?]+)/);
		return match ? match[1] : '';
	}
	function _renderProxyInput() {
		return (
			<div className="proxy-grid">
				<label htmlFor="to-proxy-scheme-input">{Zotero.getString('preferences_proxySettings_loginURLScheme')}</label>
				<input id="to-proxy-scheme-input" style={{flexGrow: "1"}} type="text" name="toProxyScheme" onChange={handleSchemeChange} value={toProxyScheme || ""} ref={toProxyInputRef}/>
				<label htmlFor="to-proper-scheme-input">{Zotero.getString('preferences_proxySettings_proxiedURLScheme')}</label>
				<input id="to-proper-scheme-input" style={{flexGrow: "1"}} type="text" name="toProperScheme" onChange={handleSchemeChange} value={toProperScheme || ""}/>
			</div>
		)
	}

	function _renderOpenAthensInput() {
		return (
			<div className="proxy-grid">
				<label htmlFor="openathens-domain-input">{Zotero.getString('preferences_proxySettings_openAthensDomain')}</label>
				<input id="openathens-domain-input" style={{flexGrow: "1"}} type="text" name="openathensDomain" onChange={handleOpenAthensDomainChange} value={getOpenAthensDomain() || ""} placeholder="yourinstitution.ac.uk"/>
			</div>
		)
	}

	return (
		<div className="group" style={{marginTop: "10px"}}>
			<p>
				<label><input type="radio" name="proxyType" value="ezproxy" checked={!isOpenAthens} onChange={handleTypeChange}/>{Zotero.getString('preferences_proxySettings_urlRewritingProxy')}</label>
				<label><input type="radio" name="proxyType" value="openathens" checked={isOpenAthens} onChange={handleTypeChange}/>{Zotero.getString('preferences_proxySettings_openAthens')}</label>
			</p>

			{multiHost && !isOpenAthens &&
				<p>
					<label><input type="checkbox" name="autoAssociate" onChange={handleCheckboxChange} checked={autoAssociate}/>&nbsp;{Zotero.getString('preferences_proxySettings_autoAssociate')}</label>
				</p>
			}
			{isOpenAthens ? _renderOpenAthensInput() : _renderProxyInput()}

			{error && <p style={{color: "red"}}>{Zotero.getString(error[0], error.slice(1))}</p>}

			{!isOpenAthens &&
				<p>
					{Zotero.getString('preferences_proxySettings_variables')}<br/>
					{Zotero.getString('preferences_proxySettings_variableHost')}<br/>
					{Zotero.getString('preferences_proxySettings_variablePath')}<br/>
					{Zotero.getString('preferences_proxySettings_variableURL')}
				</p>
			}
			
			<div style={{display: "flex", flexDirection: "column", marginTop: "10px"}}>
				<label htmlFor="proxies-host-select">{Zotero.getString('preferences_proxySettings_hostnames')}</label>
				<select id="proxies-host-select" className="Preferences-Proxies-hostSelect" size="8" multiple
						value={[currentHostIdx != -1 ? currentHostIdx : '']}
						onChange={handleHostSelectChange}>
					{hosts.map((host, i) =>
						<option key={i} value={i}>{host}</option>)}
				</select>
				<p>
					<input style={{minWidth: "80px", marginRight: "10px"}} type="button" onClick={handleAddHost} value="+" aria-label={Zotero.getString('preferences_proxySettings_addHostname')}/>
					<input style={{minWidth: "80px", marginRight: "10px"}} type="button" onClick={handleRemoveHost} disabled={disableRemoveHost} value="-" aria-label={Zotero.getString('preferences_proxySettings_removeHostname')}/>
				</p>
				
				<p style={{display: currentHostIdx === -1 ? 'none' : 'flex'}}>
					<label>{Zotero.getString('preferences_proxySettings_hostname')}
						<input style={{flexGrow: '1'}}
							type="text"
							value={hosts[currentHostIdx] || ""}
							onChange={handleHostnameChange} ref={hostInputRef}/>
					</label>
				</p>
			</div>
		</div>
	);
};


Zotero_Preferences.Components.Proxies = function Proxies(props) {
	const [proxies, setProxies] = React.useState(() =>
		Zotero.Prefs.get('proxies.proxies').map((proxy) => {
			proxy.toProperScheme = proxy.toProperScheme || proxy.scheme;
			return proxy;
		})
	);
	const [currentProxyIdx, setCurrentProxyIdx] = React.useState(-1);

	function onProxyChange(updatedProxy) {
		setProxies((prev) => prev.map((p, i) => i == currentProxyIdx ? updatedProxy : p));
	}

	function handleProxySelectChange(event) {
		var target = event.target;
		setCurrentProxyIdx(proxies.findIndex(p => p.id == target.value));
	}

	function handleProxyAdd() {
		setProxies((prev) => prev.concat([{
			id: Date.now(),
			toProxyScheme: 'https://www.example.com/login?qurl=%u',
			toProperScheme: '%h.example.com/%p',
			autoAssociate: true,
			hosts: []
		}]));
		setCurrentProxyIdx(proxies.length);
	}

	function handleProxyRemove() {
		if (currentProxyIdx == -1 || !proxies[currentProxyIdx]) return;
		let proxyToRemove = proxies[currentProxyIdx];
		setProxies((prev) => prev.filter((p, i) => i != currentProxyIdx));
		setCurrentProxyIdx(proxies.length > 1 ? Math.max(0, currentProxyIdx - 1) : -1);
		Zotero.Proxies.remove(proxyToRemove);
	}

	let canRemoveProxy = currentProxyIdx != -1 && !!proxies[currentProxyIdx];

	return (
		<div style={{display: "flex", flexDirection: "column"}}>
			<select id="proxies-proxy-select" className="Preferences-Proxies-proxySelect" size="8" multiple
					value={[canRemoveProxy ? proxies[currentProxyIdx].id : '']}
					onChange={handleProxySelectChange}
					disabled={!props.transparent}>
				{proxies.length && proxies.map((proxy, i) => {
					return <option key={i} value={proxy.id}>{proxy.toProxyScheme || proxy.toProperScheme}</option>;
				})}
			</select>
			<p style={{display: props.transparent ? null : 'none'}}>
				<input style={{minWidth: "80px", marginRight: "10px"}} type="button" onClick={handleProxyAdd} value="+" aria-label={Zotero.getString('preferences_proxySettings_addProxy')}/>
				<input style={{minWidth: "80px", marginRight: "10px"}} type="button" onClick={handleProxyRemove} disabled={!canRemoveProxy} value="-" aria-label={Zotero.getString('preferences_proxySettings_removeProxy')}/>
			</p>
			
			<Zotero_Preferences.Components.ProxyDetails
				transparent={props.transparent}
				proxy={proxies[currentProxyIdx]}
				onProxyChange={onProxyChange}
			/>
		</div>
	);
};


Zotero_Preferences.Components.MIMETypeHandling = class MIMETypeHandling extends React.Component {
	constructor(props) {
		super(props);
		this.state = {
			enabled: Zotero.Prefs.get('interceptKnownFileTypes'),
			hosts: Zotero.Prefs.get('allowedInterceptHosts'),
			currentHostIdx: -1
		};
		
		this.handleCheckboxChange = this.handleCheckboxChange.bind(this);
		this.handleSelectChange = this.handleSelectChange.bind(this);
		this.handleHostnameChange = this.handleHostnameChange.bind(this);
		this.handleHostRemove = this.handleHostRemove.bind(this);
	}

	componentWillMount() {
		this.updateHosts = Zotero.Utilities.debounce(this.updateHosts, 200);
	}
	
	handleCheckboxChange(event) {
		const isEnabled = event.target.checked;
		Zotero.Prefs.set('interceptKnownFileTypes', isEnabled);
		this.setState({enabled: isEnabled});
		if (isEnabled) {
			Zotero.ContentTypeHandler.enable();
		} else {
			Zotero.ContentTypeHandler.disable();
		}
	}
	
	handleSelectChange(event) {
		this.setState({
			currentHostIdx: event.target.value !== "" ? event.target.value : -1
		});
	}
	
	handleHostnameChange(event) {
		this.state.hosts[this.state.currentHostIdx] = event.target.value;
		this.updateHosts(this.state.hosts);
	}
	
	handleHostRemove() {
		this.setState((prevState) => {
			var newState = {
				hosts: [
					...prevState.hosts.slice(0, this.state.currentHostIdx),
					...prevState.hosts.slice(this.state.currentHostIdx + 1)
				],
				currentHostIdx: -1
			};
			this.updateHosts(newState.hosts)
			return newState;
		});
	}
	
	updateHosts(hosts) {
		this.setState({hosts});
		Zotero.Prefs.set('allowedInterceptHosts', hosts);
	}
	
	render() {
		var hosts;
		if (this.state.hosts.length) {
			hosts = this.state.hosts.map((h, i) => <option value={i} key={i}>{h}</option>);
		} else {
			hosts = null;
		}
		let hostname = '';
		if (this.state.currentHostIdx != -1) {
			hostname = <p style={{display: this.state.currentHostIdx === -1 ? 'none' : 'flex'}}>
				<label style={{alignSelf: 'center'}}>{Zotero.getString('preferences_proxySettings_hostname')} </label>
				<input style={{flexGrow: '1'}} type="text" defaultValue={this.state.hosts[this.state.currentHostIdx] || ''} onChange={this.handleHostnameChange}/>
			</p>
		}
		
		var disabled = this.state.currentHostIdx == -1;
		
		return (
			<div>
				<p>{Zotero.getString('preferences_fileImporting_clientRequired', ZOTERO_CONFIG.CLIENT_NAME)}</p>
				<p>
					<label><input type="checkbox" onChange={this.handleCheckboxChange} name="enabled" defaultChecked={this.state.enabled}/>&nbsp;{Zotero.getString('preferences_fileImporting_enable', ZOTERO_CONFIG.CLIENT_NAME)}</label>
				</p>
				<div style={{display: this.state.enabled ? 'flex' : 'none', flexDirection: "column", marginTop: "10px"}}>
					<label>{Zotero.getString('preferences_fileImporting_hostnames')}</label>
					<select className="Preferences-MIMETypeHandling-hostSelect" size="8" multiple
							value={this.state.currentHostIdx}
							onChange={this.handleSelectChange}>
						{hosts}
					</select>
					<p> <input style={{minWidth: "80px", marginRight: "10px"}} type="button" onClick={this.handleHostRemove} disabled={disabled} value={Zotero.getString('preferences_fileImporting_remove')}/> </p>
					{hostname}
				</div>

			</div>
		);
	}
};



// Customized built-in web component: <input is="shortcut-input">
class ShortcutInput extends HTMLInputElement {
	constructor() {
		super();
		this._connected = false;
		this._keys = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'];
	}

	async connectedCallback() {
		if (this._connected) return;
		this._connected = true;
		this.setAttribute('autocomplete', 'off');
		this.setAttribute('spellcheck', 'false');
		this.addEventListener('keydown', this._handleKeyDown);
		this.addEventListener('blur', this._handleBlur);
		await Zotero.initDeferred.promise;
		await this._updateFromPref();
	}

	disconnectedCallback() {
		this.removeEventListener('keydown', this._handleKeyDown);
		this.removeEventListener('blur', this._handleBlur);
		this._connected = false;
	}

	get _prefName() {
		return this.dataset.pref;
	}

	async _updateFromPref() {
		let modifiers = await Zotero.Prefs.getAsync(this._prefName) || {};
		this.value = Zotero.Utilities.Connector.kbEventToShortcutString(modifiers);
		this.classList.remove('invalid');
	}

	_handleKeyDown = async (e) => {
		if (e.key == 'Tab') return;
		e.preventDefault();
		let modifiers = {};
		let invalid = false;
		for (let key of this._keys) {
			modifiers[key] = e[key];
		}
		if (e.key.length == 1) {
			modifiers.key = e.key;
		} else {
			modifiers.key = '';
		}
		if (e.key == 'Backspace' || e.key == 'Escape' || e.key == 'Delete') {
			Zotero.Prefs.clear(this._prefName);
			await this._updateFromPref();
			return;
		}
		if (modifiers.key && this._keys.some(k => modifiers[k])) {
			Zotero.Prefs.set(this._prefName, modifiers);
		} else {
			invalid = true;
		}
		this.value = Zotero.Utilities.Connector.kbEventToShortcutString(modifiers);
		if (invalid) {
			this.classList.add('invalid');
		} else {
			this.classList.remove('invalid');
		}
	}

	_handleBlur = async () => {
		let saved = await Zotero.Prefs.getAsync(this._prefName) || {};
		if (!saved.key || !this._keys.some(k => saved[k])) {
			await this._updateFromPref();
		}
	}
}

try {
	customElements.define('shortcut-input', ShortcutInput, { extends: 'input' });
} catch (e) {}

window.addEventListener("load", Zotero_Preferences.init, false);
