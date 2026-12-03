# Defensive security review

This review covers the local branch, source, locked package graphs, and isolated
tests. Production perimeter controls and merchant accounts require staging
verification.

| ID | Severity | Finding and disposition |
| --- | --- | --- |
| S-01 | Critical | The original lockfile pinned an affected Next.js build. The upgrade pins Next.js and matching lint config at 16.4.5. It also takes a patched sharp and overrides the affected source map dependency. [Next.js advisory](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) · [sharp advisory](https://github.com/lovell/sharp/security/advisories/GHSA-wq5f-xc86-pv6w) |
| S-02 | Critical | The development lockfile also had a Windows `cross-spawn` advisory. Targeted development package updates cleared the full npm audit. [Maintainer advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| S-03 | Medium | Notification console messages contained addresses, phone numbers, and support text. The console now logs event identifiers. Notification records remain behind the existing staff model permission. |
| S-04 | Medium | Production request throttles used a cache local to each process. Production now shares Redis across instances. Confirm proxy count and ingress rate limits in staging. |
| S-05 | Low | Some authenticated API responses omitted an explicit cache rule. These responses now use `private, no-store`. |

The review checked model permissions, order ownership, write serializers,
OAuth exchange and linking, JWT refresh, callback authentication and replay,
frontend response headers, and the private database role boundary. Tests cover
ordering and concurrency on PostgreSQL, including attempts to read another
customer's order. The new tables follow the existing RLS and grant policy.

Bandit flagged the Click protocol's required MD5 signature calculation. It
remains isolated in the adapter with constant time comparison and callback
validation. The assistant HTTP call flagged by Bandit supplies an explicit
bounded timeout. Neither scanner output establishes a remotely reachable flaw.

Remaining acceptance work includes real provider sandbox validation, proxy
and TLS verification, token storage review for any future same-origin session
topology, and operator procedures for settlement and refunds.
