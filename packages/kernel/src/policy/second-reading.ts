import { z } from "zod";
import { TierSchema } from "../work/risk.ts";
import { isSameRoute, type Route, RouteSchema } from "../work/run.ts";

export const SecondReadingSchema = z
  .strictObject({
    tiers: z.array(TierSchema).max(TierSchema.options.length).default([]),
    route: RouteSchema.optional(),
  })
  .readonly();

type RouteOfRole = Route & { readonly whileHeld?: Route | undefined };

type RoutesAndSecondReading = {
  readonly routes: { readonly implement: RouteOfRole } & Readonly<
    Record<string, RouteOfRole | readonly RouteOfRole[] | undefined>
  >;
  readonly secondReading: z.infer<typeof SecondReadingSchema>;
};

export function hasRouteForEverySecondReading({ routes, secondReading }: RoutesAndSecondReading): boolean {
  if (secondReading.tiers.length === 0) return true;
  const named = Object.values(routes)
    .flat()
    .flatMap((route) => [route, route?.whileHeld]);
  return [...named, secondReading.route].some(
    (route) => route !== undefined && !isSameRoute(route, routes.implement),
  );
}
