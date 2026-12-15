const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface Spinner {
  text: string;
  stop(): void;
}

const live = new Set<{ clear(): void; draw(): void }>();

/** How many spinners are running; for tests. */
export const runningSpinners = (): number => live.size;

/** Write above any running spinner, so a line never lands on a half-drawn frame. */
export const aboveSpinners = (write: () => void): void => {
  for (const spin of live) spin.clear();
  write();
  for (const spin of live) spin.draw();
};

/** A spinner on stderr: silent when stdout is not a terminal, one `- text` line when stderr is not one. */
export const spin = (initial: string): Spinner => {
  let text = initial;
  let frame = 0;
  const animated = Boolean(process.stdout.isTTY && process.stderr.isTTY);
  const plain = Boolean(process.stdout.isTTY && !process.stderr.isTTY);
  const entry = {
    clear: () => {
      if (animated) process.stderr.write("\r\x1b[2K");
    },
    draw: () => {
      if (animated)
        process.stderr.write(
          `\r\x1b[2K${FRAMES[frame % FRAMES.length]} ${text}`,
        );
    },
  };
  if (plain) process.stderr.write(`- ${text}\n`);
  const timer = animated
    ? setInterval(() => {
        frame++;
        entry.draw();
      }, 80)
    : undefined;
  live.add(entry);
  entry.draw();
  return {
    get text() {
      return text;
    },
    set text(next: string) {
      text = next;
      entry.draw();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      entry.clear();
      live.delete(entry);
    },
  };
};
