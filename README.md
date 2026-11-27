# HRMS Backend API

Multi-tenant Human Resource Management System (HRMS) backend built with **NestJS**, **TypeScript**, **MySQL**, and **Socket.IO**.

---

## Tech Stack

- **Framework:** NestJS 12 (`@nestjs/core`, `@nestjs/platform-express`, `@nestjs/websockets`)
- **Language:** TypeScript (ESM)
- **Database:** MySQL (`mysql2/promise`) with automatic table bootstrap (`ensureTable`)
- **Authentication:** Cookie + Bearer JWT (`accessToken` & `refreshToken`, `bcryptjs`)
- **Real-Time:** Socket.IO (`@nestjs/platform-socket.io`) for live attendance, notices, tasks, and team/direct chat
- **Media & Storage:** Cloudinary (`cloudinary`, `multer`)
- **Email & PDF:** Nodemailer (`nodemailer`) & `pdf-lib` (offer letters & payslips)
- **API Docs & Testing:** Swagger (`@nestjs/swagger`), Vitest, Supertest, Oxlint

---

## Getting Started

### 1. Prerequisites

- Node.js 20+
- MySQL 8+

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment (`.env`)

Create a `.env` file in `backend/` with your local credentials:

```env
PORT=4000
DATABASE_HOST=127.0.0.1
DATABASE_PORT=3306
DATABASE_USER=root
DATABASE_PASSWORD=
DATABASE_NAME=hrms

JWT_SECRET=your_jwt_secret

SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_USER=your_smtp_user
SMTP_PASS=your_smtp_pass

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret

RAZORPAY_KEY_ID=your_razorpay_key_id
RAZORPAY_KEY_SECRET=your_razorpay_key_secret
```

### 4. Run the Server

```bash
# Development (watch mode)
npm run dev

# Build production bundle
npm run build

# Start production build
npm run start:prod
```

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start NestJS with `nodemon` file watching |
| `npm run build` | Compile TypeScript into `dist/` |
| `npm run start` | Start NestJS once |
| `npm run start:prod` | Run compiled `node dist/main` |
| `npm run lint` | Run `oxlint` type-aware linter |
| `npm test` | Run unit tests with Vitest |
| `npm run test:e2e` | Run end-to-end tests |
| `npm run postman:export` | Export Postman collection |

---

## Modules Overview (`src/`)

| Module | Path | Responsibilities |
| --- | --- | --- |
| **User & Auth** | `src/user/` | Login, refresh tokens, logout, password reset, user CRUD, profile photos, `AccessTokenGuard` |
| **Company** | `src/company/` | Company registration (`Pending` -> `Active`/`Rejected`), status toggle, cascade delete, office geofence |
| **Premium & Plans** | `src/premium/` | Subscription plans, Razorpay checkout & signature verification, order management, feature gating |
| **Attendance** | `src/attendance/` | Clock in/out, breaks, attendance logic, shift settings, holidays, Face Clock Kiosk & Selfie Face Match |
| **Leave** | `src/leave/` | Leave types, leave requests, approval/rejection, half-day & multi-day tracking |
| **Payroll** | `src/payroll/` | Salary structures, monthly payslips, bank details, salary payout dates |
| **Manager** | `src/manager/` | Departments, teams, team members, and task assignment/tracking |
| **Recruitment** | `src/recruitment/` | Job openings, candidate applications, attachments, PDF offer letters |
| **Document** | `src/document/` | Company & employee compliance document uploads (`ADMIN`, `HR`, `EMPLOYEE`) |
| **Chat** | `src/chat/` | Real-time Socket.IO gateway, direct messages, team chat, group chat, live workspace sync |
| **Notice** | `src/notice/` | In-app notifications and company-wide notice board |
| **Resignation** | `src/resignation/` | Resignation submission, clearance checklist, and exit workflow |
| **Industry** | `src/industry/` | Industry presets and allowed workspace modules |
| **Dashboard** | `src/dashboard/` | Role-scoped overview metrics |
| **Support** | `src/support/` | Demo & contact inquiries |
| **Permission** | `src/permission/` | Role-to-permission matrix (`SUPER_ADMIN`, `ADMIN`, `HR`, `MANAGER`, `SUPERVISOR`, `EMPLOYEE`) |

---

## Plan & Feature Gating

All company workspaces require an active subscription (`AccessTokenGuard`). Plans support granular feature toggles:

- `face_clock` - Face Clock Kiosk (`/attendance/kiosk-session`, `/attendance/face-kiosk`)
- `face_selfie` - Selfie Face Verification (`/attendance/face-verify`, face-matched punch-in/out)
- `payroll` - Payroll & Payslips (`/payroll/*`)
- `geofence` - Office Geofence (`/companies/geofence` & GPS punch enforcement)
- `recruitment` - Recruitment & Hiring (`/openings/*`, `/applications/*`)
