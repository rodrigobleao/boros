/**
 * The image that the tests of containers run in: small, with a shell and the few programs that the
 * script of a gate needs. It is named by its content, so the tests run the same thing everywhere.
 * boros pulls no image, so these tests run only where this one already is: `docker pull` it first.
 */
export const TEST_IMAGE =
  "busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028";
