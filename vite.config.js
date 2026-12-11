import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        // Student pages
        login: resolve(__dirname, 'frontend/pages/login.html'),
        register: resolve(__dirname, 'frontend/pages/register.html'),
        dashboard: resolve(__dirname, 'frontend/pages/dashboard.html'),
        explore: resolve(__dirname, 'frontend/pages/explore.html'),
        categories: resolve(__dirname, 'frontend/pages/categories.html'),
        itemDetails: resolve(__dirname, 'frontend/pages/item-details.html'),
        listItem: resolve(__dirname, 'frontend/pages/list-item.html'),
        myListings: resolve(__dirname, 'frontend/pages/my-listings.html'),
        requiredItems: resolve(__dirname, 'frontend/pages/required-items.html'),
        requestDetails: resolve(__dirname, 'frontend/pages/request-details.html'),
        myBookings: resolve(__dirname, 'frontend/pages/my-bookings.html'),
        bookingDetails: resolve(__dirname, 'frontend/pages/booking-details.html'),
        checkout: resolve(__dirname, 'frontend/pages/checkout.html'),
        messages: resolve(__dirname, 'frontend/pages/messages.html'),
        notifications: resolve(__dirname, 'frontend/pages/notifications.html'),
        profile: resolve(__dirname, 'frontend/pages/profile.html'),
        // Admin pages
        adminLogin: resolve(__dirname, 'admin/login.html'),
        adminDashboard: resolve(__dirname, 'admin/dashboard.html'),
        adminVerifications: resolve(__dirname, 'admin/verifications.html'),
        adminStudentIds: resolve(__dirname, 'admin/student-ids.html'),
        adminUsers: resolve(__dirname, 'admin/users.html'),
        adminListings: resolve(__dirname, 'admin/listings.html'),
        adminBookings: resolve(__dirname, 'admin/bookings.html'),
        adminPayments: resolve(__dirname, 'admin/payments.html'),
        adminRequests: resolve(__dirname, 'admin/requests.html'),
        adminReports: resolve(__dirname, 'admin/reports.html'),
      },
    },
  },
});

