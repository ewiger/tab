/** The command that sets the person's name, which the server asks for. */
export const SET_NAME_COMMAND = "tab settings set name NAME";

/**
 * A failed call to the API. `status` is the HTTP status, or 0 when nothing
 * answered; `message` is the server's own `error` text when it sent one;
 * `reason` is the short code a refused card write carries.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly reason: string | null;

  constructor(status: number, message: string, reason: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.reason = reason;
  }

  /** Nothing answered as a Tab server. */
  get unreachable(): boolean {
    return this.status === 0;
  }
}

/**
 * The 409 the server answers when the person's name is not set: an
 * `ApiError`, or a failed read's `{status, error}`. Another 409, such as a
 * project without a vault, is not this one.
 */
export function isNameUnset(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 409 && error.message.includes("settings set name");
  if (typeof error !== "object" || error === null || !("status" in error) || !("error" in error)) return false;
  return error.status === 409 && typeof error.error === "string" && error.error.includes("settings set name");
}

/** The message to show a person for any failure. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
