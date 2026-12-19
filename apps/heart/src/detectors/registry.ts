import type { Detector, DetectorInput, OpenSignal, Signal } from "@boros/shared";

/** What one pass of the registry changed: signals raised for the first time, and open signals now quiet. */
export interface DetectorPass {
  raised: OpenSignal[];
  cleared: OpenSignal[];
}

interface Held<I extends DetectorInput> {
  signal: Signal<I>;
  openedAt: string;
  seenAt: string;
}

/**
 * The detector registry (HEART-129): every detector runs once per tick on the same input, and the registry keeps the
 * signals open. A key detected again is the same signal (its severity and evidence follow the latest reading), never a
 * new one; an open signal a pass no longer detects is cleared once its quiet check holds. A detector that throws is
 * reported and skipped: the others and the tick go on.
 */
export class DetectorRegistry<I extends DetectorInput> {
  private readonly detectors: Detector<I>[] = [];
  private readonly held = new Map<string, Held<I>>();

  constructor(private readonly problem: (e: unknown, where: string) => void) {}

  register(detector: Detector<I>): this {
    if (this.detectors.some((d) => d.name === detector.name))
      throw new Error(`detector "${detector.name}" is already registered`);
    this.detectors.push(detector);
    return this;
  }

  /**
   * Register a detector unless one of its name already is (boros#1424): for a detector the heart adds after building
   * the registry. Whether it was added.
   */
  registerOnce(detector: Detector<I>): boolean {
    if (this.detectors.some((d) => d.name === detector.name)) return false;
    this.detectors.push(detector);
    return true;
  }

  /** The detectors' names, in the order they run. */
  names(): string[] {
    return this.detectors.map((d) => d.name);
  }

  /** Run every detector on `input`. */
  run(input: I): DetectorPass {
    const at = input.now.toISOString();
    const seen = new Set<string>();
    const raised: OpenSignal[] = [];
    const ran = new Set<string>();
    for (const detector of this.detectors) {
      let signals: Signal<I>[];
      try {
        signals = detector.detect(input);
      } catch (e) {
        this.problem(e, `the ${detector.name} detector`);
        continue;
      }
      ran.add(detector.name);
      for (const found of signals) {
        const signal = { ...found, detector: detector.name };
        const key = `${detector.name}:${signal.key}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const held = this.held.get(key);
        if (held) {
          held.signal = signal;
          held.seenAt = at;
          continue;
        }
        const fresh = { signal, openedAt: at, seenAt: at };
        this.held.set(key, fresh);
        raised.push(view(fresh));
      }
    }
    const cleared: OpenSignal[] = [];
    for (const [key, held] of this.held) {
      // A detector that failed this pass says nothing about its signals: they stay as they were.
      if (seen.has(key) || !ran.has(held.signal.detector)) continue;
      let quiet: boolean;
      try {
        quiet = held.signal.quiet(input);
      } catch (e) {
        this.problem(e, `the quiet check of ${key}`);
        continue;
      }
      if (!quiet) continue;
      this.held.delete(key);
      cleared.push(view(held));
    }
    return { raised, cleared };
  }

  /** The signals open now, oldest first. */
  open(): OpenSignal[] {
    return [...this.held.values()].map(view);
  }
}

function view<I extends DetectorInput>(held: Held<I>): OpenSignal {
  const { quiet: _quiet, ...signal } = held.signal;
  return { ...signal, openedAt: held.openedAt, seenAt: held.seenAt };
}
