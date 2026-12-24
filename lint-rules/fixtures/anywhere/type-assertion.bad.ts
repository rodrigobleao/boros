type Order = { id: string };

export function fromJson(text: string): Order {
  return JSON.parse(text) as Order; // expect: boros/no-type-assertion
}

export function length(value: unknown): number {
  return (value as string).length; // expect: boros/no-type-assertion
}

export function fromJsonInAngles(text: string): Order {
  return <Order>JSON.parse(text); // expect: boros/no-type-assertion
}
