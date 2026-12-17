// Codex formats retries in the host's local time. Claude prints a timezone
// and omits the year. Persist only a future instant we can resolve from the text.
const [provider, ...files] = process.argv.slice(2);
const observed = Temporal.Now.instant();
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

function resetInstant(line: string): Temporal.Instant | undefined {
  let clock: string;
  let date: string | undefined;
  let zone = Temporal.Now.timeZoneId();
  if (provider === "codex") {
    if (!/^ERROR: You['’]ve hit your usage limit(?: for |[.!]|$)/i.test(line)) return;
    const retry = line.match(/\btry again at (?:(\w{3} \d{1,2}(?:st|nd|rd|th), \d{4}) )?(\d{1,2}:\d{2} [AP]M)\.$/i);
    if (!retry) return;
    [, date, clock] = retry;
  } else {
    const retry = line.match(/^(?:Error: )?You['’]ve hit your (?:weekly|session|5-hour) limit · resets (?:(\w{3} \d{1,2}), )?(\d{1,2}(?::\d{2})?[ap]m) \(([^()]+)\)$/i);
    if (!retry) return;
    [, date, clock, zone] = retry;
  }
  const time = clock.match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])m$/i)!;
  const hours = Number(time[1]);
  if (hours < 1 || hours > 12) return;
  const hour = hours % 12 + (time[3].toLowerCase() === "p" ? 12 : 0);
  const minute = Number(time[2] ?? 0);

  const today = observed.toZonedDateTimeISO(zone).toPlainDate();
  let resetDate = today;
  if (date) {
    const [monthName, day, year] = date.match(/[A-Za-z]{3}|\d+/g)!;
    const month = months.indexOf(monthName.toLowerCase()) + 1;
    resetDate = Temporal.PlainDate.from({ year: Number(year ?? today.year), month, day: Number(day) }, { overflow: "reject" });
    if (!year && Temporal.PlainDate.compare(resetDate, today) < 0) {
      resetDate = resetDate.add({ years: 1 });
      // A weekly reset can cross New Year. Reject dates outside that window.
      if (Temporal.PlainDate.compare(resetDate, today.add({ days: 7 })) > 0) return;
    }
  }
  return Temporal.ZonedDateTime.from({
    timeZone: zone, year: resetDate.year, month: resetDate.month, day: resetDate.day, hour, minute,
  }, { disambiguation: "reject", overflow: "reject" }).toInstant();
}

for (const file of files) {
  if (!(await Bun.file(file).exists())) continue;
  for (const line of (await Bun.file(file).text()).split("\n")) {
    try {
      const reset = resetInstant(line.trim());
      if (reset && Temporal.Instant.compare(reset, observed) > 0) {
        console.log(Math.floor(reset.epochMilliseconds / 1000));
        process.exit(0);
      }
    } catch (error) {
      // Invalid dates, unknown zones and ambiguous DST times cannot be cached.
      if (!(error instanceof RangeError)) throw error;
    }
  }
}
