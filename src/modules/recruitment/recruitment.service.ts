import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service.js';
import { JobOpening, Candidate, CandidateStatus, EmployeeStatus, Role, User } from '../../common/types.js';
import { CreateJobOpeningDto } from './dto/create-job.dto.js';
import { CreateCandidateDto } from './dto/create-candidate.dto.js';
import { UpdateCandidateStatusDto } from './dto/update-candidate-status.dto.js';
import { ScheduleInterviewDto } from './dto/schedule-interview.dto.js';
import { ConvertCandidateDto } from './dto/convert-candidate.dto.js';
import { EmployeeInvitationService } from '../employees/employee-invitation.service.js';

@Injectable()
export class RecruitmentService {
  constructor(
    private readonly db: DatabaseService,
    private readonly employeeInvitationService: EmployeeInvitationService,
  ) {}

  getJobs(actorUser?: User) {
    let list = this.db.jobs;
    if (actorUser && actorUser.role !== Role.SUPER_ADMIN && actorUser.companyId) {
      list = list.filter((j) => j.companyId === actorUser.companyId);
    }
    return list.map((job) => {
      const applicantCount = this.db.candidates.filter((c) => c.jobId === job.id).length;
      return { ...job, applicantCount };
    });
  }

  createJob(data: CreateJobOpeningDto, actorUser?: User): JobOpening {
    const targetCompanyId = actorUser?.companyId || this.db.companies[0]?.id || 'cmp-1';
    const targetCompanyCode =
      actorUser?.companyCode ||
      this.db.companies.find((c) => c.id === targetCompanyId)?.companyCode ||
      '';

    const newJob: JobOpening = {
      id: `job-${Date.now()}`,
      companyId: targetCompanyId,
      companyCode: targetCompanyCode,
      title: data.title || 'Untitled Role',
      departmentId: data.departmentId || '',
      departmentName: data.departmentName || '',
      designationTitle: data.designationTitle || data.title || '',
      location: data.location || '',
      employmentType: data.employmentType || 'Full-time',
      experienceLevel: data.experienceLevel || 'Mid-Level',
      openingsCount: data.openingsCount || 1,
      salaryRange: data.salaryRange || '',
      description: data.description || '',
      skillsRequired: data.skillsRequired || [],
      status: 'Published',
      postedDate: new Date().toISOString().split('T')[0],
      applicantCount: 0,
    };

    this.db.jobs.unshift(newJob);
    this.db.persist();
    return newJob;
  }

  async deleteJob(id: string, actorUser?: User) {
    const job = this.db.jobs.find((item) => item.id === id);
    if (!job) throw new NotFoundException('Job opening not found');
    if (actorUser?.role !== Role.SUPER_ADMIN && actorUser?.companyId && job.companyId !== actorUser.companyId) {
      throw new ForbiddenException('Cannot delete job opening of another company');
    }
    this.db.jobs = this.db.jobs.filter((item) => item.id !== id);
    this.db.candidates = this.db.candidates.filter((item) => item.jobId !== id);
    if (this.db.getMysqlPool() && this.db.isConnectedToMysql) {
      await this.db.getMysqlPool()!.query('DELETE FROM candidates WHERE jobId = ?', [id]);
      await this.db.getMysqlPool()!.query('DELETE FROM job_openings WHERE id = ?', [id]);
    }
    this.db.persist();
    return { success: true, message: `Job "${job.title}" and its candidates were deleted.` };
  }

  getCandidates(jobId?: string, actorUser?: User) {
    let list = this.db.candidates;

    if (actorUser && actorUser.role !== Role.SUPER_ADMIN && actorUser.companyId) {
      const companyJobIds = new Set(
        this.db.jobs.filter((j) => j.companyId === actorUser.companyId).map((j) => j.id),
      );
      list = list.filter(
        (c) =>
          c.companyId === actorUser.companyId || (c.jobId && companyJobIds.has(c.jobId)),
      );
    }

    if (jobId && jobId !== 'ALL') {
      list = list.filter((c) => c.jobId === jobId);
    }
    return list;
  }

