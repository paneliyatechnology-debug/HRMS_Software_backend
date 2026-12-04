import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';

type FoundRoute = { method: string; path: string };

const SAMPLE_BODIES: Record<string, string> = {
  'POST /users': `{
  "firstName": "Ravi",
  "lastName": "Shah",
  "email": "ravi.shah@example.com",
  "phone": "9876543210",
  "gender": "Male",
  "address": "402, Ring Road, Surat",
  "role": "EMPLOYEE",
  "status": "Active",
  "salary": {
    "basicSalary": 18000,
    "hra": 7200,
    "allowances": 3000,
    "bonus": 1800,
    "deductions": 1500,
    "overtimePerHour": 150,
    "effectiveFrom": "2026-11-21"
  }
}`,
  'PATCH /users/:id': `{
  "firstName": "Ravi",
  "lastName": "Shah",
  "phone": "9876543210",
  "role": "HR",
  "status": "Active"
}`,
  'POST /users/login': `{
  "email": "ravi.shah@example.com",
  "password": "Pass@123"
}`,
  'POST /users/forgot': `{
  "email": "ravi.shah@example.com"
}`,
  'POST /users/reset-password': `{
  "token": "paste-the-token-from-the-email-link",
  "password": "NewPass@123",
  "confirmPassword": "NewPass@123"
}`,
  'POST /attendance/clock': `{
  "flag": "clock-in",
  "workMode": "Office",
  "note": "",
  "latitude": 21.1702,
  "longitude": 72.8311
}`,
  'PUT /attendance/settings': `{
  "shiftStart": "09:30",
  "shiftEnd": "18:30",
  "graceMinutes": 15,
  "weeklyOffs": "0"
}`,
  'PUT /attendance/weekend-rules': `{
  "weekendDays": [0, 6],
  "saturdayRule": "alternate_2_4"
}`,
  'POST /attendance/holidays': `{
  "date": "2026-11-21",
  "name": "Company holiday"
}`,
  'PUT /attendance/:id': `{
  "status": "Present",
  "workMode": "Office",
  "note": "Gate punch corrected"
}`,
  'POST /attendance/:id/correction': `{
  "reason": "Biometric missed the evening punch",
  "status": "Present",
  "workMode": "Office",
  "punches": [
    { "type": "IN", "punchedAt": "2026-11-20T09:28:00+05:30" },
    { "type": "OUT", "punchedAt": "2026-11-20T13:30:00+05:30" },
    { "type": "IN", "punchedAt": "2026-11-20T14:00:00+05:30" },
    { "type": "OUT", "punchedAt": "2026-11-20T18:40:00+05:30" }
  ]
}`,
  'POST /industries': `{
  "name": "Hospital",
  "code": "HOSPITAL",
  "modules": ["staff", "roster", "attendance", "leave", "compliance"]
}`,
  'PATCH /industries/:code': `{
  "name": "Hospital",
  "status": "Active",
  "modules": ["staff", "roster", "attendance", "leave", "compliance"]
}`,
  'POST /companies/register': `{
  "companyName": "Paneliya Technology",
  "email": "admin@paneliya.example",
  "phone": "9876543210",
  "gstNumber": "24AAAAA0000A1Z5",
  "industry": "CORPORATE_IT",
  "state": "Gujarat",
  "city": "Surat",
  "address": "Ring Road, Surat",
  "firstName": "Amit",
  "lastName": "Patel"
}`,
  'POST /leaves': `{
  "userId": "868a68ba-bf21-46fb-952e-b04283fd0e8c",
  "leaveType": "Casual",
  "reason": "Family function",
  "days": [
    { "date": "2026-12-22", "portion": "First Half" },
    { "date": "2026-12-23", "portion": "Full Day" },
    { "date": "2026-12-24", "portion": "Second Half" },
    { "date": "2026-12-25", "portion": "First Half" }
  ]
}`,
  'POST /leaves/:id/accept': `{
  "response": "Accepted. Take care."
}`,
  'POST /leaves/:id/reject': `{
  "response": "Rejected. Project delivery is on this date."
}`,
  'POST /leaves/:id/cancel': `{
  "reason": "Plans changed. I will be in the office."
}`,
  'POST /leave-types': `{
  "name": "Privilege",
  "daysPerYear": 12
}`,
  'PATCH /leave-types/:id': `{
  "name": "Casual",
  "daysPerYear": 6
}`,
  'POST /plans': `{
  "name": "Premium",
  "price": 999,
  "durationMonths": 1,
  "description": "Premium company plan"
}`,
  'POST /plans/:id/sell': `{
  "companyId": "92744968-6ab2-4dd7-a807-2961fe054790"
}`,
  'PATCH /plans/:id': `{
  "name": "Premium",
  "price": 1499,
  "durationMonths": 1,
  "description": "Premium company plan",
  "status": "Active"
}`,
  'POST /premium/checkout': `{
  "planId": "premium-plan-default"
}`,
  'POST /premium/verify': `{
  "razorpayOrderId": "order_from_checkout",
  "razorpayPaymentId": "pay_from_razorpay",
  "razorpaySignature": "signature_from_razorpay"
}`,
  'POST /premium/orders': `{
  "planId": "premium-plan-default"
}`,
  'PATCH /premium/orders/:id': `{
  "status": "Active"
}`,
  'POST /support': `{
  "kind": "Demo",
  "name": "Amit Patel",
  "email": "amit@example.com",
  "phone": "9876543210",
  "companyName": "Paneliya Technology",
  "message": "We want a demo of the HRMS."
}`,
  'PATCH /support/:id': `{
  "status": "Read"
}`,
  'POST /departments': `{
  "name": "Engineering"
}`,
  'PATCH /departments/:id': `{
  "name": "Engineering"
}`,
  'POST /teams/:id/chat': `{
  "text": "Standup at 10."
}`,
  'POST /teams': `{
  "name": "Product",
  "departmentId": "demo-department-engineering"
}`,
  'PATCH /teams/:id': `{
  "name": "Product",
  "departmentId": "demo-department-engineering"
}`,
  'POST /teams/:id/members': `{
  "userId": "868a68ba-bf21-46fb-952e-b04283fd0e8c"
}`,
  'POST /teams/:id/leader': `{
  "userId": "868a68ba-bf21-46fb-952e-b04283fd0e8c"
}`,
  'POST /tasks': `{
  "teamId": "demo-team-product",
  "assigneeId": "868a68ba-bf21-46fb-952e-b04283fd0e8c",
  "title": "Prepare the sprint board",
  "description": "List this week's delivery items.",
  "priority": "Medium",
  "status": "Pending",
  "startDate": "2026-11-21",
  "dueDate": "2026-11-28"
}`,
  'PUT /payroll/bank-date': `{
  "date": "2026-11-25"
}`,
  'POST /payroll/bank': `{
  "bankName": "HDFC Bank",
  "accountHolderName": "jk patel",
  "accountNumber": "501234567890",
  "ifsc": "HDFC0001234"
}`,
  'PUT /payroll/salaries/:userId': `{
  "basicSalary": 18000,
  "hra": 7200,
  "allowances": 3000,
  "bonus": 1800,
  "deductions": 1500,
  "overtimePerHour": 150,
  "effectiveFrom": "2026-11-01"
}`,
  'POST /payroll/runs': `{
  "year": 2026,
  "month": 11
}`,
  'POST /openings': `{
  "title": "Backend Developer",
  "description": "Build and maintain the HRMS APIs.",
  "requirements": "2 years with Node.js and MySQL.",
  "location": "Surat",
  "employmentType": "Full Time",
  "vacancy": 2
}`,
  'PATCH /openings/:id': `{
  "title": "Backend Developer",
  "status": "Open"
}`,
  'PATCH /applications/:id/status': `{
  "status": "Interview",
  "interviewerId": "f429b125-10a0-42f9-9ae1-8f9563ed22e3"
}`,
  'POST /applications/:id/offer': `{
  "designation": "Backend Developer",
  "joiningDate": "2026-12-01",
  "location": "Surat",
  "employmentType": "Full Time",
  "reportingTo": "Amit Patel",
  "basicSalary": 18000,
  "hra": 7200,
  "allowances": 3000,
  "bonus": 1800,
  "deductions": 1500
}`,
  'POST /resignations': `{
  "reason": "Moving to another city"
}`,
  'PATCH /resignations/:id/notice': `{
  "noticePeriodDays": 30
}`,
  'PATCH /resignations/:id/clearance': `{
  "clearance": {
    "itAssets": true,
    "finance": true,
    "hrExit": false,
    "handover": true
  }
}`,
  'POST /resignations/:id/approve': `{
  "actorName": "HR Admin"
}`,
  'PATCH /tasks/:id': `{
  "teamId": "demo-team-product",
  "assigneeId": "868a68ba-bf21-46fb-952e-b04283fd0e8c",
  "title": "Prepare the sprint board",
  "description": "List this week's delivery items.",
  "priority": "High",
  "status": "In Progress",
  "startDate": "2026-11-21",
  "dueDate": "2026-11-28"
}`,
};

