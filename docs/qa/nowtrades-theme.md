# NowTrades colour continuity

The approved homepage, not the old EventFlow palette, is the design reference. This change concerns colour and shared visual roles, not a redesign of page layout or a change to account, provider, calendar or payment behaviour.

| Role | NowTrades reference | How it is used |
| --- | --- | --- |
| Ink and dark surface | `#10283A` | Headings, body emphasis, dark heroes and labels on amber |
| Filled primary action | `#FFB020` | Main button, selected control or tab where a filled highlight is appropriate |
| Filled primary hover | `#E99C25` | Hover/pressed feedback with the same dark label |
| Warm surface | `#FFF6E6` | Supporting strip, selected tint and low-emphasis branded background |
| Muted text | `#526779` | Supporting copy on white or cream, subject to the actual contrast pair |
| Accent text / dark active | `#934900` / `#743A00` | Readable link, selected text or icon on light surfaces; not the default CTA fill |
| Focus outline | `#B56A08` | Visible focus on a light surface, with a contrast-appropriate alternative on dark surfaces |
| Cool neutral tint / border | `#EAF0F2` / `#DCE4EA` | Supporting borders and neutral navigation or card tints |

Use navy text rather than white on bright amber. Green for success or online state, red errors, category or chart distinctions, provider brand marks, photographs, and explicitly chosen trade-business colours are not old NowTrades branding. Preserve labels and icons, rather than relying on colour alone. Preserve the stored legacy identifier for the default supplier preset so existing profiles remain compatible without rendering the old accent by default.

## Route and state coverage

- Public: homepage, trade search, supplier/package and marketplace pages, public calendar filters, Community, guides and active articles, location/category directories, help/legal/partner and checkout-result pages. Compare actual button, hero, filter, hover and link colours; separately retain calendar event-category colours and payment provider marks. Local checkout verification is visual only, with outgoing requests blocked; no payments were initiated.
- Signed in: customer and trade dashboards, project planner, budget and timeline, private trade calendar, profile editing, messages/notifications and settings. Validate with synthetic accounts, using keyboard controls, normal search and edit journeys and real local PostgreSQL where the route depends on it.
- Authentication and admin: sign-in, signup and verification/recovery, account settings, common admin shell/dashboard, supplier details, media, package and marketplace tools. Validate the active form/tab/action, mobile navigation, permissions, and separation of analytic and moderation statuses from branding.
- Source and caching: shared roles are in the existing brand stylesheet. Page-level themes consume them or provide the same fallback values. Update active asset references and lazy loaders together, rebuild and verify the generated Community shells, check active article chrome, and bump the preview service-worker cache when old shared CSS could otherwise persist.

## Limits

Exact baseline for comparisons is staged merge `6f78c0b` on 17 December 2026. Independent Chromium captured 21 route examples at 390px and 1440px using synthetic sessions. A sample and a route matrix are evidence of the routes and states they actually exercise, not proof of every user-specific page or legal/provider workflow. Retired EventFlow templates and the already correct wordmark art are not recoloured unnecessarily. No live payments, provider emails, production deployment or real customer edits form part of this change.
