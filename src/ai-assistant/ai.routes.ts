import { AiAuditService } from './ai-audit.service.js';
import { AiReportService } from './ai-report.service.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiToolRegistry } from './ai.tool-registry.js';
import { GeminiProvider } from './providers/gemini.provider.js';

export const aiControllers = [AiController];
export const aiProviders = [
  GeminiProvider,
  AiAuditService,
  AiReportService,
  AiToolRegistry,
  AiService,
];
