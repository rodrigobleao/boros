export class NoAnswerAboutProcesses extends Error {
  constructor(why: string) {
    super(`The processes of the machine could not be listed: ${why}`);
  }
}

export function refuseEmptyList<Listed>(list: Listed[]): Listed[] {
  if (list.length === 0) throw new NoAnswerAboutProcesses("the list holds no process");
  return list;
}
