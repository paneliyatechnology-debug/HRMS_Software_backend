export const TASK_PRIORITIES = ['Low', 'Medium', 'High'] as const;
export const TASK_STATUSES = ['Pending', 'In Progress', 'Done'] as const;

export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface DepartmentRecord {
  id: string;
  companyId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMember {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
  status: string;
}

export interface TeamRecord {
  id: string;
  companyId: string;
  departmentId: string;
  departmentName: string | null;
  name: string;
  leaderId: string | null;
  leaderName: string | null;
  members: TeamMember[];
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecord {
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
  createdAt: string;
  updatedAt: string;
}
