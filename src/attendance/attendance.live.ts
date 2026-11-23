type LiveView = {
  date?: string;
  employeeId?: string;
  companyId?: string;
  attendance?: unknown;
  punches?: unknown;
  logic?: unknown;
  action?: string;
  message?: string;
};

type LivePayload = LiveView & { serverNow: string };

type LiveSink = {
  push: (companyId: string, userId: string, payload: LivePayload) => void;
};

let sink: LiveSink | null = null;

export function bindAttendanceLive(next: LiveSink) {
  sink = next;
}

export function publishAttendance(companyId: string, userId: string, view: LiveView) {
  if (!companyId || !userId) return;
  sink?.push(companyId, userId, {
    ...view,
    companyId,
    employeeId: view.employeeId || userId,
    serverNow: new Date().toISOString(),
  });
}
