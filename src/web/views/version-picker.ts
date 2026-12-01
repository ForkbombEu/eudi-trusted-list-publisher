/**
 * The version picker that opens a Trusted List page (DESIGN.md §20).
 *
 * A list and its versions share one page: the picker selects the version shown
 * below it, the latest by default. Every option is the permanent version URL
 * `/lists/<key>/versions/<n>`, reached through `?version=<n>`, which the server
 * redirects there — so the picker works without script, and the address bar
 * always names the version on screen.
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

/** An ISO 8601 date or date-time as `DD/MM/YYYY` (DESIGN.md §3); other input unchanged. */
export function displayDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

/**
 * The picker's form row and, for an older version, the notice naming the
 * latest. It sits at the top of the version section, under its intro.
 *
 * @param versions every published version, oldest first, never empty
 * @param selected the version shown on the page
 */
export function versionPickerHtml(
  listKey: string,
  versions: readonly PickerVersion[],
  selected: number,
): string {
  const latest = versions[versions.length - 1]!.sequenceNumber;
  const listPath = `/lists/${encodeURIComponent(listKey)}`;
  const options = [...versions]
    .reverse()
    .map(
      (version) =>
        `<option value="${version.sequenceNumber}"${version.sequenceNumber === selected ? " selected" : ""}>${version.sequenceNumber} · ${escape(displayDate(version.issueDate))}${version.sequenceNumber === latest ? " · latest" : ""}</option>`,
    )
    .join("");
  const olderNotice =
    selected === latest
      ? ""
      : `
    <div class="notice notice-info">You are viewing version ${selected}. The latest is <a href="${listPath}">version ${latest}</a>.</div>`;
  return `
<form class="form-row version-picker" method="get" action="${listPath}">
  <label class="form-field form-field-grow">
    <span class="subsection-heading">Choose a version</span>
    <select name="version" onchange="this.form.submit()">${options}</select>
  </label>
  <button class="btn btn-primary btn-lg" type="submit">Show</button>
</form>${olderNotice}`;
}
