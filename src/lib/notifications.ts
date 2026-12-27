/**
 * Decides which warnings have to be sent and how the messaging adapters expect them.
 * This file knows nothing about ioBroker, so it can be tested without a running system.
 */

/** Messaging adapters that can be selected in the settings, keep in sync with admin/jsonConfig.json */
const MESSENGERS = ['telegram', 'pushover', 'email', 'signal-cmb', 'whatsapp-cmb'];

const TITLE = 'Energy watchdog';

/** Differences between the active warnings and those the user already knows */
export interface WarningChanges {
	/** Keys of the warnings that are new */
	added: string[];
	/** Keys of the warnings that are over */
	cleared: string[];
}

/** Remembers which warnings the user already knows, so that each one is sent only once */
export class NotificationTracker {
	private known = new Set<string>();

	/**
	 * Marks a warning as known, e.g. because it was already active before a restart.
	 *
	 * @param key - Key of the warning
	 */
	public addKnown(key: string): void {
		this.known.add(key);
	}

	/**
	 * Compares the active warnings with the known ones. Nothing is marked as known,
	 * so warnings are not lost while the messaging adapter is not running.
	 *
	 * @param active - Keys of all active warnings
	 */
	public getChanges(active: Iterable<string>): WarningChanges {
		const current = new Set(active);
		return {
			added: [...current].filter(key => !this.known.has(key)),
			cleared: [...this.known].filter(key => !current.has(key)),
		};
	}

	/**
	 * Marks changes as known as soon as they are handed over.
	 *
	 * @param changes - Result of getChanges
	 */
	public confirm(changes: WarningChanges): void {
		changes.added.forEach(key => this.known.add(key));
		changes.cleared.forEach(key => this.known.delete(key));
	}
}

/**
 * Checks whether a value is an instance of a supported messaging adapter, e.g. "telegram.0".
 *
 * @param instance - Value from the settings
 */
export function isMessenger(instance: string): boolean {
	const match = /^(.+)\.\d+$/.exec(instance);
	return !!match && MESSENGERS.includes(match[1]);
}

/**
 * Creates the message for the command "send" of a messaging adapter.
 *
 * @param instance - Instance of the messaging adapter
 * @param text - Text to send
 */
export function createMessage(instance: string, text: string): Record<string, string> {
	switch (instance.split('.')[0]) {
		case 'pushover':
			return { title: TITLE, message: text };
		case 'email':
			return { subject: TITLE, text };
		default:
			// The title also prevents telegram from interpreting the name of a device as recipient or file
			return { text: `${TITLE}\n${text}` };
	}
}

/**
 * Returns why a messaging adapter did not send a message or undefined if it was sent.
 *
 * @param answer - Answer of the messaging adapter
 */
export function getSendError(answer: unknown): string | undefined {
	// telegram answers with the number of recipients
	if (answer === 0) {
		return 'no recipient';
	}
	if (!answer || typeof answer !== 'object') {
		return undefined;
	}
	const { error, sent } = answer as { error?: unknown; sent?: unknown };
	if (error) {
		if (error instanceof Error) {
			return error.message;
		}
		return typeof error === 'string' ? error : JSON.stringify(error);
	}
	return sent === 0 ? 'no recipient' : undefined;
}
