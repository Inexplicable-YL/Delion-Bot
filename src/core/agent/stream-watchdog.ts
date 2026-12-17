import type { StreamTimeout } from './stream-diagnostics';

const firstEventMs = 300_000;
const idleMs = 300_000;
const requestMs = 20 * 60_000;
const checkMs = 5_000;
const resumeGraceMs = 30_000;

export class StreamWatchdog {
  private readonly deadline = Date.now() + requestMs;
  private lastCheck = Date.now();
  private lastProgress = this.lastCheck;
  private resumeDeadline = Infinity;
  private started = false;
  private timer: NodeJS.Timeout;

  constructor(private readonly fail: (message: string, kind: StreamTimeout) => void) {
    this.timer = setTimeout(this.check, checkMs);
  }

  beginAttempt() {
    this.started = false;
    this.lastProgress = Date.now();
    this.resumeDeadline = Infinity;
  }

  received() {
    this.started = true;
    this.lastProgress = Date.now();
    this.resumeDeadline = Infinity;
  }

  dispose() {
    clearTimeout(this.timer);
  }

  private readonly check = () => {
    const now = Date.now();
    if (now >= this.deadline)
      return this.fail('Request timed out: exceeded 20 minutes', 'request_timeout');
    if (now >= this.resumeDeadline)
      return this.fail(
        'Stream timed out: no model event after a prolonged pause',
        'resume_timeout',
      );
    const eventDeadline = this.lastProgress + (this.started ? idleMs : firstEventMs);
    if (now >= eventDeadline)
      return this.fail(
        this.started
          ? 'Stream timed out: no model event for 300 seconds'
          : 'Request timed out: no model event within 300 seconds',
        this.started ? 'idle_timeout' : 'first_event_timeout',
      );
    if (now - this.lastCheck > resumeGraceMs && this.lastProgress <= this.lastCheck)
      this.resumeDeadline = now + resumeGraceMs;
    this.lastCheck = now;
    const next = Math.min(eventDeadline, this.deadline, this.resumeDeadline);
    this.timer = setTimeout(this.check, Math.min(next - now, checkMs));
  };
}
