/** Too much at once. The digest reaches the error page in the browser, the text does not. */
export class Busy extends Error {
  digest = "busy";
  constructor(text = "There is a lot going on right now. Try again in a few seconds.") { super(text); }
}
/** Pages and routes each have a copy of this file, so `instanceof` knows only half of them. */
export const isBusy = (error: unknown): error is Busy => (error as { digest?: unknown } | null | undefined)?.digest === "busy";

interface Line { running: number; waiting: Set<() => void>; /** The turn it was last served in, 0 for never. */ served: number }

/**
 * Lets so many through at once, for one key and in all. The rest waits in line without a connection to the database. A free
 * place goes to the key that was served longest ago, so the long line of one key holds up no other. Whoever finds the line
 * full (`line` for one key, `lineAll` in all) or waits longer than `patience` milliseconds gets `Busy`. When `signal` ends
 * while something waits, it leaves the line, and the reason of the signal is thrown.
 */
export class Gate {
  private readonly options: { each: number; all: number; line?: number; lineAll?: number; patience?: number };
  /** The keys that run or wait, in the order in which they came. */
  private readonly lines = new Map<string, Line>();
  /** When keys that are quiet now were served. Otherwise two keys that ask one by one would forever go before a long line. */
  private readonly rested = new Map<string, number>();
  private running = 0;
  private waiting = 0;
  private turn = 0;
  constructor(options: { each: number; all: number; line?: number; lineAll?: number; patience?: number }) { this.options = options; }

  async run<T>(key: string, work: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
    signal?.throwIfAborted();
    let line = this.lines.get(key);
    if (!line) this.lines.set(key, (line = { running: 0, waiting: new Set(), served: this.rested.get(key) ?? 0 }));
    try {
      // A place that is free here is free because nobody who waits may take it.
      if (this.running < this.options.all && line.running < this.options.each) this.admit(line);
      else await this.wait(line, signal);
      try { return await work(); }
      finally { line.running--; this.running--; this.next(); }
    } finally { this.forget(key, line); }
  }

  private admit(line: Line) { line.running++; this.running++; line.served = ++this.turn; }
  private wait(line: Line, signal?: AbortSignal | null): Promise<void> {
    const { line: most = Infinity, lineAll = Infinity, patience } = this.options;
    if (line.waiting.size >= most || this.waiting >= lineAll) throw new Busy();
    this.waiting++;
    return new Promise((resolve, reject) => {
      const over = () => { clearTimeout(timer); signal?.removeEventListener("abort", left); }, out = (error: unknown) => { over(); line.waiting.delete(go); this.waiting--; reject(error); };
      const go = () => { over(); resolve(); }, left = () => out(signal!.reason);
      const timer = patience === undefined ? undefined : setTimeout(() => out(new Busy()), patience);
      signal?.addEventListener("abort", left, { once: true });
      line.waiting.add(go);
    });
  }
  private next() {
    while (this.waiting && this.running < this.options.all) {
      let first: Line | undefined;
      for (const line of this.lines.values()) if (line.waiting.size && line.running < this.options.each && (!first || line.served < first.served)) first = line;
      if (!first) return;
      const [go] = first.waiting;
      first.waiting.delete(go); this.waiting--; this.admit(first); go();
    }
  }
  /** Nothing is kept of a key that is quiet, apart from its turn while others wait. */
  private forget(key: string, line: Line) {
    if (line.running || line.waiting.size) return;
    this.lines.delete(key); this.rested.delete(key);
    if (!this.waiting) return this.rested.clear();
    this.rested.set(key, line.served);
    if (this.rested.size > 10_000) this.rested.delete(this.rested.keys().next().value!);
  }
}
