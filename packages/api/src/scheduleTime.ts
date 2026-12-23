// Convert a wall-clock input in an IANA zone without depending on the browser's zone.
// Invalid DST gaps and ambiguous repeated times are rejected rather than guessed.
export function zonedScheduleTime(local: string, timeZone: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local))
    throw Error("Enter a date and time.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const target = Date.parse(local + ":00Z");
  if (!Number.isFinite(target)) throw Error("Enter a valid date.");
  const wall = (at: number) => {
    const fields = Object.fromEntries(
      parts.formatToParts(at).map((part) => [part.type, part.value])
    );
    return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
  };
  let instant = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const rendered = wall(instant);
    if (rendered === local) {
      if (
        wall(instant - 3600000) === local ||
        wall(instant + 3600000) === local
      )
        throw Error(
          "This local time occurs twice. Choose a different time around the clock change."
        );
      return new Date(instant);
    }
    instant += target - Date.parse(rendered + ":00Z");
  }
  throw Error(
    "This local time does not exist because of a clock change. Choose another time."
  );
}

export function formatScheduleInput(date: Date, timeZone: string) {
  const fields = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value])
  );
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}
