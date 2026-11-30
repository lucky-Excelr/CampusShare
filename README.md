# CampusShare — Campus Peer-to-Peer Equipment Sharing & Rental Platform

CampusShare connects college students who own unused academic, electronics, lab, and daily-use items with fellow students on campus who need them temporarily.

**Tech Stack:** HTML5 · CSS3 · Vanilla JavaScript (ES6) · Vite · Supabase (PostgreSQL, Auth, Storage, RLS, Realtime, RPCs) · Vercel

---

## 1. Local Development Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment variables:**
   - Copy `.env.example` to `.env` and fill in your Supabase project values:
     ```env
     VITE_SUPABASE_URL=https://your-project-ref.supabase.co
     VITE_SUPABASE_ANON_KEY=your-supabase-publishable-or-anon-key
     ```
   - Never expose your Supabase `service_role` key in `.env` or any frontend file.

---

## 2. Supabase Database, Storage & Security Setup

Open your **Supabase Dashboard → SQL Editor** and run the migration scripts in exact order:

1. `supabase/migrations/001_schema.sql` — Creates all 16 PostgreSQL tables, constraints, indexes, `updated_at` triggers, and enables Realtime on `messages` and `notifications`.
2. `supabase/migrations/002_rls_and_storage.sql` — Enables Row Level Security (RLS) on all 16 tables, adds role/verification privilege protection triggers, protects private PII columns, and creates Storage buckets (`id-cards` private, `condition-photos` private, `item-images` public, `request-images` public) with Storage policies.
3. `supabase/migrations/003_functions.sql` — Creates all atomic transactional PostgreSQL RPCs (overlapping booking prevention, server-side rental pricing, simulated checkout & refund release, OTP pickup/return handover, offer-to-booking conversion, verified reviews, chat, and admin management).
4. `supabase/seed.sql` — Seeds the 11 campus equipment categories.

### Authentication & Redirect URLs
In **Supabase Dashboard → Authentication → URL Configuration**:
- **Site URL:** `https://your-vercel-app.vercel.app` (or `http://localhost:5173` during local development)
- **Redirect URLs:** add all of the following:
  - `http://localhost:5173/**`
  - `https://your-vercel-app.vercel.app/**`
  - `https://your-vercel-app.vercel.app/frontend/pages/login.html`

> **Tip (Email Confirmation):** CampusShare gates student actions using **Admin ID Card Verification**. If you want students to log in immediately after registering (showing the *Pending Verification* banner on the Student Dashboard), disable **Confirm email** under **Authentication → Providers → Email** in the Supabase Dashboard.

### Creating the Admin Account (No Public Admin Registration)
Admin accounts cannot be created via public registration:
1. Create your admin user in **Supabase Dashboard → Authentication → Users → Add user** (e.g., `admin@campus.edu`, check **Auto Confirm User**).
2. Run the admin promotion snippet at the bottom of `supabase/seed.sql` in the SQL Editor, replacing `<ADMIN_AUTH_UUID>` with the new user's UUID.

---

## 3. Run Locally & Build

```bash
# Start Vite dev server
npm run dev

# Build production bundle into dist/
npm run build

# Preview production build locally
npm run preview
```

- Student Portal: `http://localhost:5173/` (routes to `/frontend/pages/login.html`)
- Admin Portal: `http://localhost:5173/admin/login.html`

---

## 4. GitHub & Vercel Deployment

1. Push the repository to GitHub (`.env` is gitignored via `.gitignore`).
2. Import the GitHub repository in **Vercel**:
   - Framework Preset: **Vite** (configured in `vercel.json`)
   - Build Command: `npm run build`
   - Output Directory: `dist`
3. Add Environment Variables in **Vercel Project Settings → Environment Variables**:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Deploy and update your Supabase **Site URL** and **Redirect URLs** to your live Vercel domain.
