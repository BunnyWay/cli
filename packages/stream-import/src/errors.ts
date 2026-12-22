/** An error the user can fix (missing config, a rejected credential), with an optional hint. */
export class UserError extends Error {
  isUserError = true;
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
    this.name = "UserError";
  }
}

/** The Stream API answered with an error status. */
export class ApiError extends UserError {
  status: number;
  field?: string;
  validationErrors?: Array<{ field?: string; message?: string }>;
  constructor(
    message: string,
    status: number,
    field?: string,
    validationErrors?: Array<{ field?: string; message?: string }>,
  ) {
    super(message);
    this.status = status;
    this.field = field;
    this.validationErrors = validationErrors;
    this.name = "ApiError";
  }
}
