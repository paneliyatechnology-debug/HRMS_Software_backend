import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ACCESS_DENIED } from '../permission/permission.model.js';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { db } from '../config/database.js';
import type { DepartmentRecord, TaskPriority, TaskRecord, TaskStatus, TeamMember, TeamRecord } from './manager.model.js';

interface DepartmentRow extends RowDataPacket {
  id: string;
  companyId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

interface TeamRow extends RowDataPacket {
  id: string;
  companyId: string;
  departmentId: string;
  departmentName: string | null;
  name: string;
  leaderId: string | null;
  leaderName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MemberRow extends RowDataPacket {
  teamId: string;
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  status: string;
}

interface TaskRow extends RowDataPacket {
  id: string;
  companyId: string;
  teamId: string;
  teamName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  assigneeId: string;
  assigneeName: string | null;
  title: string;
  description: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  startDate: string | null;
  dueDate: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const toDepartment = (row: DepartmentRow): DepartmentRecord => ({
  id: row.id,
  companyId: row.companyId,
  name: row.name,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const toMember = (row: MemberRow): TeamMember => ({
  id: row.id,
  firstName: row.firstName,
  lastName: row.lastName,
  email: row.email,
  role: row.role,
  status: row.status,
});

const toTask = (row: TaskRow): TaskRecord => ({
  id: row.id,
  companyId: row.companyId,
  teamId: row.teamId,
  teamName: row.teamName?.trim() || null,
  departmentId: row.departmentId,
  departmentName: row.departmentName?.trim() || null,
  assigneeId: row.assigneeId,
  assigneeName: row.assigneeName?.trim() || null,
  title: row.title,
  description: row.description,
  priority: row.priority,
  status: row.status,
  startDate: row.startDate,
  dueDate: row.dueDate,
  createdBy: row.createdBy,
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const TEAM_SELECT = `SELECT t.id, t.companyId, t.departmentId, d.name AS departmentName, t.name, t.leaderId,
  TRIM(CONCAT(IFNULL(leader.firstName, ''), ' ', IFNULL(leader.lastName, ''))) AS leaderName,
  t.createdAt, t.updatedAt
  FROM teams t
  LEFT JOIN departments d ON d.id = t.departmentId
  LEFT JOIN users leader ON leader.id = t.leaderId`;

const TASK_SELECT = `SELECT k.id, k.companyId, k.teamId, t.name AS teamName, t.departmentId, d.name AS departmentName,
  k.assigneeId, TRIM(CONCAT(IFNULL(u.firstName, ''), ' ', IFNULL(u.lastName, ''))) AS assigneeName,
  k.title, k.description, k.priority, k.status,
  DATE_FORMAT(k.startDate, '%Y-%m-%d') AS startDate, DATE_FORMAT(k.dueDate, '%Y-%m-%d') AS dueDate,
  k.createdBy, k.createdAt, k.updatedAt
  FROM tasks k
  LEFT JOIN teams t ON t.id = k.teamId
  LEFT JOIN departments d ON d.id = t.departmentId
  LEFT JOIN users u ON u.id = k.assigneeId`;

@Injectable()
export class ManagerService {
  async ensureTable() {
    await db.query(`
      CREATE TABLE IF NOT EXISTS departments (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        name VARCHAR(80) NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_department_name (companyId, name)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS teams (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        departmentId VARCHAR(36) NOT NULL,
        name VARCHAR(80) NOT NULL,
        leaderId VARCHAR(36) NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_team_name (companyId, departmentId, name)
      )
    `);
    try {
      await db.query('ALTER TABLE teams ADD COLUMN leaderId VARCHAR(36) NULL AFTER name');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS team_members (
        id VARCHAR(36) NOT NULL,
        teamId VARCHAR(36) NOT NULL,
        userId VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_team_member (teamId, userId)
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id VARCHAR(36) NOT NULL,
        companyId VARCHAR(36) NOT NULL,
        teamId VARCHAR(36) NOT NULL,
        assigneeId VARCHAR(36) NOT NULL,
        title VARCHAR(120) NOT NULL,
        description VARCHAR(500) NULL,
        priority ENUM('Low','Medium','High') NOT NULL DEFAULT 'Medium',
        status ENUM('Pending','In Progress','Done') NOT NULL DEFAULT 'Pending',
        startDate DATE NULL,
        dueDate DATE NULL,
        createdBy VARCHAR(36) NOT NULL,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_tasks_company (companyId),
        KEY idx_tasks_team (teamId),
        KEY idx_tasks_assignee (assigneeId)
      )
    `);
    try {
      await db.query('ALTER TABLE users ADD COLUMN departmentId VARCHAR(36) NULL AFTER companyId');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    try {
      await db.query('ALTER TABLE tasks ADD COLUMN startDate DATE NULL AFTER status');
    } catch (error: any) {
      if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
    }
    await this.ensureDemo();
  }

  async listDepartments(companyId: string) {
    const [rows] = await db.query<DepartmentRow[]>(
      'SELECT id, companyId, name, createdAt, updatedAt FROM departments WHERE companyId = ? ORDER BY name',
      [companyId],
    );
    return { data: rows.map(toDepartment) };
  }

  async createDepartment(companyId: string, name: string) {
    if (await this.departmentByName(companyId, name)) throw new ConflictException('This department already exists.');
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query('INSERT INTO departments (id, companyId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)', [
      id,
      companyId,
      name,
      now,
      now,
    ]);
    return this.department(companyId, id);
  }

  async updateDepartment(companyId: string, id: string, name: string) {
    await this.department(companyId, id);
    const taken = await this.departmentByName(companyId, name);
    if (taken && taken.id !== id) throw new ConflictException('This department already exists.');
    await db.query('UPDATE departments SET name = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [name, new Date(), id, companyId]);
    return this.department(companyId, id);
  }

  async deleteDepartment(companyId: string, id: string) {
    await this.department(companyId, id);
    const [teams] = await db.query<RowDataPacket[]>('SELECT id FROM teams WHERE companyId = ? AND departmentId = ? LIMIT 1', [companyId, id]);
    if (teams[0]) throw new BadRequestException('This department still has a team.');
    await db.query('UPDATE users SET departmentId = NULL, updatedAt = ? WHERE companyId = ? AND departmentId = ?', [new Date(), companyId, id]);
    await db.query('DELETE FROM departments WHERE id = ? AND companyId = ?', [id, companyId]);
  }

  async getTeam(companyId: string, id: string) {
    return this.team(companyId, id);
  }

  async listTeams(companyId: string) {
    const [rows] = await db.query<TeamRow[]>(`${TEAM_SELECT} WHERE t.companyId = ? ORDER BY d.name, t.name`, [companyId]);
    return { data: await this.withMembers(rows) };
  }

  async createTeam(companyId: string, name: string, departmentId: string) {
    await this.department(companyId, departmentId);
    if (await this.teamByName(companyId, departmentId, name)) throw new ConflictException('This team already exists in the department.');
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query('INSERT INTO teams (id, companyId, departmentId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      companyId,
      departmentId,
      name,
      now,
      now,
    ]);
    return this.team(companyId, id);
  }

  async updateTeam(companyId: string, id: string, name: string, departmentId: string) {
    const current = await this.team(companyId, id);
    await this.department(companyId, departmentId);
    const taken = await this.teamByName(companyId, departmentId, name);
    if (taken && taken.id !== id) throw new ConflictException('This team already exists in the department.');
    await db.query('UPDATE teams SET name = ?, departmentId = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [
      name,
      departmentId,
      new Date(),
      id,
      companyId,
    ]);
    if (current.departmentId !== departmentId) {
      const [members] = await db.query<RowDataPacket[]>('SELECT userId FROM team_members WHERE teamId = ?', [id]);
      for (const member of members) await this.syncDepartment(companyId, String(member.userId));
    }
    return this.team(companyId, id);
  }

  async deleteTeam(companyId: string, id: string) {
    const current = await this.team(companyId, id);
    const [tasks] = await db.query<RowDataPacket[]>('SELECT id FROM tasks WHERE companyId = ? AND teamId = ? LIMIT 1', [companyId, id]);
    if (tasks[0]) throw new BadRequestException('This team still has a task.');
    const [members] = await db.query<RowDataPacket[]>('SELECT userId FROM team_members WHERE teamId = ?', [id]);
    await db.query('DELETE FROM team_members WHERE teamId = ?', [id]);
    await db.query('DELETE FROM team_messages WHERE teamId = ?', [id]);
    await db.query('DELETE FROM teams WHERE id = ? AND companyId = ?', [id, companyId]);
    for (const member of members) await this.syncDepartment(companyId, String(member.userId));
    if (current.leaderId) await this.releaseLeader(companyId, current.leaderId);
  }

  async setLeader(companyId: string, teamId: string, userId: string) {
    const team = await this.team(companyId, teamId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, role, status FROM users
       WHERE id = ? AND companyId = ? AND deletedAt IS NULL
       LIMIT 1`,
      [userId, companyId],
    );
    const person = rows[0];
    if (!person || String(person.status || '').toLowerCase() !== 'active') {
      throw new BadRequestException('This person is not active.');
    }
    if (person.role !== 'EMPLOYEE' && person.role !== 'MANAGER') {
      throw new BadRequestException('Only an Employee or Manager can lead a team.');
    }
    const now = new Date();
    await db.query(`UPDATE users SET role = 'MANAGER', updatedAt = ? WHERE id = ? AND companyId = ?`, [now, userId, companyId]);
    await db.query('UPDATE teams SET leaderId = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [userId, now, teamId, companyId]);
    if (team.leaderId && team.leaderId !== userId) await this.releaseLeader(companyId, team.leaderId);
    return this.team(companyId, teamId);
  }

  async assertNewEmployeeTeam(actorId: string, companyId: string, teamId?: string) {
    await this.employeeTeamTarget(actorId, companyId, teamId);
  }

  async placeNewEmployee(actorId: string, companyId: string, userId: string, teamId?: string) {
    const target = await this.employeeTeamTarget(actorId, companyId, teamId);
    if (!target) return null;
    return this.addMember(companyId, target, userId);
  }

  private async employeeTeamTarget(actorId: string, companyId: string, teamId?: string) {
    const led = await this.ledTeamIds(companyId, actorId);
    let target = teamId?.trim() || '';
    if (!target && led.length === 1) target = led[0];
    if (led.length > 1 && !target) throw new BadRequestException('teamId is required.');
    if (led.length && target && !led.includes(target)) throw new ForbiddenException(ACCESS_DENIED);
    if (target && !led.length) await this.team(companyId, target);
    return target || null;
  }

  async addMember(companyId: string, teamId: string, userId: string) {
    const team = await this.team(companyId, teamId);
    const employee = await this.activeEmployee(companyId, userId);
    const [existing] = await db.query<RowDataPacket[]>('SELECT id FROM team_members WHERE teamId = ? AND userId = ? LIMIT 1', [teamId, userId]);
    if (existing[0]) throw new ConflictException('This employee is already on the team.');
    await db.query('INSERT INTO team_members (id, teamId, userId, createdAt) VALUES (?, ?, ?, ?)', [
      crypto.randomUUID(),
      team.id,
      employee.id,
      new Date(),
    ]);
    await this.syncDepartment(companyId, employee.id);
    return this.team(companyId, teamId);
  }

  async removeMember(companyId: string, teamId: string, userId: string) {
    const current = await this.team(companyId, teamId);
    const [openTasks] = await db.query<RowDataPacket[]>(
      `SELECT id FROM tasks WHERE companyId = ? AND teamId = ? AND assigneeId = ? AND status <> 'Done' LIMIT 1`,
      [companyId, teamId, userId],
    );
    if (openTasks[0]) throw new BadRequestException('Finish this employee\'s open tasks before removing them.');
    const [result] = await db.query<ResultSetHeader>('DELETE FROM team_members WHERE teamId = ? AND userId = ?', [teamId, userId]);
    if (!result.affectedRows) throw new NotFoundException('Team member not found.');
    if (current.leaderId === userId) {
      await db.query('UPDATE teams SET leaderId = NULL, updatedAt = ? WHERE id = ? AND companyId = ?', [new Date(), teamId, companyId]);
      await this.releaseLeader(companyId, userId);
    }
    await this.syncDepartment(companyId, userId);
    return this.team(companyId, teamId);
  }

  async getTask(companyId: string, id: string) {
    return this.task(companyId, id);
  }

  async listTasks(companyId: string, filter: { teamId?: string; assigneeId?: string; status?: TaskStatus; leaderId?: string } = {}) {
    const where = ['k.companyId = ?'];
    const params: string[] = [companyId];
    const led = filter.leaderId ? await this.ledTeamIds(companyId, filter.leaderId) : [];
    if (led.length) {
      if (filter.teamId && !led.includes(filter.teamId)) throw new ForbiddenException(ACCESS_DENIED);
      where.push(`k.teamId IN (${led.map(() => '?').join(',')})`);
      params.push(...led);
    }
    if (filter.teamId) {
      await this.team(companyId, filter.teamId);
      where.push('k.teamId = ?');
      params.push(filter.teamId);
    }
    if (filter.assigneeId) {
      where.push('k.assigneeId = ?');
      params.push(filter.assigneeId);
    }
    if (filter.status) {
      where.push('k.status = ?');
      params.push(filter.status);
    }
    const [rows] = await db.query<TaskRow[]>(
      `${TASK_SELECT} WHERE ${where.join(' AND ')} ORDER BY k.createdAt DESC`,
      params,
    );
    return { data: rows.map(toTask) };
  }

  async createTask(input: {
    companyId: string;
    teamId: string;
    assigneeId: string;
    title: string;
    description: string | null;
    priority: TaskPriority;
    status: TaskStatus;
    startDate: string;
    dueDate: string;
    createdBy: string;
  }) {
    await this.memberOf(input.companyId, input.teamId, input.assigneeId);
    const now = new Date();
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO tasks
        (id, companyId, teamId, assigneeId, title, description, priority, status, startDate, dueDate, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.companyId,
        input.teamId,
        input.assigneeId,
        input.title,
        input.description,
        input.priority,
        input.status,
        input.startDate,
        input.dueDate,
        input.createdBy,
        now,
        now,
      ],
    );
    return this.task(input.companyId, id);
  }

  async updateTask(
    companyId: string,
    id: string,
    input: {
      title: string;
      description: string | null;
      teamId: string;
      assigneeId: string;
      priority: TaskPriority;
      status: TaskStatus;
      startDate: string;
      dueDate: string;
    },
  ) {
    await this.task(companyId, id);
    await this.memberOf(companyId, input.teamId, input.assigneeId);
    await db.query(
      `UPDATE tasks
       SET title = ?, description = ?, teamId = ?, assigneeId = ?, priority = ?, status = ?, startDate = ?, dueDate = ?, updatedAt = ?
       WHERE id = ? AND companyId = ?`,
      [
        input.title,
        input.description,
        input.teamId,
        input.assigneeId,
        input.priority,
        input.status,
        input.startDate,
        input.dueDate,
        new Date(),
        id,
        companyId,
      ],
    );
    return this.task(companyId, id);
  }

  async updateOwnTask(companyId: string, id: string, assigneeId: string, input: { status: TaskStatus; description: string | null }) {
    const current = await this.task(companyId, id);
    if (current.assigneeId !== assigneeId) throw new ForbiddenException(ACCESS_DENIED);
    await db.query('UPDATE tasks SET status = ?, description = ?, updatedAt = ? WHERE id = ? AND companyId = ? AND assigneeId = ?', [
      input.status,
      input.description,
      new Date(),
      id,
      companyId,
      assigneeId,
    ]);
    return this.task(companyId, id);
  }

  async deleteTask(companyId: string, id: string) {
    await this.task(companyId, id);
    await db.query('DELETE FROM tasks WHERE id = ? AND companyId = ?', [id, companyId]);
  }

  private async department(companyId: string, id: string) {
    const [rows] = await db.query<DepartmentRow[]>(
      'SELECT id, companyId, name, createdAt, updatedAt FROM departments WHERE id = ? AND companyId = ? LIMIT 1',
      [id, companyId],
    );
    if (!rows[0]) throw new NotFoundException('Department not found.');
    return toDepartment(rows[0]);
  }

  private async departmentByName(companyId: string, name: string) {
    const [rows] = await db.query<DepartmentRow[]>(
      'SELECT id, companyId, name, createdAt, updatedAt FROM departments WHERE companyId = ? AND name = ? LIMIT 1',
      [companyId, name],
    );
    return rows[0] ? toDepartment(rows[0]) : null;
  }

  private async team(companyId: string, id: string) {
    const [rows] = await db.query<TeamRow[]>(`${TEAM_SELECT} WHERE t.id = ? AND t.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Team not found.');
    const [team] = await this.withMembers(rows);
    return team;
  }

  private async teamByName(companyId: string, departmentId: string, name: string) {
    const [rows] = await db.query<TeamRow[]>(
      `${TEAM_SELECT} WHERE t.companyId = ? AND t.departmentId = ? AND t.name = ? LIMIT 1`,
      [companyId, departmentId, name],
    );
    return rows[0] || null;
  }

  private async withMembers(rows: TeamRow[]): Promise<TeamRecord[]> {
    const teams = rows.map((row) => ({
      id: row.id,
      companyId: row.companyId,
      departmentId: row.departmentId,
      departmentName: row.departmentName?.trim() || null,
      name: row.name,
      leaderId: row.leaderId || null,
      leaderName: row.leaderName?.trim() || null,
      members: [] as TeamMember[],
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    }));
    if (!teams.length) return teams;
    const [members] = await db.query<MemberRow[]>(
      `SELECT m.teamId, u.id, u.firstName, u.lastName, u.email, u.role, u.status
       FROM team_members m
       JOIN users u ON u.id = m.userId
       WHERE m.teamId IN (${teams.map(() => '?').join(',')})
       ORDER BY u.firstName, u.lastName`,
      teams.map((team) => team.id),
    );
    const grouped = new Map<string, TeamMember[]>();
    for (const member of members) {
      const list = grouped.get(member.teamId) || [];
      list.push(toMember(member));
      grouped.set(member.teamId, list);
    }
    for (const team of teams) team.members = grouped.get(team.id) || [];
    return teams;
  }

  private async activeEmployee(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id, role, status, companyId FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    const user = rows[0];
    if (!user || user.companyId !== companyId) throw new NotFoundException('Employee not found.');
    if (user.role !== 'EMPLOYEE' || user.status !== 'Active') {
      throw new BadRequestException('Only an active employee can join a team.');
    }
    return { id: String(user.id) };
  }

  async assertTaskTeam(actorId: string, role: string, companyId: string, teamId: string) {
    if (role === 'ADMIN') return;
    const led = await this.ledTeamIds(companyId, actorId);
    if (led.length && !led.includes(teamId)) throw new ForbiddenException(ACCESS_DENIED);
  }

  private async ledTeamIds(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>('SELECT id FROM teams WHERE companyId = ? AND leaderId = ?', [companyId, userId]);
    return rows.map((row) => String(row.id));
  }

  private async releaseLeader(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id FROM teams WHERE companyId = ? AND leaderId = ? LIMIT 1',
      [companyId, userId],
    );
    if (rows[0]) return;
    await db.query(`UPDATE users SET role = 'EMPLOYEE', updatedAt = ? WHERE id = ? AND companyId = ? AND role = 'MANAGER'`, [
      new Date(),
      userId,
      companyId,
    ]);
  }

  private async memberOf(companyId: string, teamId: string, userId: string) {
    await this.team(companyId, teamId);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT m.id
       FROM team_members m
       JOIN users u ON u.id = m.userId
       WHERE m.teamId = ? AND m.userId = ? AND u.status = 'Active' AND u.role IN ('EMPLOYEE', 'HR', 'MANAGER')
       LIMIT 1`,
      [teamId, userId],
    );
    if (!rows[0]) throw new BadRequestException('Assignee must be an active employee under this team leader.');
  }

  private async syncDepartment(companyId: string, userId: string) {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT t.departmentId
       FROM team_members m
       JOIN teams t ON t.id = m.teamId
       WHERE m.userId = ? AND t.companyId = ?
       ORDER BY m.createdAt DESC
       LIMIT 1`,
      [userId, companyId],
    );
    await db.query('UPDATE users SET departmentId = ?, updatedAt = ? WHERE id = ? AND companyId = ?', [
      rows[0] ? String(rows[0].departmentId) : null,
      new Date(),
      userId,
      companyId,
    ]);
  }

  private async task(companyId: string, id: string) {
    const [rows] = await db.query<TaskRow[]>(`${TASK_SELECT} WHERE k.id = ? AND k.companyId = ? LIMIT 1`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException('Task not found.');
    return toTask(rows[0]);
  }

  private async ensureDemo() {
    const companyId = '92744968-6ab2-4dd7-a807-2961fe054790';
    const departmentId = 'demo-department-engineering';
    const teamId = 'demo-team-product';
    const taskId = 'demo-task-ravi';
    const employeeId = '868a68ba-bf21-46fb-952e-b04283fd0e8c';
    const [companies] = await db.query<RowDataPacket[]>('SELECT id FROM companies WHERE id = ? LIMIT 1', [companyId]);
    if (!companies[0]) return;
    const now = new Date();
    const [departments] = await db.query<RowDataPacket[]>('SELECT id FROM departments WHERE id = ? LIMIT 1', [departmentId]);
    if (!departments[0]) {
      await db.query('INSERT INTO departments (id, companyId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)', [
        departmentId,
        companyId,
        'Engineering',
        now,
        now,
      ]);
    }
    const [teams] = await db.query<RowDataPacket[]>('SELECT id FROM teams WHERE id = ? LIMIT 1', [teamId]);
    if (!teams[0]) {
      await db.query('INSERT INTO teams (id, companyId, departmentId, name, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)', [
        teamId,
        companyId,
        departmentId,
        'Product',
        now,
        now,
      ]);
    }
    const [employees] = await db.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE id = ? AND companyId = ? AND role = 'EMPLOYEE' AND status = 'Active' LIMIT 1`,
      [employeeId, companyId],
    );
    if (!employees[0]) return;
    const [members] = await db.query<RowDataPacket[]>('SELECT id FROM team_members WHERE teamId = ? AND userId = ? LIMIT 1', [teamId, employeeId]);
    if (!members[0]) {
      await db.query('INSERT INTO team_members (id, teamId, userId, createdAt) VALUES (?, ?, ?, ?)', [
        'demo-team-member-ravi',
        teamId,
        employeeId,
        now,
      ]);
      await this.syncDepartment(companyId, employeeId);
    }
    const [managers] = await db.query<RowDataPacket[]>(
      `SELECT id FROM users WHERE companyId = ? AND role = 'MANAGER' ORDER BY createdAt LIMIT 1`,
      [companyId],
    );
    const createdBy = managers[0] ? String(managers[0].id) : employeeId;
    const [tasks] = await db.query<RowDataPacket[]>('SELECT id FROM tasks WHERE id = ? LIMIT 1', [taskId]);
    if (!tasks[0]) {
      await db.query(
        `INSERT INTO tasks
          (id, companyId, teamId, assigneeId, title, description, priority, status, startDate, dueDate, createdBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, 'Medium', 'Pending', ?, ?, ?, ?, ?)`,
        [taskId, companyId, teamId, employeeId, 'Prepare the sprint board', 'List this week\'s delivery items.', '2026-11-21', '2026-11-28', createdBy, now, now],
      );
    } else {
      await db.query('UPDATE tasks SET startDate = ? WHERE id = ? AND startDate IS NULL', ['2026-11-21', taskId]);
    }
  }
}
