/**
 * The one page of a Trusted List, shared by both standards (DESIGN.md §20).
 *
 * The hero names the list and offers its main downloads. The first section is
 * the version: its title, dates, the version picker and a row of metric cards.
 * The data follows in sections of its own, laid out on the section in the
 * table style rather than inside cards: a card is kept only for the downloads,
 * which are link cards (DESIGN.md §8, §11). The Trust Inspector section is
 * not a card: its verdict pill sits beside the title and only errors follow.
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
  displayDate,
  versionPickerHtml,
  type PickerVersion,
} from "./version-picker.js";

export interface TrustedListMetric {
  /** A measure, or a one-word state such as `Valid`. */
  readonly value: string;
  readonly label: string;
}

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
  /** Every published version, oldest first. */
  readonly versions: readonly PickerVersion[];
  readonly issueDate: string;
  readonly nextUpdate: string;
  readonly broken: boolean;
  /** `brokenListSectionHtml()` for this version; empty when it is healthy. */
  readonly brokenSection: string;
  readonly metrics: readonly TrustedListMetric[];
  /** The hero's main action, e.g. the JSON or XML artifact. */
  readonly primaryDownload: TrustedListDownload;
  /** `/api/v1/…/inspector` of this version. */
  readonly inspectorHref: string;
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
  /** One paragraph on the artifacts, as HTML. */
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
  const latest = page.versions[page.versions.length - 1]?.sequenceNumber;
  const hero = pageHero({
    title: `${escape(page.schemeName)}${page.broken ? ` ${brokenBadge()}` : ""}`,
    description: `<p>Trusted List <span class="data">${escape(page.listKey)}</span></p>`,
    actions: `<a class="btn btn-lg btn-on-primary" href="${page.primaryDownload.href}"${downloadAttribute(page.primaryDownload)}>Download ${escape(page.primaryDownload.label)}</a>
<a class="btn btn-lg btn-outline-on-primary" href="${page.inspectorHref}?view=1">Inspector report</a>`,
  });

  const version = pageSection(
    `
${versionPickerHtml(page.listKey, page.versions, page.sequenceNumber)}
<div class="trust-notice"><strong>Trust not evaluated.</strong> Signatures are verified cryptographically but signer trust is not evaluated by this tool.</div>
<div class="metric-grid">${page.metrics
      .map(
        (metric) => `
  <div class="card"><strong class="metric-value">${escape(metric.value)}</strong><span class="eyebrow">${escape(metric.label)}</span></div>`,
      )
      .join("")}
</div>`,
    {
      intro: {
        title: `Version <span class="data">${page.sequenceNumber}</span>`,
        aside:
          page.sequenceNumber === latest
            ? '<span class="badge badge-assurance">Latest</span>'
            : "",
        description: `<p>Issued <span class="data">${escape(displayDate(page.issueDate))}</span> · next update <span class="data">${escape(displayDate(page.nextUpdate))}</span></p>`,
      },
    },
  );

  const links = page.downloads
    .map(
      (download) => `
  <a class="link-card" href="${download.href}"${downloadAttribute(download)}>
    <h3>${escape(download.label)}</h3>
    <p class="link-card-url">${escape(download.href)}</p>
  </a>`,
    )
    .join("");

  return `${hero}${version}${page.brokenSection}${pageSection(
    `${reassessNoticeHtml(page.reassess)}${inspectorPanelHtml(page.inspector)}${page.fixtureExpectations}`,
    {
      white: true,
      intro: {
        title: `Trust Inspector ${inspectorVerdictHtml(page.inspector)}`,
        aside: reassessFormHtml(page.reassess),
        description: inspectorDescriptionHtml(page.inspector),
      },
    },
  )}${pageSection(page.entities, {
    intro: {
      title: "Entities &amp; Services",
      aside: countChip(page.entityCount),
    },
  })}${pageSection(page.details, { white: true, intro: { title: "Details" } })}${pageSection(
    `
<nav class="link-cards" aria-label="Downloads">${links}
</nav>
<h3 class="subsection-heading">Artifact Hashes</h3>
${page.hashes}`,
    { intro: { title: "Downloads", description: page.downloadsNote } },
  )}`;
}
