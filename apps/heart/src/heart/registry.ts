import type { Heart } from "../heart";

/** A class whose instance methods a heart module contributes; it is never constructed on its own. */
export type HeartModuleClass = new () => object;

/** What a heart module adds to the heart besides its methods. */
export interface HeartModuleOptions {
  /**
   * Runs at the end of the heart's constructor, once every field is set: the module's own wiring (hub subscriptions,
   * listeners), so it never needs a line in `heart.ts`.
   */
  init?: (heart: Heart) => void;
}

/**
 * Every method of the heart, by subject. Each heart module adds its class here from its own file, by declaration
 * merging (HEART-176):
 *
 * ```ts
 * declare module "./registry" {
 *   interface HeartMethods extends HeartFoo {}
 * }
 * ```
 *
 * The modules that predate the registry are added in `registry-modules.ts`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: modules extend it by declaration merging.
export interface HeartMethods {}

interface Registered {
  module: HeartModuleClass;
  options: HeartModuleOptions;
}

const registered: Registered[] = [];
/** Set once the heart class is built from the registry. */
let sealed = false;

/**
 * Registers a heart module (HEART-176): its methods join the heart's, and its `init` runs when a heart is built. A
 * module calls it once, from its own file, and is listed by one import line in `registry-modules.ts`; neither
 * `heart.ts` nor `heart/support.ts` changes. Registering after the heart class was built is refused: the module
 * would silently miss from it.
 */
export function registerHeartModule(module: HeartModuleClass, options: HeartModuleOptions = {}): void {
  if (sealed)
    throw new Error(
      `${module.name} was registered after the heart was built: import it from registry-modules.ts`,
    );
  if (registered.some((r) => r.module === module)) return;
  registered.push({ module, options });
}

/** The registered modules, in registration order; the heart class is built from them once, which seals the registry. */
export function heartModules(): HeartModuleClass[] {
  sealed = true;
  return registered.map((r) => r.module);
}

/** Runs every registered module's `init` on a heart just built. */
export function initHeartModules(heart: Heart): void {
  for (const r of registered) r.options.init?.(heart);
}

/**
 * Per-heart state for a module, without a field in `heart.ts`: a getter that makes the state on its first use for
 * each heart and keeps it as long as that heart lives.
 */
export function perHeart<T>(make: (heart: Heart) => T): (heart: Heart) => T {
  const states = new WeakMap<Heart, T>();
  return (heart) => {
    if (!states.has(heart)) states.set(heart, make(heart));
    return states.get(heart) as T;
  };
}
