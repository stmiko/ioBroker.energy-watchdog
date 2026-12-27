// keep in sync with admin/jsonConfig.json
const MESSENGERS = ['telegram', 'pushover', 'email', 'signal-cmb', 'whatsapp-cmb'];

const TITLE = 'Energy watchdog';

export interface WarningChanges {
	added: string[];
	cleared: string[];
}

export class NotificationTracker {
	private known = new Set<string>();

	public addKnown(key: string): void {
		this.known.add(key);
	}

	// Does not mark anything as known, so nothing gets lost while the messenger is down.
	public getChanges(active: Iterable<string>): WarningChanges {
		const current = new Set(active);
		return {
			added: [...current].filter(key => !this.known.has(key)),
			cleared: [...this.known].filter(key => !current.has(key)),
		};
	}

	public confirm(changes: WarningChanges): void {
		changes.added.forEach(key => this.known.add(key));
		changes.cleared.forEach(key => this.known.delete(key));
	}
}

export function isMessenger(instance: string): boolean {
	const match = /^(.+)\.\d+$/.exec(instance);
	return !!match && MESSENGERS.includes(match[1]);
}

export function createMessage(instance: string, text: string): Record<string, string> {
	switch (instance.split('.')[0]) {
		case 'pushover':
			return { title: TITLE, message: text };
		case 'email':
			return { subject: TITLE, text };
		default:
			// title first, telegram treats a leading "@name" or path specially
			return { text: `${TITLE}\n${text}` };
	}
}

export function getSendError(answer: unknown): string | undefined {
	// telegram: number of recipients
	if (answer === 0) {
		return 'no recipient';
	}
	if (!answer || typeof answer !== 'object') {
		return undefined;
	}
	const { error, sent } = answer as { error?: unknown; sent?: unknown };
	if (error) {
		return typeof error === 'object' && !(error instanceof Error) ? JSON.stringify(error) : getErrorMessage(error);
	}
	return sent === 0 ? 'no recipient' : undefined;
}

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
