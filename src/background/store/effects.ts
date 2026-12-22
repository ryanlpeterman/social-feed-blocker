import { Effect } from '../../lib/redux-effects';
import { BackgroundState, SettingsState } from './reducer';
import { BackgroundActionObject, BackgroundActionType } from './action-types';
import { getBrowser, Port, RegisteredContentScript } from '../../webextension';
import { Message, MessageType } from '../../messaging/types';
import { Settings } from './index';
import { getPermissions, sitesEffect } from './sites/effects';
import { SiteId, Sites } from '../../sites';

export type BackgroundEffect = Effect<BackgroundState, BackgroundActionObject>;

const getSettings = (state: SettingsState): Settings.T => {
	return {
		version: 1,
		sites: state.sites,
	};
};

// By window id
type ActiveTabs = Record<number, { last?: number; current?: number }>;

/**
 * Listen for content scripts
 */
const listen: BackgroundEffect = (store) => {
	const browser = getBrowser();
	// Track each window's last active tab to support returning to it after close.
	// Kept in session storage: Chrome stops an idle worker after about 30 seconds,
	// and the new one would not know which tab you came from. Without session
	// storage (before Chrome 102) it lasts as long as the worker.
	let activeTabs: Promise<ActiveTabs> = (async () => {
		try {
			const stored = await browser.storage.session?.get('activeTabs');
			return stored?.activeTabs ?? {};
		} catch (_e) {
			return {};
		}
	})();
	try {
		browser.tabs.onActivated.addListener((info) => {
			activeTabs = activeTabs.then((windows) => {
				const last = windows[info.windowId]?.current;
				const next = {
					...windows,
					[info.windowId]: { last, current: info.tabId },
				};
				browser.storage.session?.set({ activeTabs: next }).catch(() => {});
				return next;
			});
		});
	} catch (e) {
		// ignore if tabs API not available
	}
	let pages: Port[] = [];
	browser.runtime.onConnect.addListener((port) => {
		pages.push(port);

		const state = store.getState();
		// Send the new client the latest settings
		if (state.ready === true) {
			const settings: SettingsState = state.settings;
			port.postMessage({ t: MessageType.SETTINGS_CHANGED, settings });
		}

		// Remove the port when it closes
		port.onDisconnect.addListener(
			() => (pages = pages.filter((p) => p !== port))
		);
		port.onMessage.addListener((msg: Message) => {
			if (msg.t === MessageType.SETTINGS_ACTION) {
				store.dispatch(msg.action);
			}
			if (msg.t === MessageType.CLOSE_ACTIVE_TAB) {
				(async () => {
					try {
						const tabs = await browser.tabs.query({ currentWindow: true });
						const active = tabs.find((tab) => tab.active);
						const activeId = active?.id;
						const last = active && (await activeTabs)[active.windowId]?.last;
						// It may have been closed, or moved to another window, since.
						const target = tabs.find((tab) => tab.id === last)?.id;
						if (target != null && target !== activeId) {
							try {
								await browser.tabs.update(target, { active: true });
							} catch (_e) {
								/* ignore */
							}
						}
						if (typeof activeId === 'number') {
							try {
								await browser.tabs.remove(activeId);
							} catch (_e) {
								/* ignore */
							}
						}
					} catch (_e) {
						// ignore: no active tab or tabs API not available
					}
				})();
			}
		});
	});

	// Then, after every store action we save the settings and
	// let all the clients know the new settings
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	return () => {
		const state = store.getState();
		// Send the new client the latest settings
		if (state.ready === true) {
			const settings: SettingsState = state.settings;
			// Debounce storage writes to avoid exceeding MAX_WRITE_OPERATIONS_PER_MINUTE quota
			if (saveTimer) clearTimeout(saveTimer);
			saveTimer = setTimeout(() => {
				Settings.save(getSettings(state.settings));
			}, 1000);
			// Broadcast to content scripts immediately (in-memory, no quota)
			pages.forEach((port) =>
				port.postMessage({ t: MessageType.SETTINGS_CHANGED, settings })
			);
		}
	};
};

const loadSettings: BackgroundEffect = (store) => async (action) => {
	if (action.type === BackgroundActionType.SETTINGS_LOAD) {
		const [settings, permissions] = await Promise.all([
			Settings.load(),
			getPermissions(),
		]);

		const sites: Record<SiteId, Settings.SiteState> = {} as Record<
			SiteId,
			Settings.SiteState
		>;
		// For any sites that don't yet exist in the settings,
		// add a note to look at the permissions as the source of
		// truth instead
		for (const key of Object.keys(Sites) as SiteId[]) {
			const stored = settings.sites[key];
			sites[key] =
				stored != null
					? stored
					: { type: Settings.SiteStateTag.CHECK_PERMISSIONS };
		}

		const state: SettingsState = {
			sites,
			permissions,
		};

		store.dispatch({
			type: BackgroundActionType.SETTINGS_LOADED,
			settings: state,
		});

		store.dispatch({ type: BackgroundActionType.CONTENT_SCRIPTS_REGISTER });
	}
};

// Simple debounce/lock to avoid duplicate register calls racing
let registerLock = false;
let registerQueued = false;

const registerContentScripts: BackgroundEffect = (store) => async (action) => {
	const run = async () => {
		const browser = getBrowser();
		// Unregister existing scripts first to avoid duplicate ID errors
		try {
			await browser.scripting.unregisterContentScripts();
		} catch (_) {}

		const state = store.getState();
		if (state.ready === false) return;

		// Only register for granted origins to avoid API errors
		const granted = new Set(state.settings.permissions.origins || []);
		const siteIds = Object.keys(state.settings.sites) as SiteId[];
		const siteMatches = siteIds
			.flatMap((siteId) => Sites[siteId].origins)
			.filter((origin) => granted.has(origin));

		if (siteMatches.length === 0) return; // Nothing to register

		const scripts: RegisteredContentScript[] = [
			{
				id: 'intercept',
				js: ['intercept.js'],
				css: ['eradicate.css'],
				matches: siteMatches,
				runAt: 'document_start',
			},
		];

		try {
			await browser.scripting.registerContentScripts(scripts);
		} catch (e: any) {
			// Handle duplicate ID race by force-unregistering and retrying once
			const msg = String(e || '');
			if (
				msg.includes('Duplicate script ID') ||
				msg.includes('duplicate script id')
			) {
				try {
					await browser.scripting.unregisterContentScripts();
				} catch (_) {}
				try {
					await browser.scripting.registerContentScripts(scripts);
				} catch (_) {
					// give up silently; next update will retry
				}
			} else {
				// Non-duplicate error: ignore to avoid crashing the SW
			}
		}
	};

	if (
		action.type === BackgroundActionType.CONTENT_SCRIPTS_REGISTER ||
		action.type === BackgroundActionType.PERMISSIONS_UPDATE
	) {
		if (registerLock) {
			registerQueued = true;
			return;
		}
		registerLock = true;
		try {
			await run();
		} finally {
			registerLock = false;
			if (registerQueued) {
				registerQueued = false;
				// Schedule a follow-up registration to apply latest state
				store.dispatch({ type: BackgroundActionType.CONTENT_SCRIPTS_REGISTER });
			}
		}
	}
};

export const rootEffect = Effect.all(
	listen,
	loadSettings,
	sitesEffect,
	registerContentScripts
);