const collectionPath = path.resolve(process.cwd(), 'postman', 'HRMS.postman_collection.json');
const collectionIdPath = path.resolve(process.cwd(), 'postman', 'collection.id');

function walk(stack: any[], out: FoundRoute[]) {
  for (const layer of stack || []) {
    if (layer.route?.path) {
      for (const method of Object.keys(layer.route.methods || {})) {
        if (!layer.route.methods[method]) continue;
        out.push({ method: method.toUpperCase(), path: String(layer.route.path) });
      }
    } else if (layer.handle?.stack) {
      walk(layer.handle.stack, out);
    }
  }
}

function listRoutes(app: INestApplication): FoundRoute[] {
  const server = app.getHttpAdapter().getInstance();
  const stack = server?._router?.stack || server?.router?.stack || [];
  const found: FoundRoute[] = [];
  walk(stack, found);
  const unique = new Map<string, FoundRoute>();
  for (const route of found) {
    if (route.method === 'HEAD') continue;
    const key = `${route.method} ${route.path}`;
    unique.set(key, route);
  }
  return [...unique.values()];
}

function apiPath(fullPath: string) {
  const clean = fullPath.replace(/\/+$/, '') || '/';
  return clean.startsWith('/api') ? clean.slice(4) || '/' : clean;
}

