/** Step events and printed lines merged in the order they happened; a line is placed before the events recorded after it was printed. Each line comes with how many step events had been recorded when it was printed. */
export const inOneOrder = (
  events: ReadonlyArray<{ readonly event: string; readonly label: string }>,
  lines: ReadonlyArray<readonly [string, number]>,
): ReadonlyArray<string> => {
  const merged: string[] = [];
  let line = 0;
  const linesUpTo = (count: number) => {
    for (; line < lines.length && (lines[line]?.[1] ?? 0) <= count; line += 1) {
      merged.push(lines[line]?.[0] ?? "");
    }
  };
  events.forEach((step, index) => {
    linesUpTo(index);
    merged.push(`${step.event} ${step.label}`);
  });
  linesUpTo(events.length);
  return merged;
};