  createCandidate(data: CreateCandidateDto, actorUser?: User): Candidate {
    const job = this.db.jobs.find((j) => j.id === data.jobId);
    if (!job) throw new NotFoundException('Selected job opening not found');
    if (actorUser?.role !== Role.SUPER_ADMIN && actorUser?.companyId && job.companyId !== actorUser.companyId) {
      throw new ForbiddenException('Cannot add candidate to another company job');
    }
    if (this.db.candidates.some((item) => item.email.toLowerCase() === data.email.toLowerCase() && item.jobId === job.id)) {
      throw new BadRequestException('This candidate is already added to the selected job.');
    }
    const targetCompanyId =
      job?.companyId || actorUser?.companyId || this.db.companies[0]?.id || 'cmp-1';
    const targetCompanyCode =
      job?.companyCode ||
      actorUser?.companyCode ||
      this.db.companies.find((c) => c.id === targetCompanyId)?.companyCode ||
      '';

    const newCandidate: Candidate = {
      id: `cand-${Date.now()}`,
      companyId: targetCompanyId,
      companyCode: targetCompanyCode,
      jobId: data.jobId || (job ? job.id : ''),
      jobTitle: job?.title || data.jobTitle || '',
      fullName: data.fullName,
      email: data.email,
      phone: data.phone || '',
      resumeUrl: data.resumeUrl || '',
      experienceYears: data.experienceYears || 0,
      currentCompany: data.currentCompany || '',
      skills: data.skills || [],
      source: data.source || 'Manual',
      status: CandidateStatus.APPLIED,
      appliedDate: new Date().toISOString().split('T')[0],
      rating: 0,
      notes: data.notes,
      interviews: [],
    };

    this.db.candidates.unshift(newCandidate);
    this.db.persist();
    return newCandidate;
  }

  async deleteCandidate(id: string, actorUser?: User) {
    const candidate = this.db.candidates.find((item) => item.id === id);
    if (!candidate) throw new NotFoundException('Candidate not found');
    if (
      actorUser?.role !== Role.SUPER_ADMIN &&
      actorUser?.companyId &&
      candidate.companyId !== actorUser.companyId
    ) {
      throw new ForbiddenException('Cannot delete candidate of another company');
    }
    this.db.candidates = this.db.candidates.filter((item) => item.id !== id);
    if (this.db.getMysqlPool() && this.db.isConnectedToMysql) {
      await this.db.getMysqlPool()!.query('DELETE FROM candidates WHERE id = ?', [id]);
    }
    this.db.persist();
    return { success: true, message: `Candidate "${candidate.fullName}" deleted.` };
  }

  updateCandidateStatus(id: string, dto: UpdateCandidateStatusDto, actorUser?: User) {
    const candidate = this.db.candidates.find((c) => c.id === id);
    if (!candidate) throw new NotFoundException('Candidate not found');

    if (actorUser && actorUser.role === Role.ADMIN && candidate.companyId && actorUser.companyId) {
      if (candidate.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot modify candidate of another company');
      }
    }

    const oldStatus = candidate.status;
    candidate.status = dto.status;
    const actorName = dto.actorName || actorUser?.email || 'Recruiter';

    this.db.logAudit(
      actorUser?.id || 'sys',
      actorName,
      actorUser?.role || 'RECRUITER',
      'CANDIDATE_STATUS_CHANGED',
      'Recruitment',
      `Moved candidate ${candidate.fullName} from ${oldStatus} to ${dto.status}`,
      candidate.id,
    );

    this.db.persist();
    return candidate;
  }

