import type { Clock } from '../src/rate-limiter';

/** Manually advanced clock; sleep() advances time instantly and records waits. */
export class FakeClock implements Clock {
  t = 1_000_000;
  sleeps: number[] = [];
  now() {
    return this.t;
  }
  async sleep(ms: number) {
    this.sleeps.push(ms);
    this.t += ms;
  }
  advance(ms: number) {
    this.t += ms;
  }
}
