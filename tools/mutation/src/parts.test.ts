import { afterAll, describe, expect, it } from "vitest";
import { trying } from "./testing/tried.ts";

const { after, close } = trying();
afterAll(close);

describe("a statement", () => {
  it("is left out when it calls, waits, stores or refuses", () => {
    expect(after("call(a);")).toEqual([";"]);
    expect(after("await call(a);")).toEqual([";"]);
    expect(after("this.count = 2;")).toEqual([";"]);
    expect(after("throw failure;")).toEqual([";"]);
  });

  it("leaves a statement where one has to be, so that what comes after is not taken for it", () => {
    expect(after("if (a) b();\nc();", "statement")).toEqual(["if (a) ;\nc();", "if (a) b();\n;"]);
  });

  it("stays when it declares, answers, orders the compiler or calls the class it grows from", () => {
    expect(after("const kept = call(a);")).toEqual([]);
    expect(after("function f() { return a; }")).toEqual([]);
    expect(after('"use strict";')).toEqual([]);
    const grown = "class A extends B {\n  constructor() {\n    super();\n    this.a = 1;\n  }\n}";
    expect(after(grown)).toEqual([grown.replace("this.a = 1;", ";")]);
  });
});

describe("the last value of a call", () => {
  it("is not handed over, when the call hands over two or more", () => {
    expect(after("const x = f(a, b);")).toEqual(["const x = f(a);"]);
    expect(after("const x = new Thing(a, b, c);")).toEqual(["const x = new Thing(a, b);"]);
    expect(after("const x = f(\n  first,\n  second,\n);")).toEqual(["const x = f(\n  first,\n);"]);
  });

  it("stays when it is the only one, or there is none", () => {
    expect(after("const x = f(a);")).toEqual([]);
    expect(after("const x = f();")).toEqual([]);
    expect(after("const x = new Thing;")).toEqual([]);
  });
});

describe("a field of an object", () => {
  it("is left out, one at a time, with the comma that went with it", () => {
    expect(after("const x = { a: b, c, ...rest };")).toEqual([
      "const x = { c, ...rest };",
      "const x = { a: b, ...rest };",
      "const x = { a: b, c };",
    ]);
    expect(after("const x = { only: a };")).toEqual(["const x = {  };"]);
    expect(after("const x = {\n  one: a,\n  two: b,\n};")).toEqual([
      "const x = {\n  two: b,\n};",
      "const x = {\n  one: a,\n};",
    ]);
  });

  it("is not tried when it holds nothing: left out, it holds nothing just the same", () => {
    expect(after("const x = { a: undefined, b: c };")).toEqual(["const x = { a: undefined };"]);
  });

  it("is not a method, which is code, and is not what takes an object apart", () => {
    expect(after("const x = { m() {}, get p() { return a; } };")).toEqual([]);
    expect(after("const { a, b } = x;")).toEqual([]);
  });
});

describe("an entry of a list", () => {
  it("is left out, one at a time", () => {
    expect(after("const x = [a, b, c];")).toEqual([
      "const x = [b, c];",
      "const x = [a, c];",
      "const x = [a, b];",
    ]);
    expect(after("const x = [a];")).toEqual(["const x = [];"]);
  });

  it("is not what takes a list apart", () => {
    expect(after("const [a, b] = x;")).toEqual([]);
  });
});
