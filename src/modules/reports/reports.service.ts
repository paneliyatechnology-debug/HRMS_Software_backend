import { Injectable, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service.js';
import { AttendanceStatus, LeaveStatus, Role, User } from '../../common/types.js';

@Injectable()
export class ReportsService {
  constructor(private readonly db: DatabaseService) {}

  private isAdminIdentity(id?: string, email?: string): boolean {
    const normalizedEmail = email?.trim().toLowerCase();
    return this.db.users.some((user) => {
      const isAdmin =
        user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN || user.isSuperAdmin;
      if (!isAdmin) return false;
      return (
        (Boolean(id) && (user.id === id || user.employeeId === id)) ||
        (Boolean(normalizedEmail) && user.email?.toLowerCase() === normalizedEmail)
      );
    });
  }

  getDashboardStats(actorUser?: User) {
    let employees = this.db.employees.filter(
      (employee: any) =>
        !['ADMIN', 'SUPER_ADMIN', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(
          String(employee.role || '').toUpperCase(),
        ) && !this.isAdminIdentity(employee.userId || employee.id, employee.email),
    );
    let attendanceRecords = this.db.attendanceRecords.filter(
      (record: any) =>
        !['ADMIN', 'SUPER_ADMIN', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(
          String(record.role || '').toUpperCase(),
        ) &&
        !this.isAdminIdentity(record.userId || record.employeeId, record.email),
    );
    let leaveRequests = this.db.leaveRequests;
    let payrollRecords = this.db.payrollRecords;
    let departments = this.db.departments;

    if (actorUser && actorUser.role !== Role.SUPER_ADMIN && actorUser.companyId) {
      const companyId = actorUser.companyId;
      employees = employees.filter((e) => e.companyId === companyId);
      attendanceRecords = attendanceRecords.filter((a) => {
        if (a.companyId) return a.companyId === companyId;
        const u = this.db.users.find(
          (usr) => usr.id === a.employeeId || usr.employeeId === a.employeeId || (a as any).userId === usr.id,
        );
        return u?.companyId === companyId;
      });
      leaveRequests = leaveRequests.filter((l) => {
        if (l.companyId) return l.companyId === companyId;
        const u = this.db.users.find(
          (usr) => usr.id === l.employeeId || usr.employeeId === l.employeeId || (l as any).userId === usr.id,
        );
        return u?.companyId === companyId;
      });
      payrollRecords = payrollRecords.filter((p) => {
        if (p.companyId) return p.companyId === companyId;
        const u = this.db.users.find(
          (usr) => usr.id === p.employeeId || usr.employeeId === p.employeeId || (p as any).userId === usr.id,
        );
        return u?.companyId === companyId;
      });
      departments = departments.filter((d) => !d.companyId || d.companyId === companyId);
    }

    const totalEmployees = employees.length;
    const activeEmployees = employees.filter((e) => e.status === 'Active').length;

    // Attendance stats
    const today = new Date().toISOString().split('T')[0];
    const todayRecords = attendanceRecords.filter((a) => a.date === today);
    const presentToday = todayRecords.filter(
      (a) => a.status === AttendanceStatus.PRESENT || a.status === AttendanceStatus.LATE,
    ).length;
    const absentToday = Math.max(0, totalEmployees - presentToday);
    const presentPercent =
      totalEmployees > 0 ? Math.round((presentToday / totalEmployees) * 100) : 0;

    const pendingLeaves = leaveRequests.filter(
      (l) => l.status === LeaveStatus.PENDING,
    ).length;
    const recentLeaves = leaveRequests.slice(0, 5);

    const currentMonth = new Date().toISOString().slice(0, 7);
    const monthPayroll = payrollRecords.filter((record) =>
      String(record.payrollMonth || '').startsWith(currentMonth),
    );
    const monthlyPayrollCost = monthPayroll.reduce(
      (sum, record) => sum + (Number(record.netSalary) || 0),
      0,
    );

    const share = (count: number) =>
      totalEmployees > 0 ? Math.round((count / totalEmployees) * 100) : 0;
    const employmentBreakdown = [
      { label: 'Full-time', count: employees.filter((e) => e.employmentType === 'Full-time').length, color: '#3b82f6' },
      { label: 'Remote', count: employees.filter((e) => e.employmentType === 'Remote').length, color: '#f59e0b' },
      { label: 'Part-time', count: employees.filter((e) => e.employmentType === 'Part-time').length, color: '#10b981' },
      { label: 'Contractual', count: employees.filter((e) => e.employmentType === 'Contractual').length, color: '#8b5cf6' },
      { label: 'Hourly', count: employees.filter((e) => e.employmentType === 'Hourly').length, color: '#ef4444' },
    ].map((item) => ({ ...item, percent: share(item.count) }));

    const departmentNames = new Set<string>(
      departments.map((dept) => dept.name).filter(Boolean),
    );
    employees.forEach((employee) => {
      if (employee.departmentName) departmentNames.add(employee.departmentName);
    });

    const departmentStats = [...departmentNames].map((name) => {
      const deptEmployees = employees.filter(
        (employee) => (employee.departmentName || 'Unassigned') === name,
      );
      const ids = new Set(
        deptEmployees.flatMap((employee) => [employee.id, employee.userId].filter(Boolean)),
      );
      const present = todayRecords.filter(
        (record) =>
          ids.has(record.employeeId) &&
          (record.status === AttendanceStatus.PRESENT || record.status === AttendanceStatus.LATE),
      ).length;
      const payrollCost = monthPayroll
        .filter((record) => ids.has(record.employeeId) || record.departmentName === name)
        .reduce((sum, record) => sum + (Number(record.netSalary) || 0), 0);
      return {
        name,
        count: deptEmployees.length,
        presentToday: present,
        presentRatio: deptEmployees.length > 0 ? Math.round((present / deptEmployees.length) * 100) : 0,
        payrollCost,
      };
    });

    return {
      totalEmployees,
      activeEmployees,
      presentToday,
      presentPercentage: presentPercent,
      monthlyPayrollCost,
      pendingLeaves,
      absentToday,
      departmentStats,
      leaveApplications: recentLeaves,
      employmentBreakdown,
    };
  }

  getExportData(type: string, actorUser?: User) {
    if (actorUser && actorUser.role === Role.EMPLOYEE) {
      throw new ForbiddenException('Employees cannot export aggregate report datasets');
    }

    const companyId = actorUser?.companyId;
    const employeeRows = this.db.employees.filter(
      (employee: any) =>
        !['ADMIN', 'SUPER_ADMIN', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(
          String(employee.role || '').toUpperCase(),
        ) && !this.isAdminIdentity(employee.userId || employee.id, employee.email),
    );
    const attendanceRows = this.db.attendanceRecords.filter(
      (record: any) =>
        !['ADMIN', 'SUPER_ADMIN', 'HR_ADMIN', 'COMPANY_ADMIN', 'ORG_ADMIN'].includes(
          String(record.role || '').toUpperCase(),
        ) &&
        !this.isAdminIdentity(record.userId || record.employeeId, record.email),
    );

    const inCompany = <T extends { companyId?: string | null }>(rows: T[]) =>
      actorUser && actorUser.role === Role.ADMIN && companyId
        ? rows.filter((row) => row.companyId === companyId)
        : rows;

    switch (type.toLowerCase()) {
      case 'employees':
        return inCompany(employeeRows).map((employee) => ({
          employeeCode: employee.employeeCode,
          name: `${employee.firstName || ''} ${employee.lastName || ''}`.trim(),
          email: employee.email,
          department: employee.departmentName || '',
          designation: employee.designationTitle || '',
          status: employee.status,
          joiningDate: employee.joiningDate || '',
        }));
      case 'attendance':
        return inCompany(attendanceRows).map((record) => ({
          employee: record.employeeName || '',
          date: record.date,
          checkIn: record.checkIn || '',
          checkOut: record.checkOut || '',
          workingHours: record.workingHours ?? 0,
          overtimeHours: record.overtimeHours ?? 0,
          status: record.status,
        }));
      case 'leaves':
        return inCompany(this.db.leaveRequests).map((leave) => ({
          employee: leave.employeeName,
          department: leave.departmentName || '',
          type: leave.leaveType,
          startDate: leave.startDate,
          endDate: leave.endDate,
          days: leave.daysCount,
          status: leave.status,
        }));
      case 'payroll':
        return inCompany(this.db.payrollRecords).map((record) => ({
          employee: record.employeeName,
          employeeCode: record.employeeCode,
          department: record.departmentName || '',
          month: record.payrollMonth,
          grossSalary: Number(record.grossSalary) || 0,
          netSalary: Number(record.netSalary) || 0,
          status: record.status,
        }));
      default:
        return inCompany(employeeRows).map((employee) => ({
          employeeCode: employee.employeeCode,
          name: `${employee.firstName || ''} ${employee.lastName || ''}`.trim(),
          email: employee.email,
          status: employee.status,
        }));
    }
  }
}
