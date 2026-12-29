import { Turns } from "@boros/application";

export function queueOperationsByRepository() {
  const turnsOfRepository = new Map<string, Turns>();
  return <Value>(repository: string, operation: () => Promise<Value>): Promise<Value> => {
    const turns = turnsOfRepository.get(repository) ?? new Turns();
    turnsOfRepository.set(repository, turns);
    return turns.take(operation);
  };
}
