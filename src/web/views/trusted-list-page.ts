/**
 * The one page of a Trusted List, shared by both standards (DESIGN.md §20).
 *
 * The page is a record to scan, not a landing page. The hero names the list,
 * offers its main artifact and, in its meta line, the version shown: the
 * picker, whether it is the latest, and its dates. The Trust Inspector verdict
 * follows straight away, then the broken-list explanation for a broken version,
 * the entities, the details and the downloads, all on one wash with a tighter
 * rhythm than the landing pages (`.tl-page`). Data is laid out on the section
 * in the table style; the only cards are the download link cards (DESIGN.md
 * §8, §11).
 */
import { countChip, pageHero, pageSection } from "./layout.js";
import { brokenBadge } from "./broken-list.js";
import {
  inspectorDescriptionHtml,
  inspectorPanelHtml,
  inspectorVerdictHtml,
} from "./inspector-panel.js";
import type { InspectorEvaluation } from "../../core/inspector/inspector.js";
import {
  displayDateTime,
  versionPickerHtml,
  type PickerVersion,
} from "./version-picker.js";

export interface TrustedListDownload {
  readonly label: string;
  readonly href: string;
  /** Saved file name; absent when the link opens the document instead. */
  readonly fileName?: string;
}

export interface TrustedListPage {
  readonly listKey: string;
  /** Published SchemeName, or the list key when the list has none. */
  readonly schemeName: string;
  readonly sequenceNumber: number;
  /** Every published version, oldest first, never empty. */
  readonly versions: readonly PickerVersion[];
  readonly issueDate: string;
  readonly nextUpdate: string;
  readonly broken: boolean;
  /** `brokenListSectionHtml()` for this version; empty when it is healthy. */
  readonly brokenSection: string;
  /** The hero's one action, the JSON or XML artifact. */
  readonly primaryDownload: TrustedListDownload;
  /** The stored evaluation; null when none is stored for this version. */
  readonly inspector: InspectorEvaluation | null;
  /** `fixtureExpectationsHtml()` for this version; empty when it is healthy. */
  readonly fixtureExpectations: string;
  /**
   * The administrator's re-assess control. Absent for every other reader and
   * whenever no Inspector is configured, so the page never offers an action
   * that cannot run.
   */
  readonly reassess?: TrustedListReassess;
  readonly entityCount: number;
  readonly entities: string;
  /** Tables, each under an `h3.subsection-heading`. */
  readonly details: string;
  readonly downloads: readonly TrustedListDownload[];
  /** One line on the artifacts, as HTML. */
  readonly downloadsNote: string;
  /** The artifact hash table. */
  readonly hashes: string;
}

export interface TrustedListReassess {
  /** The form's POST target. */
  readonly action: string;
  /** A notice about the last attempt, shown above the Inspector evidence. */
  readonly notice?: {
    readonly kind: "error" | "warning";
    readonly text: string;
  };
}

function reassessNoticeHtml(reassess: TrustedListReassess | undefined): string {
  const notice = reassess?.notice;
  return notice
    ? `<div class="notice notice-${notice.kind}" role="alert">${escape(notice.text)}</div>`
    : "";
}

/** The Re-assess button, at the end of the Trust Inspector title row. */
function reassessFormHtml(reassess: TrustedListReassess | undefined): string {
  return reassess
    ? `<form class="section-intro-action" method="post" action="${escape(reassess.action)}"><button class="btn btn-outline btn-md" type="submit">Re-assess</button></form>`
    : "";
}

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function downloadAttribute(download: TrustedListDownload): string {
  return download.fileName ? ` download="${escape(download.fileName)}"` : "";
}

export function trustedListPageHtml(page: TrustedListPage): string {
  const latest = page.versions[page.versions.length - 1]!.sequenceNumber;
  const latestNote =
    page.sequenceNumber === latest
      ? '<span class="badge badge-assurance">Latest</span>'
      : `<a href="/lists/${encodeURIComponent(page.listKey)}">Latest is version ${latest}</a>`;
  const hero = pageHero({
    title: `${escape(page.schemeName)}${page.broken ? ` ${brokenBadge()}` : ""}`,
    description: `<p>Trusted List <span class="data">${escape(page.listKey)}</span></p>`,
    actions: `<a class="btn btn-lg btn-on-primary" href="${page.primaryDownload.href}"${downloadAttribute(page.primaryDownload)}>Download ${escape(page.primaryDownload.label)}</a>`,
    meta: `<div class="tl-version">${[
      versionPickerHtml(page.listKey, page.versions, page.sequenceNumber),
      latestNote,
      `<span>Issued ${escape(displayDateTime(page.issueDate))}</span>`,
      `<span>Next update ${escape(displayDateTime(page.nextUpdate))}</span>`,
    ].join('<span aria-hidden="true">·</span>')}</div>`,
  });

  const links = page.downloads
    .map(
      (download) => `
  <a class="link-card" href="${download.href}"${downloadAttribute(download)}>
    <h3>${escape(download.label)}</h3>
    <p class="link-card-url">${escape(download.href)}</p>
  </a>`,
    )
    .join("");

  const inspector = pageSection(
    `${reassessNoticeHtml(page.reassess)}${inspectorPanelHtml(page.inspector)}${page.fixtureExpectations}`,
    {
      intro: {
        title: `Trust Inspector ${inspectorVerdictHtml(page.inspector)}`,
        aside: reassessFormHtml(page.reassess),
        description: inspectorDescriptionHtml(page.inspector),
      },
    },
  );
  const entities = pageSection(page.entities, {
    intro: {
      title: "Entities &amp; Services",
      aside: countChip(page.entityCount),
    },
  });
  const details = pageSection(page.details, { intro: { title: "Details" } });
  const downloads = pageSection(
    `
<nav class="link-cards" aria-label="Downloads">${links}
</nav>
<h3 class="subsection-heading">Artifact Hashes</h3>
${page.hashes}`,
    { intro: { title: "Downloads", description: page.downloadsNote } },
  );

  return `${hero}
<div class="tl-page">${inspector}${page.brokenSection}${entities}${details}${downloads}
</div>`;
}
