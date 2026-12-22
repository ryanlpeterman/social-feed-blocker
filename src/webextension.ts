/**
 * See the WebExtension API:
 * https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API
 */
type WebExtensionAPI = {
	runtime: {
		openOptionsPage: () => Promise<void>;
		connect: () => Port;
		onConnect: WebExtensionEvent<Port>;
		onInstalled?: WebExtensionEvent<{ reason?: string }>;
	};
	action: {
		onClicked: WebExtensionEvent<void>;
	};
	permissions: {
		getAll: () => Promise<Permissions>;
		remove: (p: Permissions) => Promise<boolean>;
		request: (p: Permissions) => Promise<boolean>;
	};
	tabs: {
		onActivated: WebExtensionEvent<{ tabId: number; windowId: number }>;
		query: (q: TabsQuery) => Promise<Tab[]>;
		remove: (tabId: number) => Promise<void>;
		update: (tabId: number, props: { active?: boolean }) => Promise<Tab>;
	};
	scripting: {
		registerContentScripts: (opts: RegisteredContentScript[]) => Promise<void>;
		unregisterContentScripts: () => Promise<void>;
	};
	storage: {
		sync: {
			get(keys: string | string[] | null): Promise<any>;
			set(keys: object): void;
		};
		// Not available to content scripts, or before Chrome 102
		session?: SessionStorage;
	};
};

type SessionStorage = {
	get(key: string): Promise<any>;
	set(items: object): Promise<void>;
};

export type Tab = { id: number; windowId: number; active: boolean };
export type TabsQuery = { active?: boolean; currentWindow?: boolean };

export type RegisteredContentScript = {
	id: string;
	js?: string[];
	css?: string[];
	matches: string[];
	runAt: 'document_start' | 'document_end' | 'document_idle';
};

type WebExtensionEvent<Arg> = {
	addListener: (cb: (a: Arg) => void) => void;
};

export type Permissions = {
	permissions: string[];
	origins: string[];
};

export type Port = {
	postMessage(msg: any): void;
	onDisconnect: WebExtensionEvent<Port>;
	onMessage: WebExtensionEvent<any>;
};

/**
 * Chrome doesn't exactly match the WebExtension API, notably using callbacks instead of promises.
 * See full list of incompatibilities here:
 *
 * https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Chrome_incompatibilities
 */
type ChromeWebExtensionAPI = {
	runtime: {
		openOptionsPage: (cb: () => void) => void;
		connect: () => Port;
		onConnect: WebExtensionEvent<Port>;
		onInstalled?: WebExtensionEvent<{ reason?: string }>;
	};
	action: {
		onClicked: WebExtensionEvent<void>;
	};
	permissions: {
		getAll: (cb: (p: Permissions) => void) => void;
		remove: (p: Permissions, cb: (removed: boolean) => void) => void;
		request: (p: Permissions, cb: (granted: boolean) => void) => void;
	};
	tabs: {
		onActivated: WebExtensionEvent<{ tabId: number; windowId: number }>;
		query: (q: TabsQuery, cb: (tabs: Tab[]) => void) => void;
		remove: (tabId: number, cb: () => void) => void;
		update: (
			tabId: number,
			props: { active?: boolean },
			cb: (tab: Tab) => void
		) => void;
	};
	scripting: {
		registerContentScripts: (opts: RegisteredContentScript[]) => Promise<void>;
		unregisterContentScripts: () => Promise<void>;
	};
	storage: {
		sync: {
			get(keys: string | string[] | null, callback: (data: any) => void): void;
			set(keys: object): void;
		};
		session?: SessionStorage;
	};
};

declare var browser: WebExtensionAPI | undefined;
declare var chrome: ChromeWebExtensionAPI | undefined;

export function getBrowser(): WebExtensionAPI {
	if (typeof browser !== 'undefined') {
		return browser;
	} else if (typeof chrome !== 'undefined') {
		// Chrome uses callbacks instead of promises, so we promisify everything
		return {
			runtime: {
				openOptionsPage: () =>
					new Promise((resolve) => chrome!.runtime.openOptionsPage(resolve)),
				connect: chrome.runtime.connect.bind(chrome.runtime),
				onConnect: chrome.runtime.onConnect,
				onInstalled: chrome.runtime.onInstalled,
			},
			action: chrome.action,
			permissions: {
				getAll: () =>
					new Promise((resolve) => chrome!.permissions?.getAll(resolve)),
				request: (p) =>
					new Promise((resolve) => chrome!.permissions?.request(p, resolve)),
				remove: (p) =>
					new Promise((resolve) => chrome!.permissions?.remove(p, resolve)),
			},
			tabs: {
				onActivated: chrome!.tabs?.onActivated,
				query: (q) =>
					new Promise((resolve) =>
						chrome!.tabs?.query(q as any, resolve as any)
					),
				remove: (tabId) =>
					new Promise((resolve) => chrome!.tabs?.remove(tabId as any, resolve)),
				update: (tabId, props) =>
					new Promise((resolve) =>
						chrome!.tabs?.update(tabId as any, props as any, resolve as any)
					),
			},
			scripting: chrome.scripting,
			storage: {
				sync: {
					get: (key: string | string[]) =>
						new Promise((resolve) => {
							chrome!.storage.sync.get(key, resolve);
						}),
					set: chrome.storage.sync.set.bind(chrome!.storage.sync),
				},
				session: chrome.storage.session,
			},
		};
	} else {
		throw new Error('Could not find WebExtension API');
	}
}
