/** An error the user can fix (missing config, a rejected credential), with an optional hint. */
export class UserError extends Error {
  isUserError = true;
  constructor(
    message: string,
    public hint?: string,
  ) {
    super(message);
    this.name = "UserError";
  }
}

/** The Stream API answered with an error status. */
export class ApiError extends UserError {
  constructor(
    message: string,
    public status: number,
    public field?: string,
    public validationErrors?: Array<{ field?: string; message?: string }>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
