export type PowerPoint = [ts: number, power: number]; // W

export const HISTORY_DURATION = 24 * 3_600_000;
const INTERVAL = 60_000;

// A value is valid until the next one, equal values are not stored.
export class PowerHistory {
	private points: PowerPoint[] = [];

	public constructor(stored?: unknown) {
		if (Array.isArray(stored)) {
			for (const point of stored) {
				if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])) {
					this.add(point[0], point[1]);
				}
			}
		}
	}

	// keeps peak and last value per interval
	public add(ts: number, power: number): void {
		const last = this.points.at(-1);
		if (last && (ts <= last[0] || power === last[1])) {
			return;
		}
		const peak = this.points.at(-2);
		const interval = Math.floor(ts / INTERVAL);
		if (last && peak && Math.floor(peak[0] / INTERVAL) === interval) {
			if (last[1] > peak[1]) {
				this.points.splice(-2, 1);
			} else {
				this.points.pop();
			}
		}
		this.points.push([ts, power]);
	}

	// the first point may be older, it is the value at the start of the period
	public get(now: number): PowerPoint[] {
		const start = now - HISTORY_DURATION;
		const first = this.points.findIndex(point => point[0] > start);
		// nothing in the period: last value still counts
		this.points = this.points.slice(first === -1 ? -1 : Math.max(0, first - 1));
		return this.points;
	}
}
