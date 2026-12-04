/**
 * The version picker of a Trusted List page (DESIGN.md §20).
 *
 * A list and its versions share one page: the picker selects the version shown,
 * the latest by default. It sits in the hero's meta line, beside the version's
 * dates. Every option is the permanent version URL `/lists/<key>/versions/<n>`,
 * reached through `?version=<n>`, which the server redirects there — so the
 * picker works without script, and the address bar always names the version on
 * screen. A list with one version has nothing to pick, so it names the version
 * as text instead.
 */

export interface PickerVersion {
  readonly sequenceNumber: number;
  readonly issueDate: string;
}

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** An ISO 8601 date or date-time as `DD/MM/YYYY` (DESIGN.md §3); other input unchanged. */
export function displayDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

/**
 * A timestamp as `DD MMM YYYY, HH:mm` (DESIGN.md §3), in UTC. Accepts ISO 8601
 * and the `Dec  1 09:06:30 2026 GMT` form of X.509 validity; anything that does
 * not parse is returned unchanged.
 */
export function displayDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/**
 * The version control of the hero's meta line: a select of every version when
 * there is more than one, else the version named as text.
 *
 * @param versions every published version, oldest first, never empty
 * @param selected the version shown on the page
 */
export function versionPickerHtml(
  listKey: string,
  versions: readonly PickerVersion[],
  selected: number,
): string {
  if (versions.length < 2)
    return `<span>Version <span class="data">${selected}</span></span>`;
  const latest = versions[versions.length - 1]!.sequenceNumber;
  const options = [...versions]
    .reverse()
    .map(
      (version) =>
        `<option value="${version.sequenceNumber}"${version.sequenceNumber === selected ? " selected" : ""}>${version.sequenceNumber} · ${escape(displayDateTime(version.issueDate))}${version.sequenceNumber === latest ? " · latest" : ""}</option>`,
    )
    .join("");
  return `<form class="version-picker" method="get" action="/lists/${encodeURIComponent(listKey)}">
  <label>Version <select name="version" onchange="this.form.submit()">${options}</select></label>
  <noscript><button class="btn btn-sm btn-outline-on-primary" type="submit">Show</button></noscript>
</form>`;
}
