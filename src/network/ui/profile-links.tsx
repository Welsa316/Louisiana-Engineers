/**
 * The links someone added to their profile, one per line: what it is, then
 * the address. Used on a profile, in the sign-up preview, in an administrator's
 * review and in a mentor's view of a request. A professional's LinkedIn is a
 * contact method and is listed with those instead.
 */

const SITES: Record<string, string> = {
  "github.com": "GitHub",
  "gitlab.com": "GitLab",
  "linkedin.com": "LinkedIn",
  "x.com": "X",
  "twitter.com": "X",
  "instagram.com": "Instagram",
  "facebook.com": "Facebook",
  "youtube.com": "YouTube",
  "scholar.google.com": "Google Scholar",
  "orcid.org": "ORCID",
  "researchgate.net": "ResearchGate",
  "medium.com": "Medium",
  "behance.net": "Behance",
};

function siteName(url: string): string {
  try {
    return SITES[new URL(url).hostname.replace(/^(www|m)\./, "")] ?? "Link";
  } catch {
    return "Link";
  }
}

const bare = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

export function ProfileLinks({
  linkedin = null,
  website = null,
  links,
}: {
  linkedin?: string | null;
  website?: string | null;
  links: string[];
}) {
  const rows = [
    ...(linkedin ? [{ label: "LinkedIn", url: linkedin }] : []),
    ...(website ? [{ label: "Website", url: website }] : []),
    ...links.map((url) => ({ label: siteName(url), url })),
  ];
  return (
    <ul className="pn-links">
      {rows.map(({ label, url }) => (
        <li key={`${label} ${url}`}>
          <span className="pn-links-label">{label}</span>
          {/^https:\/\//i.test(url) ? (
            <a className="link" href={url} target="_blank" rel="noopener noreferrer nofollow ugc">
              {bare(url)}
            </a>
          ) : (
            <span>{url}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
