import type { IncomingMessage, ServerResponse } from "node:http";

/** The parts of Express's request and response the GitHub routes use (no @types/express). */
export interface HttpRequest extends IncomingMessage {
  path: string;
  protocol: string;
  query: Record<string, unknown>;
  rawBody?: Buffer;
  get(name: string): string | undefined;
}
export interface HttpResponse extends ServerResponse {
  status(code: number): this;
  type(contentType: string): this;
  send(body: string | Buffer): this;
}
