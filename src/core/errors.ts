export class LocalizedError extends Error {
  constructor(
    readonly english: string,
    message: string,
  ) {
    super(message);
  }
}

export function englishError(error: unknown): Error {
  return error instanceof LocalizedError
    ? new Error(error.english)
    : error instanceof Error
      ? error
      : new Error(String(error));
}
