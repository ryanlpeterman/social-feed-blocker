/**
 * Strip unread-notification counters from the tab title.
 *
 * Most of the configured sites advertise pending notifications by prefixing
 * the document title, e.g. "(1) Home / X", "(3) Facebook", "(5) Feed | LinkedIn",
 * "(1) Home • Threads". That counter is visible in the tab strip even when the
 * tab is in the background, which is exactly the "come back and check" pull
 * the notification-hiding CSS is meant to remove. So we watch the title and
 * rewrite it without the prefix whenever the site is enabled.
 *
 * Never fight the site over it. X watches its own title and puts the counter back
 * within a millisecond; answering every time is an endless loop, and each round is
 * a message to the browser's main process, which grew by gigabytes in seconds and
 * crashed Chrome (2026-12-22). A site that keeps restoring the counter keeps it for
 * a minute before we try again, and no page is ever rewritten more than
 * MAX_WRITES_PER_MINUTE times in a minute, however it behaves.
 */

// A leading "(N)" / "(N+)" counter, or the bare unread marker ("•", "●", "*")
// some sites use instead of a count. Capped at three digits so a title that
// starts with a year, "(2019) ...", is left alone. Bare digits are not matched:
// a page called "10 tips for ..." is not a notification counter.
const COUNTER_PREFIX = /^\s*(?:\(\d{1,3}\+?\)|[•●*])\s*/;

// A counter back this soon after we removed it was put back in answer to us; a
// new notification or a page change is not that quick, that many times in a row.
const RESTORED_WITHIN_MS = 1000;
const MAX_RESTORES = 3;
const MAX_WRITES_PER_MINUTE = 20;
const MINUTE_MS = 60 * 1000;

export function scrubTitle(title: string): string {
	return title.replace(COUNTER_PREFIX, '');
}

const isSiteEnabled = () =>
	document.documentElement.dataset.nfeSiteEnabled === 'true';

export function setupTitleScrub() {
	let writes: number[] = []; // times of the rewrites in the last minute
	let restores = 0;
	let paused = false;

	const pause = () => {
		paused = true;
		setTimeout(() => {
			paused = false;
			restores = 0;
			apply();
		}, MINUTE_MS);
	};

	const apply = () => {
		if (paused || !isSiteEnabled()) return;
		const current = document.title;
		const clean = scrubTitle(current);
		// Only write when something changed: assigning document.title mutates the
		// <title> node, which would re-trigger the observer below.
		if (clean !== current) {
			const now = performance.now();
			const lastWrite = writes[writes.length - 1] ?? -Infinity;
			restores = now - lastWrite < RESTORED_WITHIN_MS ? restores + 1 : 0;
			writes = writes.filter((time) => now - time < MINUTE_MS);
			if (restores >= MAX_RESTORES || writes.length >= MAX_WRITES_PER_MINUTE) {
				return pause();
			}
			writes.push(now);
			document.title = clean;
		}
	};

	// <title> lives in <head>, so observing the head subtree catches both the
	// site editing the text in place and it swapping the whole <title> element.
	// Head sees far fewer mutations than body, so this is cheap.
	const observeHead = (head: HTMLHeadElement) => {
		new MutationObserver(apply).observe(head, {
			subtree: true,
			childList: true,
			characterData: true,
		});
		apply();
	};

	// Re-check when the site-wide flag flips, e.g. the user toggles the site on
	// in the options page while this tab is open.
	new MutationObserver(apply).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['data-nfe-site-enabled'],
	});

	if (document.head) {
		observeHead(document.head);
		return;
	}

	// We run at document_start, so <head> may not have been parsed yet.
	const waitForHead = new MutationObserver(() => {
		if (document.head) {
			waitForHead.disconnect();
			observeHead(document.head);
		}
	});
	waitForHead.observe(document.documentElement, { childList: true });
}
