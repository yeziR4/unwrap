/** An error that is safe to show to the person using the app. */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what = "That link") => new AppError("not_found", `${what} was not found.`, 404);
