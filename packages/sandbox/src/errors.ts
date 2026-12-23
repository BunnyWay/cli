export class SandboxError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "SandboxError";
  }
}

/**
 * Thrown when no region was given and the nearest one with capacity could not
 * be determined. Pass `region` explicitly to proceed.
 */
export class RegionLookupError extends SandboxError {
  override name = "RegionLookupError";
}

export class HostKeyVerificationError extends SandboxError {
  override name = "HostKeyVerificationError";
}

/** Thrown when a command exceeds its timeout. Carries the output collected so far. */
export class CommandTimeoutError extends SandboxError {
  constructor(
    readonly timeoutMs: number,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(`Command timed out after ${timeoutMs}ms.`);
    this.name = "CommandTimeoutError";
  }
}
