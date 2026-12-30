/**
 * The only way this server writes logs. It takes a fixed event name and a few
 * plain fields, never an error message, URL, header or email: any of those can
 * carry a token or bank text.
 */
type Field = string | number | boolean | undefined;

let sink: (line: string) => void = (line) => console.log(line);
export function setLogSink(next: (line: string) => void): void {
  sink = next;
}

export function log(event: string, fields: Record<string, Field> = {}): void {
  sink(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

/** An error's type, code and place in our code: enough to debug, with no message. */
export function errorFields(error: unknown): Record<string, Field> {
  if (!(error instanceof Error)) return { error: typeof error };
  const code = (error as { code?: unknown }).code;
  const frame = error.stack?.split('\n').find((l) => l.includes('/server/'))?.match(/server\/[\w./-]+:\d+/)?.[0];
  return { error: error.name, code: typeof code === 'string' || typeof code === 'number' ? code : undefined, where: frame };
}
