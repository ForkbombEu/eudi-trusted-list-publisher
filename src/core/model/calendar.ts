/**
 * Calendar-month arithmetic for NextUpdate windows.
 *
 * TS 119 602 (Tables D.1 to I.1: "The maximum value between the list issue
 * date and time and the next update shall be 6 months") and TS 119 612
 * (clause 5.3.15) state the window in months without defining a month. The
 * Publisher reads it as calendar months added to the UTC issue instant, with
 * the day clamped to the last day of the target month when that month is
 * shorter. That is the dateTime + duration algorithm of W3C XML Schema
 * (1.0 Part 2 Appendix E, "Adding durations to dateTimes"; 1.1 Part 2
 * Appendix E.3.3), the datatype both standards use for these fields.
 *
 * `Date.setUTCMonth` does not clamp: August 31 plus six months rolls over into
 * March 3, silently widening the window by up to three days. Every generator
 * and validator uses this helper instead, so a default NextUpdate is always
 * one the validator accepts and an over-long window is never accepted.
 */

/**
 * `instant` plus `months` calendar months in UTC. The time of day, including
 * milliseconds, is preserved; the day is clamped to the target month's last
 * day (August 31 + 6 → February 28, or 29 in a leap year).
 */
export function addUtcCalendarMonths(instant: Date, months: number): Date {
  const monthIndex = instant.getUTCMonth() + months;
  const year = instant.getUTCFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(instant.getUTCDate(), lastDay),
      instant.getUTCHours(),
      instant.getUTCMinutes(),
      instant.getUTCSeconds(),
      instant.getUTCMilliseconds(),
    ),
  );
}