  scheduleInterview(candidateId: string, dto: ScheduleInterviewDto, actorUser?: User) {
    const candidate = this.db.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new NotFoundException('Candidate not found');

    if (actorUser && actorUser.role === Role.ADMIN && candidate.companyId && actorUser.companyId) {
      if (candidate.companyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot schedule interview for candidate of another company');
      }
    }

    if (!candidate.interviews) candidate.interviews = [];

    const interview = {
      id: `int-${Date.now()}`,
      round: dto.round,
      interviewerName: dto.interviewerName,
      scheduledAt: dto.scheduledAt,
      status: 'Scheduled' as const,
    };

    candidate.interviews.push(interview);
    candidate.status = CandidateStatus.INTERVIEW;

    const interviewer = this.db.users.find(
      (u) =>
        `${u.firstName || ''} ${u.lastName || ''}`.trim().toLowerCase() === (dto.interviewerName || '').trim().toLowerCase() ||
        u.email.toLowerCase() === (dto.interviewerName || '').trim().toLowerCase(),
    );
    const targetUserId = interviewer ? interviewer.id : actorUser?.id;

    const recNotif = {
      id: `notif-${Date.now()}`,
      companyId: candidate.companyId || actorUser?.companyId || '',
      companyCode: candidate.companyCode || actorUser?.companyCode || '',
      userId: targetUserId,
      title: 'Interview Scheduled',
      message: `Interview for ${candidate.fullName} with ${dto.interviewerName} scheduled for ${dto.scheduledAt}`,
      type: 'recruitment',
      isRead: false,
      createdAt: new Date().toISOString(),
      link: '/recruitment',
    };

    this.db.notifications.unshift(recNotif);
    void this.db.saveNotificationToMysql(recNotif);

    this.db.persist();
    return candidate;
  }

  private invitationResponse(email: string, invitation: { sent: boolean; rawToken?: string; error?: string }) {
    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
    return {
      email,
      sent: invitation.sent,
      error: invitation.error,
      rawToken: invitation.rawToken,
      setupUrl: invitation.rawToken
        ? `${frontendUrl}/set-password?token=${encodeURIComponent(invitation.rawToken)}`
        : undefined,
    };
  }

  private async createSetupInvitation(user: User, company?: { companyName?: string; name?: string }) {
    return this.employeeInvitationService.createAndSendInvitation({
      userId: user.id,
      email: user.email,
      employeeName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
      companyId: user.companyId || '',
      companyCode: user.companyCode || '',
      companyName: company?.companyName || company?.name || 'Your Company',
      expiresInSeconds: 24 * 60 * 60,
    });
  }

  async createPasswordLink(candidateId: string, actorUser?: User) {
    const candidate = this.db.candidates.find((item) => item.id === candidateId);
    if (!candidate) throw new NotFoundException('Candidate not found');
    const user = this.db.users.find(
      (item) => item.email?.toLowerCase() === candidate.email?.toLowerCase(),
    );
    if (!user) throw new NotFoundException('Hire this candidate before creating a password link.');
    if (actorUser?.role === Role.ADMIN && actorUser.companyId && user.companyId !== actorUser.companyId) {
      throw new ForbiddenException('Cannot manage an employee from another company.');
    }
    const company = this.db.companies.find((item) => item.id === user.companyId);
    const invitation = await this.createSetupInvitation(user, company);
    return {
      success: true,
      invitation: this.invitationResponse(user.email, invitation),
      message: invitation.sent
        ? `Password setup email sent to ${user.email}.`
        : 'Email service is not configured. Share the setup link directly.',
    };
  }