function requestUrl(api: string) {
  if (api === '/' || api === '') return '{{baseUrl}}';
  const withVars = api
    .replace('/documents/:id', '/documents/{{documentId}}')
    .replace('/attendance/holidays/:holidayId', '/attendance/holidays/{{holidayId}}')
    .replace('/attendance/:id', '/attendance/{{attendanceId}}')
    .replace('/leave-types/:id', '/leave-types/{{leaveTypeId}}')
    .replace('/leaves/:id', '/leaves/{{leaveId}}')
    .replace('/departments/:id', '/departments/{{departmentId}}')
    .replace('/teams/:id/members/:userId', '/teams/{{teamId}}/members/{{employeeId}}')
    .replace('/teams/:id/leader', '/teams/{{teamId}}/leader')
    .replace('/teams/:id', '/teams/{{teamId}}')
    .replace('/tasks/:id', '/tasks/{{taskId}}')
    .replace('/payroll/salaries/:userId', '/payroll/salaries/{{employeeId}}')
    .replace('/payroll/payslips/:id', '/payroll/payslips/{{payslipId}}')
    .replace('/openings/:id/public', '/openings/{{openingId}}/public')
    .replace('/openings/:id/apply', '/openings/{{openingId}}/apply')
    .replace('/openings/:id', '/openings/{{openingId}}')
    .replace('/applications/:id', '/applications/{{applicationId}}')
    .replace('/industries/:code', '/industries/{{industryCode}}')
    .replace('/plans/:id', '/plans/{{planId}}')
    .replace('/premium/orders/:id', '/premium/orders/{{premiumOrderId}}')
    .replace('/support/:id', '/support/{{supportId}}')
    .replace('/resignations/:id/notice', '/resignations/{{resignationId}}/notice')
    .replace('/resignations/:id/clearance', '/resignations/{{resignationId}}/clearance')
    .replace('/resignations/:id/approve', '/resignations/{{resignationId}}/approve')
    .replace('/notices/board/:id', '/notices/board/{{noticeId}}')
    .replace(':id', '{{userId}}');
  return `{{baseUrl}}${withVars}`;
}

