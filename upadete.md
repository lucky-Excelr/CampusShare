I have an existing project named **CampusShare – Campus Peer-to-Peer Equipment Sharing & Rental Platform**.

**My requirement: Keep my entire existing frontend and replace only the backend with Supabase.**

### 1. Keep Existing Frontend
- Preserve all existing HTML pages.
- Preserve CSS, JavaScript, images and icons.
- Preserve student and admin dashboard designs.
- Preserve existing layouts, buttons, forms and navigation.
- Do not redesign or rebuild the frontend.

### 2. Remove Old Backend
Remove all dependencies on:
- PHP
- MySQL
- PDO
- XAMPP
- PHP sessions
- Old PHP API endpoints.

### 3. Integrate Supabase
Use Supabase for:
- PostgreSQL database.
- Authentication.
- Student registration and login.
- Admin login.
- Student verification.
- Storage for images and ID cards.
- Row Level Security (RLS).
- Realtime messaging and notifications.
- Secure backend operations using Edge Functions where necessary.

Migrate all 16 existing database tables and preserve their relationships and functionality.

### 4. Authentication Flow
When users open CampusShare, show the existing authentication interface first.

Provide:
- Student Login.
- Student Registration.
- Admin Login.
- Forgot Password.

After successful login:
- Students → Existing Student Dashboard.
- Admins → Existing Admin Dashboard.
- Pending students → Student Dashboard with verification warning.

Do not allow public admin registration. Protect admin access using secure role-based authorization.

### 5. Connect Existing Features
Connect all existing frontend features to Supabase:
- Student profiles and verification.
- Item listings and image uploads.
- Search and categories.
- Required-item requests and offers.
- Bookings and availability.
- Overlapping booking prevention.
- Simulated payments.
- Pickup and return OTP.
- Messaging and notifications.
- Reviews and reports.
- Admin dashboard and management.

Do not leave buttons or forms disconnected.

### 6. Security
- Enable RLS on all exposed database tables.
- Keep student ID cards private.
- Never expose Supabase service-role keys.
- Prevent students from changing their roles or verification status.
- Validate sensitive operations securely.

### 7. Deployment
Prepare the existing project for:
- GitHub source control.
- Vite development and production builds.
- Vercel deployment.
- Environment variables using `.env`.
- Production authentication redirects.

### 8. Strict Instructions
- Keep my existing frontend exactly as much as possible.
- Change only what is necessary for Supabase integration.
- Do not delete existing features.
- Do not create a new design.
- Do not use PHP or MySQL.
- Do not use fake data instead of Supabase.
- Test all features after migration.

### 9. Work Phase by Phase
1. Inspect the complete project.
2. Identify old backend dependencies.
3. Create Supabase database migrations.
4. Configure authentication, storage and RLS.
5. Connect existing frontend pages to Supabase.
6. Test student and admin functionality.
7. Prepare GitHub and Vercel deployment.

**IMPORTANT:** Start by inspecting my project. Do not modify or delete files until you provide an inspection report and migration plan. Ask for my approval before implementing changes.