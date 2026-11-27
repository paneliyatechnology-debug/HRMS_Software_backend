export interface DocumentRecord {
  id: string;
  companyId: string;
  companyName: string | null;
  userId: string | null;
  userName: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  title: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
  createdAt: string;
}

export interface DocumentWriteInput {
  companyId: string;
  userId?: string | null;
  uploadedBy: string;
  title: string;
  fileName: string;
  fileUrl: string;
  mimeType: string;
}
