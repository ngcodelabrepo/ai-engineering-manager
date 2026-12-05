import { tail } from "./steps.js";

/**
 * A run's log, kept as a capped tail and written to the database at most once per interval while
 * the run works, so the web can follow it live (MA-15). `stop()` ends the periodic writes and
 * returns the final text for the run's last update.
 */
export class LiveLog {
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    private value: string,
    private readonly cap: number,
    private readonly write: (text: string) => Promise<void>,
    private readonly intervalMs = 1000,
  ) {}

  get text() {
    return this.value;
  }

  /** Appends a line. */
  note(line: string) {
    this.append(line + "\n");
  }

  /** Appends raw output as it arrives. */
  append(chunk: string) {
    this.value = tail(this.value + chunk, this.cap);
    if (!this.stopped && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        const text = this.value;
        this.writing = this.writing.then(() => this.write(text)).catch(() => undefined);
      }, this.intervalMs);
      this.timer.unref?.();
    }
  }

  /** No more periodic writes; waits for one in flight and returns the final text. */
  async stop(): Promise<string> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.writing;
    return this.value;
  }
}
