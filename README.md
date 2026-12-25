# NICHE BLOOMS — Smart Bill Hub

Private billing, installment tracking, and PromptPay QR bill-preview application for **NICHE BLOOMS**, designed for free-tier-first operations.

## 1. Project Overview

Smart Bill Hub centralizes customer records, installment contracts, payment tracking, overdue/upcoming summaries, and Thai bill-message previews for internal operations while preserving existing receipt, invoice, and card templates.

## 2. Key Features

- Google OAuth sign-in via Supabase with server-side `ALLOWED_EMAILS` allow-listing (fail-closed when empty).
- Customer management (create, view, update, and delete when no contracts reference the customer).
- Installment contract lifecycle (schedule generation, close/reopen, installment edits).
- Payment recording, filtering, and deletion.
- Bill previews, Thai Messenger copy text, and EMVCo PromptPay QR image generation.
- Settings management for PromptPay display name and late/collection fee rates.

## 3. Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Recharts, Lucide React
- **Backend / Serverless:** Node.js HTTP handler on Vercel (`api/index.js`, `api/[...path].js`)
- **Database & Auth:** Supabase (PostgreSQL, Google OAuth)
- **Billing & QR:** `promptpay-qr`, `qrcode`

## 4. System Architecture

- Browser clients (`src/lib/supabase.ts`, `src/lib/api.ts`) authenticate via Supabase Auth, mirror the access token into `sessionStorage`, and send `Authorization: Bearer <token>` on protected `/api/*` requests.
- Vercel rewrites `/api/:path*` to `/api` via `vercel.json`.
- `api/index.js` validates tokens against Supabase using a publishable/anon key and reads/writes `smartbill_*` tables via `SUPABASE_SERVICE_ROLE_KEY`.

## 5. Repository Structure

- `api/` — Serverless API entrypoints (`index.js`, `[...path].js`).
- `src/` — React UI, pages, modals, types, and API/Supabase clients.
- `server/lib/` — TypeScript domain helpers (`billing.ts`, `promptpay.ts`, `store.ts`).
- `scripts/` — Utility and seed scripts (`deepen-logo.ts`, `gen-seed.ts`, `gen-seed-csv.ts`).
- `tests/` — Node test and domain test suites (`api.test.js`, `payments.test.js`, `supabase.test.js`, `domain.test.ts`).
- `public/` — Static assets, logos, and existing HTML invoice/receipt/card templates (preserved).
- `supabase_*.sql` & `migrate.js` — Schemas, RLS helper script, and JSON-to-Supabase migration utility.

## 6. Installation

```bash
npm install
```

## 7. Environment Variables

Configured from `env.example` (free-tier compatible):

| Variable | Required | Purpose |
|---|---:|---|
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Server-only Supabase database access |
| `SUPABASE_ANON_KEY` | Yes | Publishable/anon key for browser OAuth and token verification |
| `ALLOWED_EMAILS` | Yes | Comma-separated allow-listed Google emails (empty denies access) |
| `PROMPTPAY_ID` | Yes | Fallback PromptPay identifier |
| `PROMPTPAY_NAME` | No | Fallback payee display name |
| `BASE_URL` | No | Public application URL |
| `SLIPOK_API_KEY` | No | Legacy placeholder in `env.example` (no active route in `api/index.js`) |
| `SLIPOK_BRANCH_ID` | No | Legacy placeholder in `env.example` (no active route in `api/index.js`) |
| `VITE_SUPABASE_URL` | No | Optional build-time Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | No | Optional build-time publishable/anon key |

## 8. Local Development

```bash
npm run lint
npm run build
npm test
```

## 9. Authentication and Authorization

- Public endpoints: `GET /api`, `GET /api/public/auth-config`, `GET /api/public/settings`.
- All other `/api/*` endpoints require a valid Supabase Bearer token and an email listed in `ALLOWED_EMAILS` (`401` when missing/invalid, `403` when not allow-listed).

## 10. Supabase Database Architecture

- Active tables (`supabase_smartbill_schema.sql`): `smartbill_customers`, `smartbill_contracts`, `smartbill_installments`, `smartbill_payments`, `smartbill_settings` (seeded with `key = 'main'`).
- RLS helper (`supabase_enable_rls.sql`): Enables Row Level Security on existing tables without adding `anon` policies.
- Legacy tables (`supabase_schema.sql`): `page_users`, `payment_history`, `sent_log` (not wired to active routes in `api/index.js`).

## 11. Vercel Deployment Overview

1. Connect the repository to Vercel and configure the environment variables above.
2. Deploy the production branch using `vercel.json` routing.
3. Verify `/api` health, auth rejection on protected routes, and allow-listed Google sign-in.

## 12. Available API Endpoints

- `GET /api` — Health check.
- `GET /api/public/auth-config` — Public Supabase URL and publishable/anon key.
- `GET /api/public/settings` — Public payee display name.
- `GET /api/overview` — Dashboard summary and queues.
- `GET /api/collect` — Monthly collection rows.
- `GET / POST /api/customers`, `GET / PUT / DELETE /api/customers/:id` — Customer CRUD.
- `POST /api/contracts`, `PUT /api/contracts/:id/close`, `PUT /api/contracts/:id/reopen` — Contract lifecycle.
- `PUT /api/installments/:contractId/:no` — Installment edits.
- `GET / POST /api/payments`, `DELETE /api/payments/:id` — Payment records.
- `POST /api/bills/preview`, `POST /api/bills/preview-customer`, `POST /api/bills/qr` — Bill and QR generation.
- `GET / PUT /api/settings` — Billing settings.

## 13. Testing and Build Commands

Defined in `package.json`:

- `npm run lint` — `tsc --noEmit`
- `npm run build` — `tsc --noEmit && vite build`
- `npm test` — `node --test tests/api.test.js tests/supabase.test.js tests/payments.test.js && tsx tests/domain.test.ts`

## 14. Security Considerations

- Never commit `.env*`, service-role keys, customer exports, or payment slips.
- Confirm RLS policies directly in the Supabase dashboard.
- Review whether PromptPay identifiers should remain in authenticated bill-preview responses.

## 15. Maintenance Guidelines

- Keep changes scoped and preserve existing API contracts and invoice/receipt templates.
- Back up Supabase data before running `migrate.js`.

## 16. Troubleshooting

- `501` on `/api/public/auth-config`: Check `SUPABASE_URL` and a valid publishable/anon key.
- `403` on protected routes: Confirm the signed-in Google email is listed in `ALLOWED_EMAILS`.
- Missing settings errors: Verify `smartbill_settings` contains a `main` row.

## 17. Project Status

Active private production application (cleaned copy).

## 18. License

No license file is present in the repository; all rights are reserved unless stated otherwise.
