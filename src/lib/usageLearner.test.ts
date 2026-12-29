import assert from 'node:assert/strict';
import { UsageLearner } from './usageLearner';
import { getLimits, type UsageProfile } from './usageProfile';

const MIN = 60_000;
const DAY = 1440;
const T0 = new Date(2026, 5, 1).getTime(); // local midnight

type Usage = (minute: number, day: number) => number;

const freezer: Usage = minute => (minute % 45 < 15 ? 80 : 0);
const tv: Usage = minute => (minute >= 1140 && minute < 1380 ? 120 : 8);
const router: Usage = () => 9;
const washer: Usage = (minute, day) =>
	day % 2 === 0 && minute >= 600 && minute < 690 ? (minute < 630 ? 2000 : 200) : 1;

function run(learner: UsageLearner, usage: Usage, firstDay: number, days: number): void {
	for (let total = firstDay * DAY; total < (firstDay + days) * DAY; total++) {
		learner.setPower(usage(total % DAY, Math.floor(total / DAY)), T0 + total * MIN);
	}
	learner.advance(T0 + (firstDay + days) * DAY * MIN);
}

function learn(usage: Usage, days = 7): UsageLearner {
	const learner = new UsageLearner(undefined, T0);
	run(learner, usage, 0, days);
	return learner;
}

function getProfile(usage: Usage): UsageProfile {
	const { profile } = learn(usage);
	assert.ok(profile);
	return profile;
}

describe('UsageLearner', () => {
	it('needs a week', () => {
		assert.equal(learn(freezer, 6).profile, undefined);
		assert.ok(learn(freezer, 7).profile);
	});

	it('shows how much of today is recorded', () => {
		const learner = new UsageLearner(undefined, T0);
		learner.setPower(80, T0);
		for (let minute = 1; minute <= 90; minute++) {
			learner.advance(T0 + minute * MIN);
		}
		assert.equal(learner.hoursToday, 1.5);
		learner.setPower(undefined, T0 + 90 * MIN);
		for (let minute = 91; minute <= 180; minute++) {
			learner.advance(T0 + minute * MIN);
		}
		assert.equal(learner.hoursToday, 1.5);
	});

	it('stops learning after a week, also without a profile', () => {
		const unused: Usage = () => 0;
		assert.equal(learn(unused, 6).isLearning, true);
		assert.equal(learn(unused, 7).isLearning, false);
		assert.equal(learn(unused, 7).profile, undefined);
		assert.equal(learn(freezer, 7).isLearning, false);
	});

	it('learns the pauses of a freezer', () => {
		const profile = getProfile(freezer);
		assert.equal(profile.failureMinutes, 60);
		assert.equal(profile.standbyMax, undefined);
		assert.equal(profile.runMinutes, 15);
		assert.equal(profile.runLimit, 75);
		assert.equal(profile.powerLimit, 120);
		assert.ok(Math.abs(profile.energy - 0.64) < 0.01);
	});

	it('learns the standby of a TV and expects no regular use', () => {
		const profile = getProfile(tv);
		assert.ok(profile.standbyMax && profile.standbyMax > 8 && profile.standbyMax < 120);
		assert.equal(profile.failureMinutes, undefined);
		assert.equal(profile.runLimit, 480);
	});

	it('accepts the usual standby', () => {
		const profile = getProfile(tv);
		assert.equal(profile.standbyPower, 8);
		assert.ok(Math.abs((profile.standbyEnergy ?? 0) - 0.16) < 0.001);
		const { checkStandby, standbyMin } = getLimits(profile);
		assert.deepEqual([checkStandby, standbyMin], [true, 12]);
		assert.equal(getLimits(getProfile(router)).checkStandby, false);
	});

	it('does not take a router for a device in standby', () => {
		const profile = getProfile(router);
		assert.equal(profile.standbyMax, undefined);
		assert.equal(profile.failureMinutes, 60);
		assert.equal(profile.runLimit, undefined);
	});

	it('accepts the peaks of a washing machine', () => {
		const profile = getProfile(washer);
		assert.equal(profile.powerLimit, 3000);
		assert.equal(profile.failureMinutes, undefined);
		assert.ok(profile.standbyMax && profile.standbyMax > 1);
	});

	it('has no limits for devices that are hardly used', () => {
		assert.equal(learn((minute, day) => (day === 3 && minute < 30 ? 1000 : 0)).profile, undefined);
		assert.equal(learn(() => 0).profile, undefined);
	});

	it('does not learn from a single unusual day', () => {
		const learner = learn(freezer);
		learner.markToday('high');
		run(learner, () => 150, 7, 1);
		assert.equal(learner.normalDays, 7);
		assert.equal(learner.profile?.powerLimit, 120);
	});

	it('accepts a higher consumption after a week', () => {
		const learner = learn(freezer);
		for (let day = 7; day < 14; day++) {
			learner.markToday('high');
			run(learner, minute => 2 * freezer(minute, 0), day, 1);
		}
		assert.equal(learner.profile?.powerLimit, 240);
	});

	it('never gets used to a broken freezer', () => {
		const learner = learn(freezer);
		for (let day = 7; day < 47; day++) {
			learner.markToday('failure');
			run(learner, () => 0, day, 1);
		}
		assert.equal(learner.profile?.failureMinutes, 60);
	});

	it('continues after a restart', () => {
		const now = T0 + (7 * DAY + 100) * MIN;
		const before = learn(freezer);
		for (let minute = 0; minute <= 100; minute++) {
			before.setPower(50, T0 + (7 * DAY + minute) * MIN);
		}
		const after = new UsageLearner(JSON.parse(JSON.stringify(before.getStored())), now + 10 * MIN);
		assert.deepEqual(after.profile, before.profile);
		assert.equal(after.getRecent(now + 10 * MIN).at(-1)?.power, 50);
		assert.deepEqual(after.getRecent(now + 120 * MIN), []);
	});

	it('ignores days with too little data and invalid files', () => {
		const learner = new UsageLearner([{ start: 'x' }, null, 5], T0);
		for (let day = 0; day < 8; day++) {
			learner.setPower(undefined, T0 + (day * DAY + 1) * MIN);
			learner.setPower(80, T0 + (day * DAY + 720) * MIN);
			for (let minute = 721; minute <= DAY; minute++) {
				learner.advance(T0 + (day * DAY + minute) * MIN);
			}
		}
		assert.equal(learner.normalDays, 0);
	});

	it('recovers from a clock in the future', () => {
		const learner = new UsageLearner(undefined, T0 + 400 * DAY * MIN);
		run(learner, freezer, 0, 7);
		assert.ok(learner.profile);
	});
});
