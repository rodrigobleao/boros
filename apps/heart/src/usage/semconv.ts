/**
 * The OpenTelemetry semantic conventions release whose GenAI attributes shape the `llm_calls` table
 * (`gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.*`). Stored on every row, so
 * rows written under an older shape stay readable after this changes.
 */
export const OTEL_GENAI_SEMCONV_VERSION = "1.41.0";
