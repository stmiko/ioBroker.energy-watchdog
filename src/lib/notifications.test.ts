import assert from 'node:assert/strict';
import { createMessage, getSendError, isMessenger, NotificationTracker } from './notifications';

describe('NotificationTracker', () => {
	it('reports a warning until it is confirmed and then only once', () => {
		const tracker = new NotificationTracker();
		assert.deepEqual(tracker.getChanges(['a']), { added: ['a'], cleared: [] });
		const changes = tracker.getChanges(['a']);
		assert.deepEqual(changes, { added: ['a'], cleared: [] });
		tracker.confirm(changes);
		assert.deepEqual(tracker.getChanges(['a']), { added: [], cleared: [] });
	});

	it('reports a warning again after it was over', () => {
		const tracker = new NotificationTracker();
		tracker.confirm(tracker.getChanges(['a']));
		const changes = tracker.getChanges([]);
		assert.deepEqual(changes, { added: [], cleared: ['a'] });
		tracker.confirm(changes);
		assert.deepEqual(tracker.getChanges(['a']), { added: ['a'], cleared: [] });
	});

	it('does not report warnings from before a restart', () => {
		const tracker = new NotificationTracker();
		tracker.addKnown('a');
		assert.deepEqual(tracker.getChanges(['a', 'b']), { added: ['b'], cleared: [] });
	});

	it('forgets a warning that was over before it could be sent', () => {
		const tracker = new NotificationTracker();
		tracker.getChanges(['a']);
		assert.deepEqual(tracker.getChanges([]), { added: [], cleared: [] });
	});
});

describe('isMessenger', () => {
	it('accepts only instances of supported adapters', () => {
		assert.equal(isMessenger('telegram.0'), true);
		assert.equal(isMessenger('whatsapp-cmb.12'), true);
		assert.equal(isMessenger('telegram'), false);
		assert.equal(isMessenger('javascript.0'), false);
		assert.equal(isMessenger(''), false);
	});
});

describe('createMessage', () => {
	it('uses the format of each adapter', () => {
		assert.deepEqual(createMessage('pushover.0', 'x'), { title: 'Energy watchdog', message: 'x' });
		assert.deepEqual(createMessage('email.0', 'x'), { subject: 'Energy watchdog', text: 'x' });
		assert.deepEqual(createMessage('telegram.0', '@x'), { text: 'Energy watchdog\n@x' });
	});
});

describe('getSendError', () => {
	it('recognizes sent messages', () => {
		assert.equal(getSendError(1), undefined);
		assert.equal(getSendError(undefined), undefined);
		assert.equal(getSendError({ error: null, result: '{}' }), undefined);
		assert.equal(getSendError({ result: 'Message sent', ok: true, sent: 1 }), undefined);
	});

	it('recognizes failures', () => {
		assert.equal(getSendError(0), 'no recipient');
		assert.equal(getSendError({ result: 'Message sent', sent: 0 }), 'no recipient');
		assert.equal(getSendError({ error: 'login refused' }), 'login refused');
		assert.equal(getSendError({ error: { code: 5 } }), '{"code":5}');
	});
});