function folderName(api: string) {
  if (api.startsWith('/leave-types')) return 'Leave types';
  const part = api.split('/').filter(Boolean)[0] || 'System';
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function requestName(method: string, api: string) {
  const name = requestTitle(method, api);
  const role = requestRole(method, api);
  return role ? `${name} (${role})` : name;
}

function requestTitle(method: string, api: string) {
  if (method === 'POST' && api.endsWith('/register')) return 'Register company';
  if (method === 'POST' && api === '/users/login') return 'Login';
  if (method === 'POST' && api === '/users/forgot') return 'Forgot password';
  if (method === 'GET' && api === '/users/reset-password') return 'Reset password form';
  if (method === 'POST' && api === '/users/reset-password') return 'Save new password';
  if (method === 'POST' && api === '/users/logout') return 'Logout';
  if (method === 'POST' && api === '/users/refresh') return 'Refresh access token';
  if (method === 'POST' && api === '/users') return 'Create user';
  if (method === 'GET' && api === '/users') return 'List users';
  if (method === 'PATCH' && api.startsWith('/users/')) return 'Edit user';
  if (method === 'DELETE' && api.startsWith('/users/')) return 'Delete user';
  if (method === 'POST' && api === '/users/profile/photo') return 'Upload profile photo';
  if (method === 'GET' && api === '/users/profile') return 'My profile';
  if (method === 'GET' && api.startsWith('/users/')) return 'Get user';
  if (method === 'GET' && (api === '/' || api === '')) return 'API root';
  if (method === 'POST' && api === '/documents') return 'Add document';
  if (method === 'PATCH' && api.startsWith('/documents/')) return 'Update document';
  if (method === 'DELETE' && api.startsWith('/documents/')) return 'Delete document';
  if (method === 'GET' && api === '/documents') return 'List documents';
  if (method === 'GET' && api.startsWith('/documents/')) return 'Get document';
  if (method === 'GET' && api === '/health') return 'Health';
  if (method === 'GET' && api === '/dashboard') return 'Dashboard';
  if (method === 'POST' && api === '/attendance/clock') return 'Clock or break';
  if (method === 'GET' && api === '/attendance/logic') return 'Attendance logic';
  if (method === 'GET' && api === '/attendance/calendar') return 'Attendance calendar';
  if (method === 'GET' && api === '/attendance/summary') return 'Attendance summary';
  if (method === 'GET' && api === '/attendance/settings') return 'Attendance settings';
  if (method === 'PUT' && api === '/attendance/settings') return 'Save attendance settings';
  if (method === 'GET' && api === '/attendance/weekend-rules') return 'Weekend rules';
  if (method === 'PUT' && api === '/attendance/weekend-rules') return 'Save weekend rules';
  if (method === 'GET' && api === '/attendance/holidays') return 'List holidays';
  if (method === 'POST' && api === '/attendance/holidays') return 'Add holiday';
  if (method === 'DELETE' && api.startsWith('/attendance/holidays/')) return 'Delete holiday';
  if (method === 'GET' && api === '/attendance') return 'List attendance';
  if (method === 'PUT' && api.startsWith('/attendance/')) return 'Update attendance';
  if (method === 'POST' && api.endsWith('/correction')) return 'Correct attendance';
  if (method === 'GET' && api.startsWith('/attendance/')) return 'Get attendance';
  if (method === 'POST' && api === '/leave-types') return 'Create leave type';
  if (method === 'GET' && api === '/leave-types') return 'List leave types';
  if (method === 'PATCH' && api.startsWith('/leave-types/')) return 'Edit leave type';
  if (method === 'DELETE' && api.startsWith('/leave-types/')) return 'Delete leave type';
  if (method === 'POST' && api === '/leaves') return 'Apply leave';
  if (method === 'GET' && api === '/leaves') return 'List leave';
  if (method === 'GET' && api.startsWith('/leaves/')) return 'Get leave';
  if (method === 'POST' && api.endsWith('/accept')) return 'Accept leave';
  if (method === 'POST' && api.endsWith('/reject')) return 'Reject leave';
  if (method === 'POST' && api.startsWith('/leaves/') && api.endsWith('/cancel')) return 'Cancel leave';
  if (method === 'POST' && api === '/departments') return 'Create department';
  if (method === 'GET' && api === '/departments') return 'List departments';
  if (method === 'PATCH' && api.startsWith('/departments/')) return 'Edit department';
  if (method === 'DELETE' && api.startsWith('/departments/')) return 'Delete department';
  if (method === 'GET' && api === '/resignations') return 'List resignations';
  if (method === 'POST' && api === '/resignations') return 'File resignation';
  if (method === 'PATCH' && api.includes('/resignations/') && api.endsWith('/notice')) return 'Assign notice period';
  if (method === 'PATCH' && api.includes('/resignations/') && api.endsWith('/clearance')) return 'Update resignation clearance';
  if (method === 'POST' && api.includes('/resignations/') && api.endsWith('/approve')) return 'Approve resignation';
  if (method === 'POST' && api === '/notices') return 'Create notice';
  if (method === 'GET' && api === '/notices/board') return 'List notice board';
  if (method === 'DELETE' && api.startsWith('/notices/board/')) return 'Delete notice';
  if (method === 'GET' && api === '/notices') return 'List notices';
  if (method === 'DELETE' && api === '/notices') return 'Clear notices';
  if (method === 'DELETE' && api.startsWith('/notices/')) return 'Dismiss notice';
  if (method === 'GET' && api === '/chat/groups') return 'List chat groups';
  if (method === 'POST' && api === '/chat/groups') return 'Create chat group';
  if (method === 'GET' && api.includes('/chat/groups/') && api.endsWith('/members')) return 'List group members';
  if (method === 'POST' && api.includes('/chat/groups/') && api.endsWith('/members')) return 'Add group member';
  if (method === 'DELETE' && api.includes('/chat/groups/') && api.includes('/members/')) return 'Remove group member';
  if (method === 'POST' && api.includes('/chat/groups/') && api.endsWith('/leave')) return 'Leave chat group';
  if (method === 'DELETE' && api.startsWith('/chat/groups/')) return 'Delete chat group';
  if (method === 'GET' && api.includes('/chat/groups/') && api.endsWith('/messages')) return 'Get group chat';
  if (method === 'POST' && api.includes('/chat/groups/') && api.endsWith('/messages')) return 'Send group chat';
  if (method === 'GET' && api === '/chat/direct') return 'List direct chats';
  if (method === 'GET' && api.startsWith('/chat/direct/')) return 'Get direct chat';
  if (method === 'POST' && api.startsWith('/chat/direct/')) return 'Send direct chat';
  if (method === 'GET' && api === '/chat/staff') return 'List staff chats';
  if (method === 'GET' && api.startsWith('/chat/staff/')) return 'Get staff chat';
  if (method === 'POST' && api.startsWith('/chat/staff/')) return 'Send staff chat';
  if (method === 'POST' && api.endsWith('/chat')) return 'Send team chat';
  if (method === 'POST' && api === '/teams') return 'Create team';
  if (method === 'GET' && api === '/teams') return 'List teams';
  if (method === 'GET' && api === '/teams/mine') return 'My team chats';
  if (method === 'POST' && api.endsWith('/leader')) return 'Set team leader';
  if (method === 'POST' && api.endsWith('/members')) return 'Add team member';
  if (method === 'DELETE' && api.includes('/members/')) return 'Remove team member';
  if (method === 'GET' && api.startsWith('/teams/')) return 'Get team';
  if (method === 'PATCH' && api.startsWith('/teams/')) return 'Edit team';
  if (method === 'DELETE' && api.startsWith('/teams/')) return 'Delete team';
  if (method === 'POST' && api === '/tasks') return 'Create task';
  if (method === 'GET' && api === '/tasks') return 'List tasks';
  if (method === 'GET' && api.startsWith('/tasks/')) return 'Get task';
  if (method === 'PATCH' && api.startsWith('/tasks/')) return 'Edit task';
  if (method === 'DELETE' && api.startsWith('/tasks/')) return 'Delete task';
  if (method === 'PUT' && api === '/payroll/bank-date') return 'Set bank form date';
  if (method === 'GET' && api === '/payroll/bank') return 'My bank details';
  if (method === 'POST' && api === '/payroll/bank') return 'Add bank details';
  if (method === 'PUT' && api.startsWith('/payroll/salaries/')) return 'Save salary';
  if (method === 'GET' && api === '/payroll/salaries') return 'List salaries';
  if (method === 'GET' && api.startsWith('/payroll/salaries/')) return 'Salary history';
  if (method === 'POST' && api === '/payroll/runs') return 'Generate payroll';
  if (method === 'GET' && api === '/payroll/payslips') return 'List payslips';
  if (method === 'POST' && api.endsWith('/paid')) return 'Mark payslip paid';
  if (method === 'GET' && api.endsWith('/pdf') && api.startsWith('/payroll/payslips/')) return 'Download salary slip PDF';
  if (method === 'GET' && api.startsWith('/payroll/payslips/')) return 'Get payslip';
  if (method === 'POST' && api === '/openings') return 'Create job opening';
  if (method === 'GET' && api === '/openings') return 'List job openings';
  if (method === 'GET' && api.endsWith('/public')) return 'Public job opening';
  if (method === 'POST' && api.endsWith('/apply')) return 'Apply for job';
  if (method === 'PATCH' && api.startsWith('/openings/')) return 'Edit job opening';
  if (method === 'DELETE' && api.startsWith('/openings/')) return 'Delete job opening';
  if (method === 'GET' && api.startsWith('/openings/')) return 'Get job opening';
  if (method === 'GET' && api === '/applications') return 'List applications';
  if (method === 'GET' && api === '/applications/verify') return 'Verify offer email';
  if (method === 'GET' && api === '/applications/selected') return 'List selected candidates';
  if (method === 'PATCH' && api.endsWith('/status')) return 'Update application status';
  if (method === 'POST' && api.endsWith('/offer')) return 'Send offer letter';
  if (method === 'GET' && api.endsWith('/offer')) return 'Offer letter form';
  if (method === 'GET' && api.endsWith('/employee')) return 'Add employee form';
  if (method === 'GET' && api.startsWith('/applications/')) return 'Get application';
  if (method === 'POST' && api === '/plans') return 'Create plan';
  if (method === 'POST' && api.endsWith('/sell')) return 'Sell plan';
  if (method === 'GET' && api === '/plans') return 'List plans';
  if (method === 'PATCH' && api.startsWith('/plans/')) return 'Edit plan';
  if (method === 'DELETE' && api.startsWith('/plans/')) return 'Delete plan';
  if (method === 'GET' && api === '/premium') return 'Company premium';
  if (method === 'GET' && api === '/premium/plans') return 'Plans for purchase';
  if (method === 'POST' && api === '/premium/checkout') return 'Start plan purchase';
  if (method === 'POST' && api === '/premium/verify') return 'Verify plan payment';
  if (method === 'GET' && api === '/premium/orders') return 'Company order history';
  if (method === 'POST' && api === '/premium/orders') return 'Place premium order';
  if (method === 'PATCH' && api.startsWith('/premium/orders/')) return 'Update premium order';
  if (method === 'GET' && api === '/companies/geofence') return 'Office geofence';
  if (method === 'PUT' && api === '/companies/geofence') return 'Save office geofence';
  if (method === 'GET' && api === '/companies') return 'List companies';
  if (method === 'GET' && api === '/industries') return 'List industries';
  if (method === 'GET' && api === '/industries/manage') return 'Manage industries';
  if (method === 'POST' && api === '/industries') return 'Create industry';
  if (method === 'PATCH' && api.startsWith('/industries/')) return 'Configure industry';
  if (method === 'POST' && api === '/support') return 'Send demo or contact request';
  if (method === 'GET' && api === '/support') return 'List support requests';
  if (method === 'GET' && api.startsWith('/support/')) return 'Get support request';
  if (method === 'PATCH' && api.startsWith('/support/')) return 'Update support request';
  return `${method} ${api}`;
}

function requestRole(method: string, api: string) {
  if (method === 'POST' && (api.endsWith('/register') || api === '/support' || api === '/users/login' || api === '/users/forgot' || api === '/users/reset-password')) return '';
  if (method === 'GET' && api === '/industries') return '';
  if (method === 'GET' && (api === '/users/reset-password' || api === '/applications/verify' || api === '/health' || api === '/' || api === '')) return '';
  if (method === 'GET' && api === '/dashboard') return 'Admin, Employee, HR, Manager';
  if (method === 'POST' && api === '/users') return 'Admin, HR';
  if (method === 'GET' && api === '/users') return 'Admin';
  if (method === 'PATCH' && api.startsWith('/users/')) return 'Admin';
  if (method === 'DELETE' && api.startsWith('/users/')) return 'Admin, HR';
  if (method === 'GET' && api.startsWith('/users/') && api !== '/users/profile') return 'Admin';
  if (method === 'POST' && api === '/users/profile/photo') return 'Employee';
  if (method === 'GET' && api === '/users/profile') return 'Employee, HR, Manager';
  if (method === 'POST' && api === '/attendance/clock') return 'Employee, HR, Manager';
  if (method === 'GET' && api === '/attendance/logic') return 'Employee, HR, Manager';
  if (method === 'GET' && (api === '/attendance' || api === '/attendance/summary' || api === '/attendance/calendar' || api === '/attendance/settings' || api === '/attendance/holidays')) return 'Admin, HR, Employee, Manager';
  if (method === 'PUT' && api === '/attendance/settings') return 'Admin, HR';
  if (method === 'GET' && api === '/attendance/weekend-rules') return 'Admin, HR, Employee, Manager';
  if (method === 'PUT' && api === '/attendance/weekend-rules') return 'Admin, HR';
  if (method === 'POST' && api === '/attendance/holidays') return 'Admin, HR';
  if (method === 'DELETE' && api.startsWith('/attendance/holidays/')) return 'Admin, HR';
  if (method === 'PUT' && api.startsWith('/attendance/')) return 'Admin, HR';
  if (method === 'POST' && api.endsWith('/correction')) return 'Admin, HR';
  if (method === 'GET' && api === '/resignations') return 'Admin, Employee, HR, Manager';
  if (method === 'POST' && api === '/resignations') return 'Admin, Employee, HR, Manager';
  if (api.startsWith('/resignations')) return 'Admin, HR';
  if (method === 'POST' && api === '/notices') return 'Admin, HR, Manager';
  if (method === 'DELETE' && api.startsWith('/notices/board/')) return 'Admin, HR, Manager';
  if (api.startsWith('/notices')) return 'Admin, Employee, HR, Manager';
  if (method === 'DELETE' && api.startsWith('/chat/groups')) return 'Admin, HR, Manager';
  if (method === 'GET' && api.startsWith('/chat/groups/') && api.endsWith('/members')) return 'Admin, HR, Manager';
  if (api.startsWith('/chat/groups') && (method === 'POST' && !api.endsWith('/messages'))) return 'Admin, HR, Manager';
  if (api.startsWith('/chat/groups') || api.startsWith('/chat/direct') || api.startsWith('/chat/staff') || api.endsWith('/chat') || api === '/teams/mine') return 'Admin, Employee, HR, Manager';
  if (method === 'GET' && api.startsWith('/teams')) return 'Admin, HR, Manager';
  if (method === 'GET' && api.startsWith('/departments')) return 'Admin, Manager';
  if (api.startsWith('/departments') || api.startsWith('/teams')) return 'Admin, Manager';
  if (method === 'GET' && api.startsWith('/tasks')) return 'Admin, Employee, HR, Manager';
  if (method === 'PATCH' && api.startsWith('/tasks/')) return 'Admin, Employee, HR, Manager';
  if (api.startsWith('/tasks')) return 'Admin, HR, Manager';
  if (method === 'PUT' && api === '/payroll/bank-date') return 'Admin';
  if (method === 'POST' && api === '/payroll/bank') return 'Employee, HR, Manager';
  if (method === 'GET' && api === '/payroll/bank') return 'Admin, Employee, HR, Manager';
  if (method === 'GET' && api.startsWith('/payroll/payslips')) return 'Admin, Employee, HR, Manager';
  if (api.startsWith('/payroll')) return 'Admin, HR';
  if (method === 'GET' && api === '/leave-types') return 'Admin, Employee, HR, Manager';
  if (api.startsWith('/leave-types')) return 'Admin, HR';
  if (api.startsWith('/documents')) return 'Admin, Employee, HR, Manager';
  if (method === 'POST' && (api.endsWith('/accept') || api.endsWith('/reject'))) return 'Admin, HR';
  if (method === 'POST' && api.startsWith('/leaves/') && api.endsWith('/cancel')) return 'Employee, HR, Manager';
  if (api.startsWith('/leaves')) return 'Admin, Employee, HR, Manager';
  if (method === 'GET' && api.startsWith('/attendance/')) return 'Admin, HR, Employee, Manager';
  if (method === 'POST' && (api === '/users/logout' || api === '/users/refresh')) return 'Admin, Employee, HR, Manager';
  if (api.endsWith('/public') || api.endsWith('/apply')) return '';
  if (api.startsWith('/openings') || api.startsWith('/applications')) return 'Admin, HR';
  if (api.startsWith('/plans')) return 'Super Admin';
  if (method === 'GET' && api === '/premium/orders') return 'Admin, Super Admin';
  if (method === 'PATCH' && api.startsWith('/premium/orders/')) return 'Super Admin';
  if (method === 'GET' && (api === '/premium' || api === '/premium/plans')) return 'Admin';
  if (method === 'POST' && (api === '/premium/checkout' || api === '/premium/verify' || api === '/premium/orders')) return 'Admin';
  if (api.startsWith('/premium')) return 'Admin';
  if (method === 'GET' && api === '/companies/geofence') return 'Admin, Employee, HR, Manager';
  if (method === 'PUT' && api === '/companies/geofence') return 'Admin';
  if (method === 'GET' && api === '/companies') return 'Super Admin';
  if (api.startsWith('/industries')) return 'Super Admin';
  if (api.startsWith('/support')) return 'Super Admin';
  return 'Admin, Employee, HR, Manager';
}

function savedBodies() {
  const bodies = new Map<string, string>();
  if (!existsSync(collectionPath)) return bodies;
  try {
    const current = JSON.parse(readFileSync(collectionPath, 'utf8'));
    const visit = (items: any[]) => {
      for (const item of items || []) {
        if (item.item) visit(item.item);
        if (!item.request) continue;
        const rawUrl = typeof item.request.url === 'string' ? item.request.url : item.request.url?.raw;
        const body = item.request.body?.raw;
        if (rawUrl && body) bodies.set(`${item.request.method} ${rawUrl}`, body);
      }
    };
    visit(current.item || []);
  } catch {
    return bodies;
  }
  return bodies;
}

export async function syncPostmanCollection(app: INestApplication) {
  const routes = listRoutes(app).filter((route) => route.path.startsWith('/api'));
  if (routes.length === 0) return 0;

  const previous = savedBodies();
  const folders = new Map<string, any[]>();

  for (const route of routes) {
    const api = apiPath(route.path.split('?')[0]);
    const url = requestUrl(api);
    const sampleKey = `${route.method} ${api}`;
    const body = SAMPLE_BODIES[sampleKey] || previous.get(`${route.method} ${url}`);
    const request: any = { method: route.method, url };
    if (route.method === 'POST' && api === '/documents') {
      request.body = {
        mode: 'formdata',
        formdata: [
          { key: 'title', value: 'Offer letter', type: 'text' },
          { key: 'userId', value: '', type: 'text', description: 'Leave empty for a company document. Set a user id for an employee document.' },
          { key: 'companyId', value: '', type: 'text', description: 'Only a super admin sends this.' },
          { key: 'file', type: 'file', src: '' },
        ],
      };
    } else if (route.method === 'POST' && api.endsWith('/apply')) {
      request.body = {
        mode: 'formdata',
        formdata: [
          { key: 'firstName', value: 'Neel', type: 'text' },
          { key: 'lastName', value: 'Patel', type: 'text' },
          { key: 'email', value: 'neel.patel@example.com', type: 'text' },
          { key: 'phone', value: '9876543210', type: 'text' },
          { key: 'experienceYears', value: '2', type: 'text' },
          { key: 'currentCompany', value: 'Example Labs', type: 'text' },
          { key: 'noticePeriod', value: '30 days', type: 'text' },
          { key: 'coverNote', value: 'I want to join the backend team.', type: 'text' },
          { key: 'resume', type: 'file', src: '' },
          { key: 'documents', type: 'file', src: '' },
        ],
      };
    } else if (body && route.method !== 'GET') {
      request.header = [{ key: 'Content-Type', value: 'application/json' }];
      request.body = { mode: 'raw', raw: body };
    }
    const folder = folderName(api);
    const items = folders.get(folder) || [];
    items.push({ name: requestName(route.method, api), request });
    items.sort((a, b) => Number(b.name === 'Forgot password') - Number(a.name === 'Forgot password'));
    folders.set(folder, items);
  }

  const folderOrder = ['Users', 'Companies', 'Industries', 'Documents', 'Attendance', 'Leave types', 'Leaves', 'Departments', 'Teams', 'Tasks', 'Openings', 'Applications', 'Payroll', 'Plans', 'Premium', 'Support', 'Health', 'System'];
  const collection = {
    info: {
      name: 'HRMS API',
      description: 'Create user saves the person inside the logged-in company. Salary fields on create are optional. Filled basicSalary, hra, allowances, bonus, and deductions are saved. Empty salary uses base Basic 30000. Payroll uses that structure. The password is generated and emailed.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4000/api' },
      { key: 'userId', value: '' },
      { key: 'documentId', value: '' },
      { key: 'attendanceId', value: '' },
      { key: 'employeeId', value: '' },
      { key: 'holidayId', value: '' },
      { key: 'leaveId', value: 'demo-leave-mixed-ravi' },
      { key: 'leaveTypeId', value: 'demo-leave-type-casual' },
      { key: 'departmentId', value: 'demo-department-engineering' },
      { key: 'teamId', value: 'demo-team-product' },
      { key: 'taskId', value: 'demo-task-ravi' },
      { key: 'payslipId', value: '' },
      { key: 'openingId', value: '' },
      { key: 'applicationId', value: '' },
      { key: 'planId', value: 'premium-plan-default' },
      { key: 'premiumOrderId', value: '' },
      { key: 'supportId', value: '' },
      { key: 'industryCode', value: 'HOSPITAL' },
    ],
    item: [...folders.entries()]
      .sort((a, b) => folderOrder.indexOf(a[0]) - folderOrder.indexOf(b[0]))
      .map(([name, item]) => ({ name, item })),
  };

  mkdirSync(path.dirname(collectionPath), { recursive: true });
  writeFileSync(collectionPath, JSON.stringify(collection, null, 2), 'utf8');
  await pushToPostman(collection);
  return routes.length;
}