  async convertToEmployee(candidateId: string, dto?: ConvertCandidateDto, actorUser?: User) {
    const candidate = this.db.candidates.find((c) => c.id === candidateId);
    if (!candidate) throw new NotFoundException('Candidate not found');

    const existingUser = this.db.users.find(
      (item) => item.email?.toLowerCase() === candidate.email?.toLowerCase(),
    );
    if (existingUser) {
      const company = this.db.companies.find((item) => item.id === existingUser.companyId);
      const invitation = await this.createSetupInvitation(existingUser, company);
      candidate.status = CandidateStatus.HIRED;
      this.db.persist();
      return {
        success: true,
        invitation: this.invitationResponse(existingUser.email, invitation),
        message: invitation.sent
          ? `Password setup email sent to ${existingUser.email}.`
          : 'Employee already exists. Email service is not configured, so share the setup link directly.',
      };
    }

    const targetCompanyId =
      candidate.companyId || actorUser?.companyId || this.db.companies[0]?.id || 'cmp-1';
    const targetCompany = this.db.companies.find((c) => c.id === targetCompanyId);
    const targetCompanyCode = candidate.companyCode || targetCompany?.companyCode || 'CMP-000001';

    if (actorUser && actorUser.role === Role.ADMIN && actorUser.companyId) {
      if (targetCompanyId !== actorUser.companyId) {
        throw new ForbiddenException('Cannot convert candidate of another company');
      }
    }

    candidate.status = CandidateStatus.HIRED;

    const nextCodeNum = this.db.employees.length + 1;
    const employeeCode = `PAN-${String(nextCodeNum).padStart(3, '0')}`;
    const [firstName, ...rest] = candidate.fullName.split(' ');
    const lastName = rest.join(' ') || 'Employee';
    const actorName = dto?.actorName || actorUser?.email || 'HR Admin';

    const userId = `user-${Date.now()}`;

    const newEmployee = {
      id: userId,
      userId,
      companyId: targetCompanyId,
      companyCode: targetCompanyCode,
      employeeCode,
      firstName,
      lastName,
      email: candidate.email,
      phone: candidate.phone,
      avatarUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
      gender: 'Other' as const,
      dateOfBirth: '1995-01-01',
      address: 'Corporate HQ',
      emergencyContact: {
        name: 'Emergency Contact',
        relationship: 'Kin',
        phone: candidate.phone,
      },
      joiningDate: new Date().toISOString().split('T')[0],
      employmentType: 'Full-time' as const,
      status: EmployeeStatus.PROBATION,
      departmentId: 'dept-1',
      departmentName: 'Engineering',
      designationId: 'des-3',
      designationTitle: candidate.jobTitle,
      workLocationId: 'loc-1',
      workLocationName: 'Corporate Headquarters',
      shift: 'General Shift (9 AM - 6 PM)',
      bankDetails: {
        bankName: 'Silicon Valley Bank',
        accountNumber: '99201948191',
        ifscOrRouting: 'SVB00129',
        accountHolderName: `${firstName} ${lastName}`,
      },
      taxInformation: {
        taxId: `TX-${Math.floor(100000 + Math.random() * 900000)}`,
        panOrSsn: '***-**-4910',
        taxRegime: 'New Regime',
      },
      education: [{ degree: 'B.S. in Computer Science', institution: 'University', year: 2018 }],
      previousExperience: [
        {
          company: candidate.currentCompany || 'Prior Tech Co',
          role: candidate.jobTitle,
          years: candidate.experienceYears,
        },
      ],
      skills: candidate.skills,
      salary: {
        basic: 6500,
        hra: 2600,
        allowances: 1600,
        bonus: 800,
        pf: 780,
        tax: 1100,
        professionalTax: 200,
        gross: 11500,
        net: 9420,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.db.employees.unshift(newEmployee as any);

    // Also register unified User record in users table
    const newUser: User = {
      id: userId,
      email: candidate.email.toLowerCase().trim(),
      phone: candidate.phone || '',
      password: '',
      firstName,
      lastName,
      role: Role.EMPLOYEE,
      isSuperAdmin: false,
      status: 'Active',
      companyId: targetCompanyId,
      companyCode: targetCompanyCode,
      employeeId: userId,
      employeeCode,
      avatarUrl: newEmployee.avatarUrl,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any;
    this.db.users.unshift(newUser);
    await this.db.saveUserToMysql(newUser);

    const invitation = await this.createSetupInvitation(newUser, targetCompany);

    this.db.logAudit(
      actorUser?.id || 'sys',
      actorName,
      actorUser?.role || 'ADMIN',
      'CANDIDATE_CONVERTED_TO_EMPLOYEE',
      'Recruitment',
      `Converted candidate ${candidate.fullName} into employee ${newEmployee.employeeCode}`,
      newEmployee.id,
    );

    this.db.persist();
    return {
      success: true,
      employee: newEmployee,
      invitation: this.invitationResponse(newUser.email, invitation),
      message: invitation.sent
        ? `Candidate converted to Employee (${newEmployee.employeeCode}). Password setup email sent to ${newUser.email}.`
        : `Candidate converted to Employee (${newEmployee.employeeCode}). Invitation created, but email delivery failed.`,
    };
  }
}
