import { type Application, explainPlacesOpenNow } from "@boros/application";

export async function describePlacesOpenNow(app: Application): Promise<string> {
  const { open, highest, why } = await explainPlacesOpenNow(app);
  return `places: ${open} of ${highest} open. ${why}`;
}
