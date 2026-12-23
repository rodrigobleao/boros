/**
 * The one thing of the platform that the application names: the order to stop that a run is given.
 * The application hands it on and does nothing with it, so only this much of it is declared. Only
 * the type check of this package reads this file: a package that has the platform sees all of it.
 */
interface AbortSignal {
  readonly aborted: boolean;
}