async function pushToPostman(collection: object) {
  const apiKey = process.env.POSTMAN_API_KEY?.trim();
  if (!apiKey) {
    console.log('Postman app was not updated. Add POSTMAN_API_KEY in backend/.env once, then restart.');
    return;
  }

  mkdirSync(path.dirname(collectionIdPath), { recursive: true });
  const headers = { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' };
  try {
    const workspaces = await listWorkspaces(headers);
    const found = [];

    for (const workspace of workspaces) {
      const list = await fetch(`https://api.getpostman.com/collections?workspace=${workspace.id}`, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      const payload = await list.json().catch(() => null);
      for (const item of payload?.collections || []) {
        if (item.name !== 'HRMS API') continue;
        found.push({ workspace, uid: item.uid });
      }
    }

    if (found.length === 0) {
      const workspace = workspaces[0];
      const createUrl = workspace
        ? `https://api.getpostman.com/collections?workspace=${workspace.id}`
        : 'https://api.getpostman.com/collections';
      const created = await fetch(createUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ collection }),
        signal: AbortSignal.timeout(8000),
      });
      const payload = await created.json().catch(() => null);
      const uid = payload?.collection?.uid;
      if (!created.ok || !uid) {
        console.log('Postman collection could not be created. Check POSTMAN_API_KEY.');
        return;
      }
      writeFileSync(collectionIdPath, uid);
      console.log(`Postman collection created in ${workspace?.name || 'default workspace'}.`);
      return;
    }

    for (const item of found) {
      const updated = await fetch(`https://api.getpostman.com/collections/${item.uid}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ collection }),
        signal: AbortSignal.timeout(8000),
      });
      if (!updated.ok) console.log(`${item.workspace.name}: HRMS API update failed.`);
      if (updated.ok) writeFileSync(collectionIdPath, item.uid);
    }
  } catch (error) {
    console.warn('Postman cloud sync skipped due to network error:', error instanceof Error ? error.message : String(error));
  }
}

async function listWorkspaces(headers: Record<string, string>) {
  const found = await fetch('https://api.getpostman.com/workspaces', {
    headers,
    signal: AbortSignal.timeout(8000),
  });
  const payload = await found.json().catch(() => null);
  return (payload?.workspaces || []).map((workspace: { id: string; name: string }) => ({
    id: workspace.id,
    name: workspace.name,
  }));
}
