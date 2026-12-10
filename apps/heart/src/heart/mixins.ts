/** A class whose instance methods a mixin contributes; it is never constructed on its own. */
type MixinClass = new () => object;

/**
 * A base class holding the methods of every mixin, for a class too large for one file (HEART-106).
 *
 * Each mixin is a class of methods on one subject that declare `this` as the final class, so a method keeps calling
 * the others as `this.x()`. `T` is an interface extending every mixin (cheaper to type-check than an intersection):
 * `interface HeartMethods extends HeartCards, HeartChats {}` and
 * `class Heart extends mixins<HeartMethods>(HeartCards, HeartChats) {}`. Mixins hold no state; the
 * final class owns every field. Two mixins may not define the same method.
 */
export function mixins<T extends object>(...parts: MixinClass[]): new () => T {
  class Mixed {}
  const owner = new Map<string, string>();
  for (const part of parts) {
    for (const name of Object.getOwnPropertyNames(part.prototype)) {
      if (name === "constructor") continue;
      const before = owner.get(name);
      if (before) throw new Error(`${part.name}.${name} is already defined by ${before}`);
      owner.set(name, part.name);
      const method = Object.getOwnPropertyDescriptor(part.prototype, name);
      if (method) Object.defineProperty(Mixed.prototype, name, method);
    }
  }
  return Mixed as new () => T;
}
