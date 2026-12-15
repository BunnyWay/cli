/** Someone can answer a prompt: stdin and stdout are terminals and the output is not JSON. */
export const isInteractive = (output?: string): boolean =>
  output !== "json" &&
  Boolean(process.stdin.isTTY) &&
  Boolean(process.stdout.isTTY);
