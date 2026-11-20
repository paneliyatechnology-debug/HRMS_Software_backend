import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service.js';
import { Employee, EmployeeStatus, NotificationItem, Role, User } from '../../common/types.js';
import { ChatService } from '../events/chat.service.js';
import { EventsGateway } from '../events/events.gateway.js';
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import { QueryEmployeeDto } from './dto/query-employee.dto.js';
import { generateLoginPassword, hashPassword } from '../../common/utils/password.util.js';
import { EmployeeInvitationService } from './employee-invitation.service.js';

function publicEmployee(employee: Employee) {
  const { password: _password, ...rest } = employee;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value == null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

@Injectable()
export class EmployeesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly invitationService: EmployeeInvitationService,
    @Optional() private readonly chatService?: ChatService,
    @Optional() private readonly eventsGateway?: EventsGateway,
  ) {}

  findAll(params?: QueryEmployeeDto, actorUser?: User) {
    let result = [...this.db.employees].filter((emp) => {
      const linkedUser = this.db.users.find(
        (u) => u.id === emp.userId || u.employeeId === emp.id || (u.email && emp.email && u.email.toLowerCase() === emp.email.toLowerCase()),
      );
      if (linkedUser && (linkedUser.role === Role.SUPER_ADMIN || linkedUser.role === Role.ADMIN || linkedUser.isSuperAdmin)) {
        return false;
      }
      if (emp.isSuperAdmin) return false;
      const fullName = `${emp.firstName || ''} ${emp.lastName || ''}`.toLowerCase();
      if (fullName.includes('super admin') || fullName.includes('superadmin') || fullName.includes('ravi admin')) return false;
      if (emp.email?.toLowerCase().includes('superadmin')) return false;
      return true;
    });

    // Multi-company isolation
    if (actorUser) {
      if (actorUser.role === Role.ADMIN || actorUser.role === Role.EMPLOYEE) {
        if (actorUser.companyId) {
          result = result.filter((e) => e.companyId === actorUser.companyId);
        }
      } else if (actorUser.role === Role.SUPER_ADMIN && params?.companyId) {
        result = result.filter((e) => e.companyId === params.companyId);
      }
    }

    if (params?.search) {
      const q = params.search.toLowerCase();
      result = result.filter(
        (e) =>
          `${e.firstName} ${e.lastName}`.toLowerCase().includes(q) ||
          e.email.toLowerCase().includes(q) ||
          e.employeeCode.toLowerCase().includes(q) ||
          (e.companyCode && e.companyCode.toLowerCase().includes(q)) ||
          (e.designationTitle || '').toLowerCase().includes(q) ||
          (e.departmentName || '').toLowerCase().includes(q) ||
          (e.skills || []).some((s) => s.toLowerCase().includes(q)),
      );
    }

    if (params?.departmentId && params.departmentId !== 'ALL') {
      result = result.filter((e) => e.departmentId === params.departmentId);
    }

    if (params?.status && params.status !== 'ALL') {
      result = result.filter((e) => e.status === params.status);
    }

    if (params?.employmentType && params.employmentType !== 'ALL') {
      result = result.filter((e) => e.employmentType === params.employmentType);
    }

    return result.map((employee) => publicEmployee(employee));
  }

  findOne(id: string, actorUser?: User) {
    const employee = this.db.employees.find((e) => e.id === id || e.employeeCode === id);
    if (!employee) {
      throw new NotFoundException(`Employee with ID "${id}" not found`);
    }

    // Multi-company isolation: Admin can only access their own company's employees
    if (actorUser && actorUser.role === Role.ADMIN) {
      if (actorUser.companyId && employee.companyId && employee.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot access employee belonging to another company.');
      }
    }

    // Tab aggregate details
    const attendance = this.db.attendanceRecords.filter((a) => a.employeeId === employee.id);
    const leaves = this.db.leaveRequests.filter((l) => l.employeeId === employee.id);
    const leaveBalance = this.db.leaveBalances.find((b) => b.employeeId === employee.id);
    const documents = this.db.documents.filter((d) => d.employeeId === employee.id);
    const assets = this.db.assets.filter((a) => a.assignedToEmployeeId === employee.id);
    const performance = this.db.performanceReviews.filter((p) => p.employeeId === employee.id);
    const trainings = this.db.employeeTrainings.filter((t) => t.employeeId === employee.id);
    const payrolls = this.db.payrollRecords.filter((p) => p.employeeId === employee.id);
    const auditLogs = this.db.auditLogs.filter(
      (l) => l.recordId === employee.id || l.details.includes(employee.firstName),
    );

    const company = this.db.companies.find((c) => c.id === employee.companyId);

    return {
      ...publicEmployee(employee),
      company: company || null,
      tabsData: {
        attendance,
        leaves,
        leaveBalance,
        documents,
        assets,
        performance,
        trainings,
        payrolls,
        activity: auditLogs,
      },
    };
  }

  /**
   * Concurrency-safe, sequential Employee Code generator scoped to target company
   * e.g. EMP-000001, EMP-000002... restarts for each company.
   */
  generateNextEmployeeCode(companyId?: string): string {
    let maxNum = 0;
    const scopedEmployees = companyId
      ? this.db.employees.filter((e) => e.companyId === companyId)
      : this.db.employees;

    for (const emp of scopedEmployees) {
      if (emp.employeeCode) {
        const match = emp.employeeCode.match(/(\d+)/);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxNum) {
            maxNum = num;
          }
        }
      }
    }
    const nextNum = maxNum + 1;
    return `EMP-${String(nextNum).padStart(6, '0')}`;
  }

  getNextCode(companyId?: string): { nextCode: string; companyCode?: string } {
    const nextCode = this.generateNextEmployeeCode(companyId);
    const company = companyId ? this.db.companies.find((c) => c.id === companyId) : null;
    return { nextCode, companyCode: company?.companyCode };
  }

  async create(data: CreateEmployeeDto, actorName = 'Admin', companyIdOverride?: string, actor?: any) {
    // Determine target company:
    // If companyIdOverride is provided (from Admin token or SuperAdmin explicit selection), use it
    let targetCompanyId = companyIdOverride || data.companyId;
    let targetCompany: any;
    if (targetCompanyId) {
      targetCompany = this.db.companies.find(
        (c) => c.id === targetCompanyId || c.companyCode === targetCompanyId,
      );
      // Older frontend sessions used this removed demo-company ID. Resolve it
      // to the first real company instead of rejecting an otherwise valid request.
      if (!targetCompany && targetCompanyId === 'comp-paneliya' && this.db.companies.length > 0) {
        targetCompany = this.db.companies[0];
        targetCompanyId = targetCompany.id;
      }
      if (!targetCompany) {
        throw new NotFoundException(
          `Company with ID or code "${targetCompanyId}" not found. Please provide an existing company.`,
        );
      }
    } else if (this.db.companies.length > 0) {
      targetCompany = this.db.companies[0];
    }

    if (!targetCompany) {
      throw new BadRequestException('No valid company found to assign this employee to.');
    }

    const releaseEmailLock = this.db.acquireEmailLock(data.email, targetCompany.id);
    let releasePhoneLock = () => {};
    if (data.phone) {
      releasePhoneLock = this.db.acquirePhoneLock(data.phone, targetCompany.id);
    }

    try {
      const normalizedEmail = await this.db.assertEmailUnique(data.email, targetCompany.id, undefined, true);
      const normalizedPhone = data.phone
        ? await this.db.assertPhoneUnique(data.phone, targetCompany.id, undefined, true)
        : '';
      const userId = `user-${Date.now()}`;
      const newId = userId;

      // Scoped automatic generation of sequential employee code (e.g. EMP-000001 per company)
      const employeeCode = this.generateNextEmployeeCode(targetCompany.id);

      const department = this.db.departments.find((d) => d.id === data.departmentId);
      const designation = this.db.designations.find((d) => d.id === data.designationId);
      const location =
        this.db.locations.find((l) => l.id === data.workLocationId) || this.db.locations[0];

      // Dynamic salary calculation
      let salary = data.salary;
      if (data.salary && Object.keys(data.salary).length > 0) {
        const basic = data.salary.basic || 0;
        const hra = data.salary.hra || 0;
        const allowances = data.salary.allowances || 0;
        const bonus = data.salary.bonus || 0;
        const pf = data.salary.pf || 0;
        const tax = data.salary.tax || 0;
        const professionalTax = (data.salary as any).professionalTax || 0;
        const gross =
          (data.salary as any).gross !== undefined
            ? (data.salary as any).gross
            : basic + hra + allowances + bonus;
        const net =
          (data.salary as any).net !== undefined
            ? (data.salary as any).net
            : gross - (pf + tax + professionalTax);
        salary = {
          basic,
          hra,
          allowances,
          bonus,
          pf,
          tax,
          professionalTax,
          gross,
          net,
        } as any;
      }

      const plainPassword = data.password?.trim() || generateLoginPassword();
      const userPassword = hashPassword(plainPassword);
      const userRole = data.role || Role.EMPLOYEE;
      const isSuperAdmin = userRole === Role.SUPER_ADMIN;

      const newEmployee: Employee = {
        id: newId,
        employeeCode,
        companyId: targetCompany.id,
        companyCode: targetCompany.companyCode,
        userId,
        password: userPassword,
        isSuperAdmin,
        firstName: data.firstName ? data.firstName.trim() : '',
        lastName: data.lastName ? data.lastName.trim() : '',
        email: normalizedEmail,
        phone: normalizedPhone,
        avatarUrl: data.avatarUrl || '',
        gender: (data.gender as any) || 'Other',
        dateOfBirth: data.dateOfBirth || '',
        address: data.address || '',
        emergencyContact: (data.emergencyContact as any) || {},
        joiningDate: data.joiningDate || new Date().toISOString().split('T')[0],
        employmentType: (data.employmentType as any) || 'Full-time',
        status: data.status || EmployeeStatus.ACTIVE,
        departmentId: department?.id || data.departmentId || '',
        departmentName: department?.name || '',
        designationId: designation?.id || data.designationId || '',
        designationTitle: designation?.title || '',
        reportingManagerId: data.reportingManagerId || '',
        reportingManagerName: data.reportingManagerName || '',
        workLocationId: location?.id || data.workLocationId || '',
        workLocationName: location?.name || '',
        shift: data.shift || '',
        bankDetails: (data.bankDetails as any) || {},
        taxInformation: (data.taxInformation as any) || {},
        education: data.education || [],
        previousExperience: data.previousExperience || [],
        skills: data.skills || [],
        salary: (salary as any) || {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      this.db.employees.unshift(newEmployee);

      const newUser: User = {
        id: userId,
        email: normalizedEmail,
        phone: newEmployee.phone,
        password: userPassword,
        firstName: newEmployee.firstName,
        lastName: newEmployee.lastName,
        role: userRole,
        isSuperAdmin,
        status: 'Active',
        companyId: targetCompany.id,
        companyCode: targetCompany.companyCode,
        employeeId: newEmployee.id,
        employeeCode: newEmployee.employeeCode,
        avatarUrl: newEmployee.avatarUrl,
        gender: newEmployee.gender,
        dateOfBirth: newEmployee.dateOfBirth,
        address: newEmployee.address,
        joiningDate: newEmployee.joiningDate,
        employmentType: newEmployee.employmentType,
        departmentId: newEmployee.departmentId,
        departmentName: newEmployee.departmentName,
        designationId: newEmployee.designationId,
        designationTitle: newEmployee.designationTitle,
        reportingManagerId: newEmployee.reportingManagerId,
        reportingManagerName: newEmployee.reportingManagerName,
        workLocationId: newEmployee.workLocationId,
        workLocationName: newEmployee.workLocationName,
        shift: newEmployee.shift,
        emergencyContact: newEmployee.emergencyContact,
        bankDetails: newEmployee.bankDetails,
        taxInformation: newEmployee.taxInformation,
        education: newEmployee.education,
        previousExperience: newEmployee.previousExperience,
        skills: newEmployee.skills,
        salary: newEmployee.salary,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.db.users.push(newUser);

      // Persist directly and immediately to live MySQL
      await this.db.saveUserToMysql(newUser);
      await this.db.saveLeaveBalanceToMysql({
        id: `bal-${newEmployee.id}`,
        companyId: targetCompany.id,
        companyCode: targetCompany.companyCode,
        employeeId: newEmployee.id,
        year: 2026,
        casualLeave: { total: 12, used: 0, remaining: 12 },
        sickLeave: { total: 10, used: 0, remaining: 10 },
        paidLeave: { total: 15, used: 0, remaining: 15 },
      });

      // Create initial leave balance
      this.db.leaveBalances.push({
        id: `bal-${newEmployee.id}`,
        employeeId: newEmployee.id,
        year: 2026,
        casualLeave: { total: 12, used: 0, remaining: 12 },
        sickLeave: { total: 10, used: 0, remaining: 10 },
        paidLeave: { total: 15, used: 0, remaining: 15 },
      });

      // Update department count
      if (department) {
        department.employeeCount += 1;
      }

      this.db.logAudit(
        'sys',
        actorName,
        'ADMIN',
        'EMPLOYEE_CREATED',
        'Employee Management',
        `Created new employee ${newEmployee.firstName} ${newEmployee.lastName} (${newEmployee.employeeCode}) in company ${targetCompany.companyCode}`,
        newEmployee.id,
      );

      // -------------------------------------------------------------
      // EMAIL INVITATION TRIGGER:
      // ONLY trigger when an ADMIN creates an EMPLOYEE (Role.ADMIN -> Role.EMPLOYEE)
      // NEVER trigger when SUPER_ADMIN creates an ADMIN or employee.
      // -------------------------------------------------------------
      if (actor?.role === Role.ADMIN && userRole === Role.EMPLOYEE) {
        try {
          const invResult = await this.invitationService.createAndSendInvitation({
            userId: newEmployee.id,
            email: newEmployee.email,
            employeeName: `${newEmployee.firstName} ${newEmployee.lastName}`.trim(),
            companyId: targetCompany.id,
            companyCode: targetCompany.companyCode,
            companyName: targetCompany.name || targetCompany.companyName || 'Your Company',
            temporaryPassword: plainPassword,
          });
          (newEmployee as any).invitation = {
            id: invResult.invitationId,
            sent: invResult.sent,
            error: invResult.error,
            rawToken: invResult.rawToken,
          };
        } catch (invErr: any) {
          this.db.logAudit(
            'sys',
            actorName,
            'ADMIN',
            'INVITATION_EMAIL_FAILED',
            'Employee Management',
            `Invitation email could not be delivered for employee ${newEmployee.id}: ${invErr.message}`,
            newEmployee.id,
          );
        }
      }

      this.db.persist();
      return newEmployee;
    } finally {
      releaseEmailLock();
      releasePhoneLock();
    }
  }

  async update(id: string, data: UpdateEmployeeDto, actorName = 'Admin', actorUser?: User) {
    const idx = this.db.employees.findIndex(
      (e) => e.id === id || e.employeeCode.toLowerCase() === id.toLowerCase(),
    );
    if (idx === -1) {
      throw new NotFoundException(`Employee ${id} not found`);
    }

    const current = this.db.employees[idx];
    const previousDepartmentId = current.departmentId;

    // Multi-company isolation check: Admin can only update employees in their company
    if (actorUser && actorUser.role === Role.ADMIN) {
      if (actorUser.companyId && current.companyId && current.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot modify employee belonging to another company.');
      }
      // An Admin cannot grant SuperAdmin role or alter company association
      if (data.role === Role.SUPER_ADMIN) {
        throw new ForbiddenException('Admin cannot grant SuperAdmin privileges.');
      }
    }

    // Company-scoped email uniqueness check on update
    if (data.email) {
      const normalizedEmail = await this.db.assertEmailUnique(data.email, current.companyId, current.userId || current.id);
      data.email = normalizedEmail;
    }

    // Company-scoped phone uniqueness check on update
    if (data.phone) {
      const normalizedPhone = await this.db.assertPhoneUnique(data.phone, current.companyId, current.userId || current.id);
      data.phone = normalizedPhone;
    }

    const updated: Employee = {
      ...current,
      ...(data as any),
      // Preserve fixed company association and codes
      companyId: current.companyId,
      companyCode: current.companyCode,
      employeeCode: current.employeeCode,
      salary: {
        ...current.salary,
        ...(data.salary || {}),
      },
      updatedAt: new Date().toISOString(),
    };
    this.db.alignEmployeeOrg(updated);

    this.db.employees[idx] = updated;

    // Keep associated user account synchronized
    const user = this.db.users.find(
      (u) => u.employeeId === current.id || u.email.toLowerCase() === current.email.toLowerCase(),
    );
    if (user) {
      if (data.email) user.email = data.email;
      if (data.firstName) user.firstName = data.firstName;
      if (data.lastName) user.lastName = data.lastName;
      if (data.phone) user.phone = data.phone;
      if (data.password) user.password = hashPassword(data.password);
      if (data.avatarUrl) user.avatarUrl = data.avatarUrl;
      if (data.role && actorUser?.role === Role.SUPER_ADMIN) user.role = data.role;
      user.employeeId = updated.id;
      user.employeeCode = updated.employeeCode;
      user.gender = updated.gender;
      user.dateOfBirth = updated.dateOfBirth;
      user.address = updated.address;
      user.joiningDate = updated.joiningDate;
      user.employmentType = updated.employmentType;
      user.departmentId = updated.departmentId;
      user.departmentName = updated.departmentName;
      user.designationId = updated.designationId;
      user.designationTitle = updated.designationTitle;
      user.reportingManagerId = updated.reportingManagerId;
      user.reportingManagerName = updated.reportingManagerName;
      user.workLocationId = updated.workLocationId;
      user.workLocationName = updated.workLocationName;
      user.shift = updated.shift;
      user.emergencyContact = updated.emergencyContact;
      user.bankDetails = updated.bankDetails;
      user.taxInformation = updated.taxInformation;
      user.education = updated.education;
      user.previousExperience = updated.previousExperience;
      user.skills = updated.skills;
      user.salary = updated.salary;
      if (data.status) user.status = data.status;
      user.updatedAt = new Date().toISOString();
      (updated as Employee & { role?: Role }).role = user.role;
      await this.db.saveUserToMysql(user);
      if (String(user.status).toLowerCase() === 'active') {
        await this.db.removeCompletedResignationForActiveEmployee([
          user.id,
          user.employeeId,
          updated.id,
          updated.userId,
        ]);
      }
    }

    this.db.logAudit(
      'sys',
      actorName,
      'ADMIN',
      'EMPLOYEE_UPDATED',
      'Employee Management',
      `Updated details for employee ${updated.firstName} ${updated.lastName} (${updated.employeeCode})`,
      updated.id,
    );

    this.db.persist();

    if (
      actorUser &&
      actorUser.role !== Role.EMPLOYEE &&
      data.departmentId &&
      data.departmentId !== previousDepartmentId
    ) {
      const recipient = user;
      const recipientId = recipient?.id || updated.userId || updated.id;
      if (recipientId && recipientId !== actorUser.id) {
        await this.notifyDepartmentAssignment(updated, recipientId, actorUser);
      }
    }

    return updated;
  }

  private async notifyDepartmentAssignment(employee: Employee, recipientId: string, actorUser: User) {
    const actorName = `${actorUser.firstName || ''} ${actorUser.lastName || ''}`.trim() || 'HR Admin';
    const department = this.db.departments.find((item) => item.id === employee.departmentId);
    const departmentName = department?.name || employee.departmentName;
    const content = departmentName
      ? `${actorName} added you to the ${departmentName} department.`
      : `${actorName} added you to a department.`;
    const now = new Date().toISOString();
    const recipientName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || employee.email;
    const message = {
      id: `msg-dept-assign-${employee.id}-${Date.now()}`,
      companyId: employee.companyId,
      companyCode: employee.companyCode,
      conversationId: `conv-company-admin-${recipientId}`,
      senderId: 'company-admin',
      senderName: actorName,
      senderRole: 'admin',
      recipientId,
      recipientName,
      content,
      timestamp: now,
      status: 'delivered',
    };
    await this.chatService?.saveMessage(message);
    this.eventsGateway?.publishChatMessage(message);

    const notif: NotificationItem = {
      id: `notif-dept-assign-${employee.id}-${Date.now()}`,
      companyId: employee.companyId,
      companyCode: employee.companyCode,
      userId: recipientId,
      title: 'Added to department',
      message: content,
      type: 'system',
      isRead: false,
      createdAt: now,
      link: '/departments',
    };
    this.db.notifications.unshift(notif);
    void this.db.saveNotificationToMysql(notif);
    this.eventsGateway?.emitNotification({
      title: notif.title,
      message: notif.message,
      type: 'info',
      module: 'organization',
      companyId: employee.companyId,
      companyCode: employee.companyCode,
      userId: recipientId,
    });
  }

  async remove(id: string, actorName = 'Admin', actorUser?: User) {
    const employeeIndex = this.db.employees.findIndex(
      (e) => e.id === id || e.employeeCode.toLowerCase() === id.toLowerCase(),
    );
    if (employeeIndex === -1) {
      throw new NotFoundException(`Employee ${id} not found`);
    }
    const employee = this.db.employees[employeeIndex];

    // Multi-company isolation: Admin can only remove employees in their company.
    if (actorUser && actorUser.role === Role.ADMIN) {
      if (actorUser.companyId && employee.companyId && employee.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot remove employee belonging to another company.');
      }
    }

    const userIndex = this.db.users.findIndex(
      (u) => u.employeeId === employee.id || u.email.toLowerCase() === employee.email.toLowerCase(),
    );
    const linkedUser = userIndex >= 0 ? this.db.users[userIndex] : undefined;

    if (
      actorUser &&
      (actorUser.id === linkedUser?.id ||
        actorUser.employeeId === employee.id ||
        actorUser.email.toLowerCase() === employee.email.toLowerCase())
    ) {
      throw new ForbiddenException('You cannot remove your own account.');
    }

    this.db.employees.splice(employeeIndex, 1);
    if (userIndex >= 0) this.db.users.splice(userIndex, 1);

    await this.db.deleteUserFromMysql(linkedUser?.id || employee.id, employee.email || linkedUser?.email, [
      employee.id,
      employee.userId,
      employee.employeeCode,
      linkedUser?.id,
      linkedUser?.employeeId,
      linkedUser?.employeeCode,
    ]);

    this.db.logAudit(
      'sys',
      actorName,
      'ADMIN',
      'EMPLOYEE_DELETED',
      'Employee Management',
      `Deleted employee ${employee.firstName} ${employee.lastName} (${employee.employeeCode})`,
      employee.id,
    );

    this.db.persist();
    return {
      success: true,
      message: `Employee ${employee.employeeCode} has been deleted successfully.`,
      employee,
    };
  }

  async bulkRemove(ids: string[], actorName = 'Admin', actorUser?: User) {
    const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    const results = [];

    for (const id of uniqueIds) {
      results.push(await this.remove(id, actorName, actorUser));
    }

    return {
      success: true,
      deletedCount: results.length,
      message: `${results.length} employee${results.length === 1 ? '' : 's'} deleted successfully.`,
    };
  }
}
